import assert from 'node:assert/strict';
import { on } from 'node:events';
import test from 'node:test';
import WebSocket from 'ws';
import { twoLotMap } from '../src/map.js';
import { parkingLabMap } from '../src/parkingLayout.js';
import type { Request, ServerMessage } from '../src/protocol.js';
import { verify } from '../src/replay.js';
import { startServer } from '../src/supervisor.js';

for (const travel of ['vehicles', 'mixed'] as const) {
  test(`${travel} • parking survives a live reset, lot selection and replay`,
    { timeout: 30_000 }, async t => {
    const app = await startServer({ host: '127.0.0.1', port: 0, navDelay: 0,
      scenario: { version: 2, layout: 'open', seed: 42, count: 1 } });
    const url = '127.0.0.1:' + app.port;
    const socket = new WebSocket('ws://' + url + '/live');
    t.after(async () => { socket.terminate(); await app.close(); });
    const inbox = on(socket, 'message', { signal: t.signal, close: ['close'] });
    const send = (body: Request) => socket.send(JSON.stringify(body));
    async function next<T extends ServerMessage['type']>(type: T): Promise<Extract<ServerMessage, { type: T }>> {
      for (;;) {
        const frame = await inbox.next();
        assert.ok(!frame.done, `Disconnected while waiting for ${type}`);
        const [data, binary] = frame.value;
        if (binary) continue;
        const message = JSON.parse(data.toString());
        if (message.type === type) return message;
        if (message.type === 'error') assert.fail(message.message);
      }
    }

    const start = await next('init');
    const drive = { profile: 0, speed: 40, direction: 0, network: true, stops: false, destinations: true, parking: true } as const;
    const scenario = { version: 2 as const, layout: 'island' as const, travel, seed: 42, drive,
      ...(travel === 'mixed' ? { count: 6, vehicleCount: 1, map: parkingLabMap() } : { count: 1, map: twoLotMap() }) };
    if (travel === 'vehicles') {
      const asset = await fetch('http://' + url + '/parkingLayout.js', { signal: t.signal });
      assert.equal(asset.status, 200);
      assert.match(asset.headers.get('content-type') ?? '', /javascript/);
      assert.ok((await asset.text()).length > 0);
      send({ type: 'reset', runId: start.runId, scenario: { ...scenario,
        drive: { ...drive, parking: 'false' as unknown as boolean } } });
      assert.match((await next('error')).message, /invalid/i);
    }
    send({ type: 'reset', runId: start.runId, scenario });
    let init = await next('init');
    assert.deepEqual(init.scenario.drive, drive);
    if (travel === 'mixed') {
      send({ type: 'applyMap', map: twoLotMap() });
      init = await next('init');
      assert.ok(init.mapApplied);
      assert.deepEqual(init.scenario.drive, drive);
    }
    const { runId } = init;
    send({ type: 'pause', runId });
    const tick = (await next('state')).tick + 1;
    const entity = 1;
    send({ type: 'select', runId, entity });
    const previous = (await next('focus')).vehicle?.parking;
    assert.ok(previous);
    const lot = previous.lot === 2 ? 1 : 2;
    const point = lot === 2 ? { x: 28, z: 20 } : { x: -28, z: -20 };
    send({ type: 'move', runId, entity, point });
    send({ type: 'step', runId });
    assert.deepEqual(await next('accepted'), { type: 'accepted', tick, seq: 1, entity });
    const { vehicle } = await next('focus');
    assert.equal(vehicle?.destination?.manual, true);
    assert.ok(vehicle?.parking);
    assert.equal(vehicle.parking.lot, lot);
    assert.equal(vehicle.parking.phase, 'approach');
    assert.equal(vehicle.parking.space, undefined);
    send({ type: 'export', runId });
    const { recording } = await next('recording');
    assert.deepEqual(recording.commands, [{ tick, seq: 1, entity, point }]);
    assert.deepEqual(recording.inspection?.selected.vehicle?.parking, vehicle.parking);
    const stats = recording.performance.server.latest.vehicles?.parking;
    assert.ok(stats && stats.spaces >= 2);
    assert.equal(stats.occupied, 0);
    assert.equal(verify(recording).digest, recording.checks.at(-1)!.digest);
    delete recording.scenario.drive!.parking;
    assert.throws(() => verify(recording), /revision/i);
  });
}
