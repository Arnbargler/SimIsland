import assert from 'node:assert/strict';
import { on } from 'node:events';
import WebSocket from 'ws';
import { crossingTestMap, district500, editableMap, engineeringMap, networkMap, starterMap } from './map.js';
import type { Layout, Scenario } from './arena.js';
import { decodePose } from './poses.js';
import { EVERY, MAX_VEHICLES, type ServerMessage } from './protocol.js';
import { verify } from './replay.js';
import { startServer } from './supervisor.js';

const seconds = Number(process.env.BENCH_SECONDS ?? 18);
const navDelay = Number(process.env.NAV_DELAY_MS ?? 0);
const fixtures = {
  island: starterMap, open: null, passage: null, crossing: crossingTestMap, network: networkMap,
  engineering: engineeringMap, pedestrians: () => editableMap(engineeringMap()),
  vehicles: () => editableMap(engineeringMap()), mixed: () => editableMap(engineeringMap()),
  capacity: district500,
};
type Fixture = keyof typeof fixtures;
const layout = process.env.BENCH_LAYOUT;
const clients = process.env.BENCH_CLIENTS;
assert.ok(Number.isFinite(seconds) && seconds >= 1 && seconds <= 60, 'BENCH_SECONDS must be 1–60');
assert.ok(Number.isInteger(navDelay) && navDelay >= 0 && navDelay <= 5000, 'NAV_DELAY_MS must be 0–5000');
assert.ok(!layout || Object.hasOwn(fixtures, layout),
  'BENCH_LAYOUT must be open, passage, island, crossing, network, engineering, pedestrians, vehicles, mixed or capacity');
assert.ok(!clients || clients === '2' || clients === '4', 'BENCH_CLIENTS must be 2 or 4');

