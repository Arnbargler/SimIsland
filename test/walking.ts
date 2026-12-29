import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { clearSegment, generateArena, speed } from '../src/arena.js';
import type { IslandMap } from '../src/map.js';
import { compileNetwork } from '../src/network.js';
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

// Check every step, including turns, on either street orientation. The
// broad phase below uses the previous position, independently of steering.
export function walkDistrict(t: TestContext, map: IslandMap, stop: number, revision: string) {
  const count = 1000, seed = 42;
  const arena = generateArena({ version: 2, layout: 'island', map, count, seed });
  assert.equal(arena.revision, revision);
  const { radius, bounds, walls } = arena;
  const geometry = { radius, bounds, walls };
  const crossings = compileNetwork(map.roads).crossings.map(({ area, road }) => {
    const horizontal = map.roads.find(r => r.id === road)!.axis === 'x';
    return {
      horizontal,
      start: (horizontal ? area.minX : area.minZ) + radius,
      end: (horizontal ? area.maxX : area.maxZ) - radius,
      near: (horizontal ? area.minZ : area.minX) - radius,
      far: (horizontal ? area.maxZ : area.maxX) + radius,
    };
  });
  const entered = new Int8Array(count);
  const side = new Int8Array(count);
  const run = new Session(arena), c = run.crowd;
  const x = c.x.slice(), z = c.z.slice(), trips = c.trips.slice();
  const goals = arena.goals.slice(), last = new Uint32Array(count);
  const order = arena.starts.map((_, i) => i);
  const limits = order.map(i => speed(seed, i + 1) / HZ + 1e-10);
  const reach = 2 * (radius + Math.max(...limits));
  // Work backwards from the exact end so the final five minutes are whole.
  const minute = HZ * 60;
  const windows = Array.from({ length: Math.ceil(stop / minute) }, () => ({ trips: 0, forward: crossings.map(() => 0), back: crossings.map(() => 0) }));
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
      // Count only full traversals. Touching the centreline and
      // returning to the same pavement earns none.
      const active = entered[i] - 1;
      for (let k = active >= 0 ? active : 0; k < crossings.length; k++) {
        const span = crossings[k], along = span.horizontal ? tx : tz, across = span.horizontal ? tz : tx;
        if (along >= span.start && along <= span.end && across > span.near && across < span.far) {
          if (!entered[i]) {
            const before = span.horizontal ? z[i] : x[i];
            if (before <= span.near || before >= span.far) {
              entered[i] = k + 1;
              side[i] = before <= span.near ? -1 : 1;
            }
          }
          break;
        }
        if (active >= 0) {
          if (side[i] === 1 && across <= span.near) window.back[k]++;
          if (side[i] === -1 && across >= span.far) window.forward[k]++;
          entered[i] = 0;
          break;
        }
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
  const completed = windows.reduce((n, w) => n + w.trips, 0);
  const totals = crossings.map((_, i) => ({
    back: windows.reduce((n, w) => n + w.back[i], 0),
    forward: windows.reduce((n, w) => n + w.forward[i], 0),
  }));
  t.diagnostic(`${completed} trips, ${Math.min(...trips)}–${Math.max(...trips)} per shape, ` +
    `peak wait ${(peakWait / HZ).toFixed(2)} s, longest interval without arrival ${(longestGap / HZ).toFixed(2)} s`);
  t.diagnostic(`Final five minutes, ${active} distinct arrivals. Trips per minute ${late.map(w => w.trips).join(', ')}`);
  t.diagnostic(`Complete crossings by direction: ${totals.map(v => v.back + '/' + v.forward).join(', ')}`);
  assert.equal(completed, c.completed);
  assert.ok(windows.every(w => w.trips >= 2000), 'trip count collapsed');
  assert.equal(active, count, 'every shape must still be completing trips at the end');
  assert.ok(longestGap < 5 * minute, 'a shape went five minutes without arriving');
  const replay = verifyIncident(run.capture());
  assert.equal(replay.checkpoints, Math.ceil(stop / HZ) + 1);
  assert.equal(replay.completed, c.completed);
  return { totals, windows };
}
