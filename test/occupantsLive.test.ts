import assert from 'node:assert/strict';
import { on } from 'node:events';
import test from 'node:test';
import WebSocket from 'ws';
import { startServer } from '../src/supervisor.js';
import { twoLotMap } from '../src/map.js';
import { RIDING, decodePose } from '../src/poses.js';
import type { Request, ServerMessage } from '../src/protocol.js';
import { verify } from '../src/replay.js';

test('live ownership run exports the resident roster and seated poses', { timeout: 30000 }, async t => {
  const app = await startServer({ host: '127.0.0.1', port: 0, navDelay: 0,
    scenario: { version: 2, layout: 'island', travel: 'mixed', seed: 42, count: 4, vehicleCount: 1,
      map: twoLotMap(), drive: { occupants: true, parking: true, destinations: true, network: true, direction: 0, profile: 0, speed: 40 } } });
  const socket = new WebSocket('ws://127.0.0.1:' + app.port + '/live');
  t.after(async () => { socket.terminate(); await app.close(); });
  const inbox = on(socket, 'message', { signal: t.signal, close: ['close'] });
  const send = (body: Request) => socket.send(JSON.stringify(body));
  async function next<T extends ServerMessage['type']>(type: T): Promise<Extract<ServerMessage, { type: T }>> {
    for (;;) {
      const frame = await inbox.next();
      assert.ok(!frame.done);
      const [data, binary] = frame.value;
      if (binary) {
        const bytes = Uint8Array.from(data as Buffer);
        const pose = decodePose(bytes.buffer, 1);
        assert.equal(pose.blocked[1], RIDING);
        continue;
      }
      const m = JSON.parse(data.toString());
      if (m.type === type) return m;
      if (m.type === 'error') assert.fail(m.message);
    }
  }
  const init = await next('init'), runId = init.runId;
  assert.equal(init.scenario.drive?.occupants, true);
  send({ type: 'pause', runId });
  await next('state');
  send({ type: 'select', runId, entity: 2 });
  let focus = await next('focus');
  while (focus.entity !== 2) focus = await next('focus');
  assert.deepEqual(focus.rider, { vehicle: 1, owner: true, seat: 1, phase: 'riding' });
  send({ type: 'export', runId });
  const { recording } = await next('recording');
  assert.equal(recording.ownership!.vehicles[0].owner, 2);
  assert.deepEqual(recording.inspection.selected.rider, focus.rider);
  assert.equal(recording.performance.server.latest.traffic!.ownership!.aboard, recording.ownership!.vehicles[0].occupants.length);
  assert.equal(verify(recording).digest, recording.checks.at(-1)!.digest);
  recording.ownership!.vehicles[0].owner = 3;
  assert.throws(() => verify(recording), /roster mismatch/);
});