async function measure(fixture: Fixture, count: number) {
  const map = fixtures[fixture]?.();
  const layout: Layout = fixture === 'open' || fixture === 'passage' ? fixture : 'island';
  const pedestrians = fixture === 'pedestrians';
  const vehicles = fixture === 'vehicles', mixed = fixture === 'mixed' || fixture === 'capacity';
  const fleet = vehicles || mixed ? Number(process.env.BENCH_VEHICLES ?? (fixture === 'capacity' ? MAX_VEHICLES : 24)) : 0;
  assert.ok(Number.isInteger(fleet) && fleet >= (vehicles || mixed ? 1 : 0) && fleet <= MAX_VEHICLES,
    `BENCH_VEHICLES must be 1–${MAX_VEHICLES}`);
  const scenario: Scenario = { version: 2, layout, seed: 42, count: vehicles ? fleet : 1000, ...(map && { map }),
    ...(pedestrians && { travel: 'lots' }),
    ...(mixed && { vehicleCount: fleet }),
    ...(fleet > 0 && { travel: vehicles ? 'vehicles' : 'mixed', drive: { profile: -1, speed: 40, direction: 0, stops: false, network: true } }) };
  const app = await startServer({ host: '127.0.0.1', port: 0, navDelay, scenario });
  const signal = AbortSignal.timeout(seconds * 1000 + navDelay + 15000);
  const peers = Array.from({ length: count }, () => {
    const socket = new WebSocket(`ws://127.0.0.1:${app.port}/live`);
    return { socket, inbox: on(socket, 'message', { signal, close: ['close'] }) };
  });
  try {
    // Start the measurement with all observers attached to one run.
    const initial = await Promise.all(peers.map(async ({ inbox }) => {
      const frame = await inbox.next();
      assert.ok(!frame.done);
      const init = JSON.parse(frame.value[0].toString());
      assert.equal(init.type, 'init');
      assert.deepEqual(init.scenario, scenario);
      return init;
    }));
    const runId = initial[0].runId;
    console.log(`\n${fixture} · ${count} observers · ${seconds}s · navigation delay ${navDelay} ms`, app.info);
    const send = (body: object) => peers[0].socket.send(JSON.stringify({ runId, ...body }));
    const start = performance.now();
    const results = await Promise.all(peers.map(async ({ inbox }, index) => {
      let bytes = 0, packets = 0, missing = 0, longest = 0;
      let last = start, first = 0, firstTick = 0, tick = 0;
      for await (const [raw, binary] of inbox) {
        bytes += raw.length;
        if (!binary) {
          const message = JSON.parse(raw.toString());
          if (message.type === 'error') throw new Error(message.message);
          continue;
        }
        const now = performance.now();
        const pose = decodePose(new Uint8Array(raw).buffer, fleet);
        if (fleet) assert.equal(pose.headings?.length, fleet);
        assert.equal(pose.runId, runId);
        assert.equal(pose.positions.length, (scenario.count + (scenario.vehicleCount ?? 0)) * 2);
        if (packets) {
          assert.ok(pose.tick > tick, 'Duplicate or out-of-order tick');
          missing += Math.max(0, (pose.tick - tick) / EVERY - 1);
        } else {
          first = now;
          firstTick = pose.tick;
          // Include any injected route delay in the measured delivery gaps.
          if (!index) send(pedestrians || fleet ? { type: 'select', entity: fleet || scenario.count }
            : { type: 'move', entity: 1000, point: { x: 50, z: 10 } });
        }
        longest = Math.max(longest, now - last);
        tick = pose.tick;
        last = now;
        if (++packets >= 2 && now - start >= seconds * 1000) {
          return {
            observer: index + 1, frames: packets, missing, maxGapMs: +longest.toFixed(2),
            simHz: +((tick - firstTick) * 1000 / (now - first)).toFixed(2),
            receivedHz: +((packets - 1) * 1000 / (now - first)).toFixed(2),
            KiBps: +(bytes * 1000 / (now - start) / 1024).toFixed(1),
          };
        }
      }
      throw new Error('Observer disconnected during measurement');
    }));
    console.table(results);

    // Capture after measurement. Keep verification CPU time out of the rates.
    const socket = peers[0].socket;
    const messages = on(socket, 'message', { signal, close: ['close'] });
    send({ type: 'export' });
    for await (const [raw, binary] of messages) {
      if (binary) continue;
      const msg: ServerMessage = JSON.parse(raw.toString());
      if (msg.type === 'error') throw new Error(msg.message);
      if (msg.type !== 'recording') continue;
      const { recording } = msg;
      const s = recording.performance.server.latest;
      console.log('Server', {
        simHz: s.hz, sentHz: s.sentHz, meanMs: s.meanMs, p95Ms: s.p95Ms, p99Ms: s.p99Ms,
        late: s.late, navigationMs: s.lastWaitMs, rssMiB: s.rssMiB, trips: s.completed,
        distinctArrivals: s.distinctArrivals, moving: s.moving, blocked: s.blocked,
        longestWaitTicks: s.longestWaitTicks, longestWaitId: s.longestWaitId,
      });
      const result = verify(recording);
      console.log(`MATCH at tick ${result.tick} across ${result.checkpoints} checkpoints`);
      if (fleet) {
        assert.ok(s.vehicles);
        assert.equal(recording.focus, fleet);
        if (mixed) {
          assert.ok(s.traffic && s.pedestrians);
          assert.equal(s.pedestrians.walking + s.pedestrians.visiting, scenario.count);
          assert.equal(s.traffic.vehicleTrips + s.pedestrians.arrivals, result.completed);
          if (fixture === 'capacity') {
            assert.equal(recording.scenario.map?.lots.length, 500);
            assert.equal(s.pedestrians.unreachableLots, 0);
            assert.equal(s.traffic.impacts + s.traffic.overlaps, 0);
          }
          console.log('Mixed traffic', s.traffic);
        }
        assert.ok(recording.inspection.selected.vehicle);
        assert.equal(recording.commands.length, 0);
        assert.equal(s.vehicles.sweptChecks, fleet * result.tick);
        assert.equal(s.completed, result.completed);
        console.log('Vehicles', s.vehicles);
        return;
      }
      if (pedestrians) {
        assert.ok(s.pedestrians);
        assert.equal(s.pedestrians.walking + s.pedestrians.visiting, scenario.count);
        assert.equal(s.pedestrians.arrivals, result.completed);
        assert.equal(recording.commands.length, 0);
        assert.equal(recording.focus, 1000);
        console.log('Pedestrians', s.pedestrians);
        return;
      }
      assert.equal(recording.commands.length, 1);
      const command = recording.commands[0];
      assert.equal(command.entity, 1000);
      command.point.z = -10;
      assert.throws(() => verify(recording), new RegExp(`diverged at checkpoint tick ${command.tick}\\b`));
      console.log(`Changed destination detected at tick ${command.tick}`);
      return;
    }
    throw new Error('Disconnected before export');
  } finally {
    for (const { socket } of peers) socket.terminate();
    await app.close();
  }
}

const selected: Fixture[] = layout ? [layout as Fixture] : ['island', 'open', 'passage'];
for (const fixture of selected) {
  for (const n of [2, 4]) {
    if (!clients || n === Number(clients)) await measure(fixture, n);
  }
}
