import assert from 'node:assert/strict';
import { on } from 'node:events';
import test from 'node:test';
import WebSocket from 'ws';
import { deadEndMap } from '../src/map.js';
import type { Request, ServerMessage } from '../src/protocol.js';
import { verify } from '../src/replay.js';
import { startServer } from '../src/supervisor.js';

// Start with a different layout so the mode must survive WebSocket parsing.
// In mixed runs the third driver is beyond the pedestrian count.
for (const travel of ['vehicles', 'mixed'] as const) {
  test(`${travel} • live destination commands commit on a step and replay only accepted redirects`,
    { timeout: 30_000 }, async t => {
    const app = await startServer({ host: '127.0.0.1', port: 0, navDelay: 0,
      scenario: { version: 2, layout: 'open', seed: 42, count: 1 } });
    const socket = new WebSocket(`ws://127.0.0.1:${app.port}/live`);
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
        if (message.type === 'error' || message.type === 'accepted') assert.fail(JSON.stringify(message));
      }
    }

    const start = await next('init');
    const drive = { profile: 0, speed: 40, direction: 0, network: true, stops: false, destinations: true } as const;
    const scenario = { version: 2 as const, layout: 'island' as const, travel, map: deadEndMap(), drive, seed: 42,
      ...(travel === 'mixed' ? { count: 1, vehicleCount: 3 } : { count: 3 }) };
    send({ type: 'reset', runId: start.runId, scenario: { ...scenario,
      drive: { ...drive, destinations: 'false' as unknown as boolean } } });
    assert.match((await next('error')).message, /invalid/i);
    send({ type: 'reset', runId: start.runId, scenario });
    const { runId, scenario: installed } = await next('init');
    assert.deepEqual(installed.drive, drive);
    send({ type: 'pause', runId });
    const paused = await next('state');
    const entity = 3, point = { x: 180, z: 2 };
    send({ type: 'select', runId, entity });
    const before = await next('focus');
    assert.equal(before.entity, entity);
    assert.ok(before.vehicle?.destination);
    if (travel === 'mixed') {
      send({ type: 'move', runId, entity: 4, point });
      assert.match((await next('error')).message, /vehicle/i);
    }

    send({ type: 'move', runId, entity, point: { x: 450, z: 450 } });
    send({ type: 'move', runId, entity, point });
    send({ type: 'export', runId });
    const { recording: pending } = await next('recording');
    assert.equal(pending.stopTick, paused.tick);
    assert.deepEqual(pending.commands, []);
    assert.equal(pending.performance.server.latest.queued, 2);

    send({ type: 'step', runId });
    assert.match((await next('error')).message, /lane|road|lot/i);
    assert.deepEqual((await next('focus')).goal, before.goal);
    assert.equal((await next('state')).tick, paused.tick + 1);

    send({ type: 'step', runId });
    const tick = paused.tick + 2;
    assert.deepEqual(await next('accepted'), { type: 'accepted', tick, seq: 1, entity });
    const focus = await next('focus');
    assert.equal(focus.vehicle?.destination?.manual, true);
    assert.deepEqual(focus.route.at(-1), focus.goal);
    assert.ok(Math.hypot(focus.goal.x - point.x, focus.goal.z - point.z) < 5);
    send({ type: 'export', runId });
    const { recording } = await next('recording');
    assert.deepEqual(recording.commands, [{ tick, seq: 1, entity, point }]);
    assert.equal(recording.stopTick, tick);
    assert.equal(recording.performance.server.latest.jobs, 0);
    assert.equal(recording.performance.server.latest.vehicles?.destinations?.redirects, 1);
    assert.equal(verify(recording).digest, recording.checks.at(-1)!.digest);
    recording.commands[0].entity = 4;
    assert.throws(() => verify(recording), /invalid vehicle/i);
    recording.commands[0].entity = entity;
    recording.commands[0].point.x--;
    assert.throws(() => verify(recording), /diverged/);
  });
}
