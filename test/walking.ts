import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { clearSegment, generateArena, speed } from '../src/arena.js';
import type { IslandMap } from '../src/map.js';
import { compileNetwork, corners, crossingWidth, laneWidth, pavementPoint, roadSections } from '../src/network.js';
import { HZ } from '../src/protocol.js';
import { Session, verifyIncident } from '../src/session.js';
import type { Point, Rect } from '../src/world.js';

// Independent sweep along X, without the crowd's neighbour grid or its
// collision predicate. Positions change little per tick, so keep the order.
export function checkPairs(run: Session, x: Float64Array, z: Float64Array, order: number[], reach: number) {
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
export function measureDistrict(t: TestContext, map: IslandMap, stop: number, revision: string) {
  const count = 1000, seed = 42;
  const arena = generateArena({ version: 2, layout: 'island', map, count, seed });
  assert.equal(arena.revision, revision);
  const { radius, bounds, walls } = arena;
  // Measure in the crossing's own frame. On a bend use only the width
  // shared by both kerbs, and require the whole walker to clear the most
  // distant point of either kerb, including the apex between the ends.
  const crossings = compileNetwork(map.roads).crossings.map(({ road, offset }) => {
    const r = map.roads.find(r => r.id === road)!;
    const a = pavementPoint(r, offset, 0), b = pavementPoint(r, offset, 1);
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    const nx = (b.x - a.x) / length, nz = (b.z - a.z) / length;
    const sign = r.axis === 'x' ? 1 : -1;
    const ux = sign * nz, uz = -sign * nx;
    const along = (p: Point) => ux * p.x + uz * p.z;
    const across = (p: Point) => nx * p.x + nz * p.z;
    const left = offset - crossingWidth / 2, right = offset + crossingWidth / 2;
    const edge = (at: number) => [-laneWidth, laneWidth].map(w => along(pavementPoint(r, at, w)));
    const sides = roadSections(r, -laneWidth, laneWidth, left, right).flatMap(corners).map(across);
    return { nx, nz, ux, uz, start: Math.max(...edge(left)) + radius, end: Math.min(...edge(right)) - radius,
      near: Math.min(...sides) - radius, far: Math.max(...sides) + radius };
  });
  const entered = new Int8Array(count);
  const side = new Int8Array(count);
  const run = new Session(arena), c = run.crowd;
  const x = c.x.slice(), z = c.z.slice(), trips = c.trips.slice();
  const goals = arena.goals.slice(), last = new Uint32Array(count);
  const order = arena.starts.map((_, i) => i);
  const limits = order.map(i => speed(seed, i + 1) / HZ + 1e-10);
  const reach = 2 * (radius + Math.max(...limits));
  // Independent broad phase. Each speed-checked step keeps the entire
  // swept disc inside this block's reach. Refresh from all walls once per
  // second, then test every step against every reachable tile without the
  // simulation's spatial index. Apply the same bound to crossing candidates.
  const local = order.map(() => ({ radius, bounds, walls: [] as Rect[], gates: [] as number[] }));
  function refresh() {
    for (const i of order) {
      const distance = limits[i] * HZ + 1e-8;
      const pad = radius + distance;
      const area = local[i];
      area.walls.length = area.gates.length = 0;
      for (const wall of walls) {
        if (wall.maxX >= x[i] - pad && wall.minX <= x[i] + pad &&
            wall.maxZ >= z[i] - pad && wall.minZ <= z[i] + pad) area.walls.push(wall);
      }
      for (let k = 0; k < crossings.length; k++) {
        const g = crossings[k], u = g.ux * x[i] + g.uz * z[i], v = g.nx * x[i] + g.nz * z[i];
        if (u >= g.start - distance && u <= g.end + distance &&
            v >= g.near - distance && v <= g.far + distance) area.gates.push(k);
      }
    }
  }
  // Work backwards from the exact end so the final five minutes are whole.
  const minute = HZ * 60;
  const windows = Array.from({ length: Math.ceil(stop / minute) }, () => ({ trips: 0, forward: crossings.map(() => 0), back: crossings.map(() => 0) }));
  let peakWait = 0, longestGap = 0;
  while (run.tick < stop) {
    if (run.tick % HZ === 0) refresh();
    run.step();
    const window = windows[windows.length - 1 - Math.floor((stop - run.tick) / minute)];
    for (let i = 0; i < count; i++) {
      const tx = c.x[i], tz = c.z[i];
      if (!((tx - x[i]) ** 2 + (tz - z[i]) ** 2 <= limits[i] ** 2) ||
          !clearSegment(local[i], x[i], z[i], tx, tz)) {
        assert.fail(`Illegal step by #${i + 1} at tick ${run.tick}`);
      }
      // Count only full traversals. Touching the centreline and
      // returning to the same pavement earns none.
      const active = entered[i] - 1;
      for (const k of local[i].gates) {
        if (active >= 0 && active !== k) continue;
        const span = crossings[k], along = span.ux * tx + span.uz * tz, across = span.nx * tx + span.nz * tz;
        if (along >= span.start && along <= span.end && across > span.near && across < span.far) {
          if (!entered[i]) {
            const before = span.nx * x[i] + span.nz * z[i];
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
  assert.equal(active, count, 'every shape must still be completing trips at the end');
  assert.ok(longestGap < 5 * minute, 'a shape went five minutes without arriving');
  const replay = verifyIncident(run.capture());
  assert.equal(replay.checkpoints, Math.ceil(stop / HZ) + 1);
  assert.equal(replay.completed, c.completed);
  return { totals, windows };
}

// The compact districts share a throughput floor. Longer routes on a
// dispersed island have a separate, deterministic trip-count regression.
export function walkDistrict(t: TestContext, map: IslandMap, stop: number, revision: string) {
  const result = measureDistrict(t, map, stop, revision);
  assert.ok(result.windows.every(w => w.trips >= 2000), 'trip count collapsed');
  return result;
}
