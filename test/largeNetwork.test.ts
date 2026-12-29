import assert from 'node:assert/strict';
import { on } from 'node:events';
import test from 'node:test';
import WebSocket from 'ws';
import { clearSegment, indexWalls, routeAcross, visibilityGraph } from '../src/navigation.js';
import { type IslandMap } from '../src/map.js';
import { type ServerMessage } from '../src/protocol.js';
import { verify } from '../src/replay.js';
import { startServer } from '../src/supervisor.js';

const bounds = { minX: -500, minZ: -500, maxX: 500, maxZ: 500 };

// The two sides of a long road must still connect when the only useful
// corners are farther apart than the graph's local search distance.
test('large graphs bridge open areas, preserve swept clearance and survive worker cloning', () => {
  const walls = [{ minX: -4, maxX: 4, minZ: -300, maxZ: 300 }];
  const area = { bounds, radius: .65, walls, index: indexWalls(bounds, walls, .65) };
  const guides = Array.from({ length: 400 }, (_, i) =>
    ({ x: -175 - (i % 20) * 12, z: (Math.floor(i / 20) - 10) * 12 }));
  const graph = visibilityGraph(area, guides);
  assert.ok(graph.links);
  const from = { x: -350, z: 0 }, to = { x: 150, z: 0 };
  assert.ok(!clearSegment(area, from.x, from.z, to.x, to.z));
  const route = routeAcross(area, graph, from, to);
  assert.ok(route);
  assert.deepEqual(route.at(-1), to);
  assert.deepEqual(routeAcross(structuredClone(area), structuredClone(graph), from, to), route);
  let point = from;
  for (const next of route) {
    assert.ok(clearSegment(area, point.x, point.z, next.x, next.z));
    point = next;
  }
});

test('a sealed area suggests adding a crosswalk in both graph sizes', () => {
  const walls = [{ minX: -4, maxX: 4, minZ: -500, maxZ: 500 }];
  const area = { bounds, radius: .65, walls };
  for (const count of [2, 400]) {
    const guides = Array.from({ length: count }, (_, i) => ({ x: i % 2 ? -6 : 6, z: i - count / 2 }));
    assert.throws(() => visibilityGraph(area, guides), /crosswalk/);
  }
});

test('a 240-road map applies through the server and replays with 1,000 walkers', { timeout: 30_000 }, async t => {
  const map: IslandMap = { version: 1, lots: [], roads: Array.from({ length: 240 }, (_, i) => ({
    id: i + 1, axis: 'x', length: 40, x: (i % 10 - 4.5) * 76, z: (Math.floor(i / 10) - 11.5) * 32,
    crossing: 0, crossings: [],
  })) };
  const scenario = { version: 2 as const, layout: 'island' as const, seed: 42, count: 1000, map };
  assert.ok(Buffer.byteLength(JSON.stringify(scenario)) > 16 * 1024);
  const app = await startServer({ host: '127.0.0.1', port: 0, navDelay: 0,
    scenario: { version: 2, layout: 'open', seed: 42, count: 1 } });
  const socket = new WebSocket(`ws://127.0.0.1:${app.port}/live`);
  t.after(async () => { socket.terminate(); await app.close(); });
  for await (const [data, binary] of on(socket, 'message', { signal: t.signal, close: ['close'] })) {
    if (binary) continue;
    const message: ServerMessage = JSON.parse(data.toString());
    if (message.type === 'error') assert.fail(message.message);
    if (message.type === 'init') {
      const { runId } = message;
      if (message.scenario.layout === 'open') {
        socket.send(JSON.stringify({ type: 'reset', runId, scenario }));
      } else {
        assert.deepEqual(message.scenario, scenario);
        socket.send(JSON.stringify({ type: 'pause', runId }));
        socket.send(JSON.stringify({ type: 'step', runId }));
        socket.send(JSON.stringify({ type: 'export', runId }));
      }
    }
    if (message.type === 'recording') {
      assert.ok(message.recording.stopTick >= 1);
      assert.deepEqual(message.recording.scenario, scenario);
      assert.equal(verify(message.recording).tick, message.recording.stopTick);
      return;
    }
  }
  assert.fail('Server closed before the large map could be applied and exported.');
});
