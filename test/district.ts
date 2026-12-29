import assert from 'node:assert/strict';
import test from 'node:test';
import { clearSegment, generateArena, speed } from '../src/arena.js';
import { crossingTestMap, roadGeometry } from '../src/map.js';
import { HZ } from '../src/protocol.js';
import { Session, verifyIncident } from '../src/session.js';

// Independent sweep along X, without the crowd's neighbour grid or its
// collision predicate. Positions change little per tick, so keep the order.
function checkPairs(run: Session, x: Float64Array, z: Float64Array, order: number[], reach: number) {
  const c = run.crowd, minSq = (2 * run.world.radius - 1e-10) ** 2;
  for (let k = 1; k < order.length; k++) {
    const i = order[k];
    let p = k;
    while (p && x[order[p - 1]] > x[i]) {
      order[p] = order[p - 1];
      p--;
    }
    order[p] = i;
  }
  for (let a = 0; a < order.length; a++) {
    const i = order[a];
    for (let b = a + 1; b < order.length; b++) {
      const j = order[b], rx = x[j] - x[i], rz = z[j] - z[i];
      if (rx > reach) break;
      if (Math.abs(rz) > reach) continue;
      // Closest separation throughout both accepted steps, including stops.
      const dx = c.x[j] - c.x[i] - rx, dz = c.z[j] - c.z[i] - rz;
      const lengthSq = dx * dx + dz * dz;
      const t = lengthSq ? Math.max(0, Math.min(1, -(rx * dx + rz * dz) / lengthSq)) : 0;
      if ((rx + dx * t) ** 2 + (rz + dz * t) ** 2 < minSq) {
        assert.fail(`Overlap between #${i + 1} and #${j + 1} at tick ${run.tick}`);
      }
    }
  }
}

// Recreate the edited LAN district from placements alone. Stage 2.0 made
// 1,000 first arrivals before the second crossing stopped clearing. A
// wall-only experiment still jammed after 17 minutes, so run to the end.
test('seed 42 • two streets • 23 lots • 89891 ticks', t => {
  const map = crossingTestMap(), count = 1000, seed = 42, stop = 89891;
  const arena = generateArena({ version: 2, layout: 'island', map, count, seed });
  assert.equal(arena.revision, 'v2-island-42-1000-e6023d44aae5b00d8daefbb911d0903acf9c4ed19ab0a01684cdfd21b4910caf');
  const { radius, bounds, walls } = arena;
  const geometry = { radius, bounds, walls }; // Force a full scan for each step.
  const { crossing } = roadGeometry(map.roads[1]);
  const northEdge = crossing.minZ - radius, southEdge = crossing.maxZ + radius;
  const entered = new Int8Array(count);
  const run = new Session(arena), c = run.crowd;
  const x = c.x.slice(), z = c.z.slice(), trips = c.trips.slice();
  const goals = arena.goals.slice(), last = new Uint32Array(count);
  const order = arena.starts.map((_, i) => i);
  const limits = order.map(i => speed(seed, i + 1) / HZ + 1e-10);
  const reach = 2 * (radius + Math.max(...limits));
  // Work backwards from the exact end so the final five minutes are whole.
  const minute = HZ * 60;
  const windows = Array.from({ length: Math.ceil(stop / minute) }, () => ({ trips: 0, north: 0, south: 0 }));
  let peakWait = 0, longestGap = 0;
  while (run.tick < stop) {
    run.step();
    const window = windows[windows.length - 1 - Math.floor((stop - run.tick) / minute)];
    for (let i = 0; i < count; i++) {
      const tx = c.x[i], tz = c.z[i];
      if (!((tx - x[i]) ** 2 + (tz - z[i]) ** 2 <= limits[i] ** 2) ||
          !clearSegment(geometry, x[i], z[i], tx, tz)) {
        assert.fail(`Illegal step by #${i + 1} at tick ${run.tick}`);
      }
      // Count only complete traversals. A retreat to the same pavement,
      // a centre-line oscillation or a walk around a road end earns none.
      if (tx >= crossing.minX + radius && tx <= crossing.maxX - radius &&
          tz > northEdge && tz < southEdge) {
        if (z[i] <= northEdge) entered[i] = -1;
        if (z[i] >= southEdge) entered[i] = 1;
      } else if (entered[i]) {
        if (entered[i] === 1 && tz <= northEdge) window.north++;
        if (entered[i] === -1 && tz >= southEdge) window.south++;
        entered[i] = 0;
      }
      peakWait = Math.max(peakWait, c.waitTicks[i]);
      longestGap = Math.max(longestGap, run.tick - last[i]);
      if (trips[i] !== c.trips[i]) {
        if (++trips[i] !== c.trips[i] || tx !== goals[i].x || tz !== goals[i].z) {
          assert.fail(`False arrival by #${i + 1} at tick ${run.tick}`);
        }
        goals[i] = c.goal(i + 1);
        last[i] = run.tick;
        window.trips++;
      }
    }
    checkPairs(run, x, z, order, reach);
    x.set(c.x);
    z.set(c.z);
  }
  const late = windows.slice(-5), active = last.filter(tick => tick > stop - 5 * minute).length;
  const sum = (key: keyof typeof windows[number]) => windows.reduce((n, w) => n + w[key], 0);
  t.diagnostic(`${sum('trips')} trips, ${Math.min(...trips)}–${Math.max(...trips)} per shape, ` +
    `${sum('north')} north, ${sum('south')} south, peak wait ${(peakWait / HZ).toFixed(2)} s, ` +
    `longest interval without arrival ${(longestGap / HZ).toFixed(2)} s`);
  t.diagnostic(`Final five minutes, ${active} distinct arrivals. Trips/north/south per minute ` +
    late.map(w => `${w.trips}/${w.north}/${w.south}`).join(', '));
  // Fixture-specific regression floors. These never drive the simulation.
  assert.equal(sum('trips'), c.completed);
  for (const [i, w] of windows.entries()) {
    assert.ok(w.north >= 10 && w.south >= 10, `Second crossing stalled in window ${i + 1}`);
    assert.ok(w.trips >= 2000, `Trip count collapsed in window ${i + 1}`);
  }
  assert.equal(active, count, 'every shape must still be completing trips at the end');
  assert.ok(longestGap < 5 * minute, 'a shape went five minutes without arriving');
  const replay = verifyIncident(run.capture());
  assert.equal(replay.checkpoints, 1500);
  assert.equal(replay.completed, c.completed);
});
