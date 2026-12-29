import assert from 'node:assert/strict';
import { on } from 'node:events';
import WebSocket from 'ws';
import { EVERY, type ServerMessage, type Snapshot } from './protocol.js';
import { startServer } from './supervisor.js';
import { verify } from './replay.js';
import { isValidGoal } from './world.js';

// A real loopback client, independent of the browser and any running server.
const navDelay = Number(process.env.NAV_DELAY_MS ?? 0);
if (!Number.isInteger(navDelay) || navDelay < 0 || navDelay > 5000) {
  throw new Error('NAV_DELAY_MS must be an integer from 0 to 5000');
}
const app = await startServer({ host: '127.0.0.1', port: 0, navDelay });
const socket = new WebSocket(`ws://127.0.0.1:${app.port}/live`);
try {
  const frames = on(socket, 'message', { signal: AbortSignal.timeout(20000), close: ['close'] });
  let accepted = 0;
  let start = 0;
  let firstTick = 0;
  let last = 0;
  let gaps = 0;
  let longest = 0;
  let count = 0;
  let end: Snapshot | undefined;
  let verified = false;
  console.log('Stage 0 loopback', app.info, app.world.revision, { navDelay });
  for await (const [raw] of frames) {
    const msg: ServerMessage = JSON.parse(raw.toString());
    if (msg.type === 'error') throw new Error(msg.message);
    if (msg.type === 'accepted') {
      accepted = msg.tick;
    } else if (msg.type === 'snapshot' && !end) {
      const now = performance.now();
      if (!count) {
        firstTick = msg.tick;
        start = now;
        // Include the navigation delay itself in the delivery measurement.
        socket.send(JSON.stringify({ type: 'move', point: app.world.goal }));
      } else {
        longest = Math.max(longest, now - last);
        if (msg.tick !== firstTick + count * EVERY) gaps++;
      }
      last = now;
      count++;
      assert.ok(isValidGoal(app.world, msg.position));
      if (accepted && !msg.route.length) {
        end = msg;
        assert.deepEqual(msg.position, app.world.goal);
        socket.send(JSON.stringify({ type: 'export' }));
      }
    } else if (msg.type === 'recording' && end) {
      const result = verify(msg.recording);
      const seconds = (last - start) / 1000;
      const stats = end.stats;
      const measurements = {
        'Simulation Hz over trip': (end.tick - firstTick) / seconds,
        'Published Hz (last window)': stats.sentHz,
        'Received Hz over trip': (count - 1) / seconds,
        'Longest delivery gap ms': longest,
        'Out-of-sequence frames': gaps,
        'World generation ms': stats.generationMs,
        'Navigation wait ms': stats.lastWaitMs,
        'Late ticks': stats.late,
        'Step mean ms (last window)': stats.meanMs,
        'Step p95 ms (last window)': stats.p95Ms,
        'Step p99 ms (last window)': stats.p99Ms,
      };
      for (const [key, value] of Object.entries(measurements)) {
        console.log(key.padEnd(30), +value.toFixed(3));
      }
      assert.equal(gaps, 0);
      assert.equal(result.commands, 1);
      assert.deepEqual(result.position, app.world.goal);
      assert.ok(stats.lastWaitMs >= navDelay - 2);
      console.log(`MATCH at tick ${result.tick} across ${result.checkpoints} checkpoints`);
      msg.recording.commands[0].point.z = 1;
      assert.throws(() => verify(msg.recording), /diverged/);
      console.log(`Changed destination detected at tick ${accepted}`);
      verified = true;
      break;
    }
  }
  assert.ok(verified, 'Disconnected before replay verification');
} finally {
  socket.terminate();
  await app.close();
}
