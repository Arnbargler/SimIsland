import assert from 'node:assert/strict';
import { on } from 'node:events';
import test from 'node:test';
import WebSocket from 'ws';
import { verify } from '../src/replay.js';
import { startServer } from '../src/supervisor.js';

// Start buffering at connection time so an ack and a snapshot delivered in
// the same network read are both available to the test.
function connect(url: string, signal: AbortSignal, browserHost?: string) {
  // Send the headers a LAN browser would use without depending on local DNS.
  const socket = new WebSocket(url, browserHost ? {
    headers: { Host: browserHost }, origin: `http://${browserHost}`,
  } : {});
  const incoming = on(socket, 'message', { signal, close: ['close'] });
  return {
    close: () => socket.terminate(),
    send: (body: unknown) => socket.send(JSON.stringify(body)),
    async next(type: string, minTick = 0) {
      for (;;) {
        const frame = await incoming.next();
        assert.ok(!frame.done, `Connection closed while waiting for ${type}`);
        const body = JSON.parse(frame.value[0].toString());
        if (body.type === 'snapshot' && (type !== 'snapshot' || body.tick < minTick)) continue;
        assert.equal(body.type, type, body.message);
        return body;
      }
    },
  };
}

test('two browsers share a delayed detour and its recording replays offline', {
  timeout: 8_000,
}, async t => {
  const app = await startServer({ host: '127.0.0.1', port: 0, navDelay: 60 });
  const address = `127.0.0.1:${app.port}`;
  const driver = connect(`ws://${address}/live`, t.signal, `colossus.local:${app.port}`);
  const observer = connect(`ws://${address}/live`, t.signal);
  t.after(async () => {
    driver.close();
    observer.close();
    await app.close();
  });

  const page = await fetch(`http://${address}/`, { signal: t.signal });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /SimIsland/i);
  const { world } = await driver.next('init');
  assert.deepEqual((await observer.next('init')).world, world);
  assert.deepEqual((await driver.next('snapshot')).position, world.start);

  driver.send({ type: 'move', point: { x: 0, z: 0 } });
  assert.ok((await driver.next('error')).message);
  driver.send({ type: 'move', point: world.goal });
  const accepted = await driver.next('accepted');
  const moving = await driver.next('snapshot', accepted.tick + 1);
  assert.ok(moving.stats.lastWaitMs >= 40);
  assert.ok(moving.position.x > world.start.x);
  assert.notEqual(moving.position.z, world.start.z);
  assert.ok(moving.route.length > 1);
  assert.deepEqual(moving.route.at(-1), world.goal);
  const shared = await observer.next('snapshot', moving.tick);
  assert.equal(shared.tick, moving.tick);
  assert.deepEqual(shared.position, moving.position);

  driver.send({ type: 'export' });
  const { recording } = await driver.next('recording');
  assert.equal(recording.commands.length, 1);
  assert.equal(recording.commands[0].tick, accepted.tick);
  assert.equal(recording.commands[0].seq, accepted.seq);
  verify(recording);
  recording.commands[0].point.z = 1;
  assert.throws(() => verify(recording), /diverg/i);
});
