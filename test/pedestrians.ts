import assert from 'node:assert/strict';
import test from 'node:test';
import { generateArena } from '../src/arena.js';
import { sections } from '../src/lots.js';
import { editableMap, engineeringMap, lotGeometry, twoLotMap } from '../src/map.js';
import { planes } from '../src/geometry.js';
import { compileNetwork, crossingWidth, laneWidth, roadSections } from '../src/network.js';
import { HZ } from '../src/protocol.js';
import { sample } from '../src/sample.js';
import { Session, verifyIncident } from '../src/session.js';
import { timings } from '../src/telemetry.js';
import type { Rect } from '../src/world.js';
import { checkPairs } from './walking.js';

// Road lab uses axis-aligned pads and door thresholds, even on its two bows.
function inside(r: Rect, x: number, z: number, margin = 0) {
  return x >= r.minX + margin && x <= r.maxX - margin && z >= r.minZ + margin && z <= r.maxZ - margin;
}

// Reconstruct the shell from each pad and its marked threshold, independent
// of the simulation's wall generation, broad phase and collision code.
function perimeter({ pad, door, threshold }: ReturnType<typeof lotGeometry>) {
  const { minX, minZ, maxX, maxZ } = pad;
  const thickness = .04;
  const walls = [
    { ...pad, maxX: minX + thickness }, { ...pad, minX: maxX - thickness },
    { ...pad, maxZ: minZ + thickness }, { ...pad, minZ: maxZ - thickness },
  ];
  return walls.flatMap((wall, i) => {
    if (!inside(wall, door.x, door.z)) return [wall];
    return i < 2
      ? [{ ...wall, maxZ: threshold.minZ }, { ...wall, minZ: threshold.maxZ }]
      : [{ ...wall, maxX: threshold.minX }, { ...wall, minX: threshold.maxX }];
  });
}

function distanceSq(w: Rect, x: number, z: number) {
  return Math.max(w.minX - x, 0, x - w.maxX) ** 2 + Math.max(w.minZ - z, 0, z - w.maxZ) ** 2;
}

// The centre moves less than one radius, so wall intersections always
// implicate an endpoint. A glancing hit can also occur at a wall corner
// during the step. Test its closest approach to the moving centre.
function hits(w: Rect, x: number, z: number, tx: number, tz: number, radius: number) {
  if (Math.max(x, tx) + radius < w.minX || Math.min(x, tx) - radius > w.maxX ||
      Math.max(z, tz) + radius < w.minZ || Math.min(z, tz) - radius > w.maxZ) return false;
  const rr = (radius - 1e-8) ** 2;
  if (distanceSq(w, x, z) < rr || distanceSq(w, tx, tz) < rr) return true;
  const dx = tx - x, dz = tz - z, lengthSq = dx * dx + dz * dz;
  for (const cx of [w.minX, w.maxX]) for (const cz of [w.minZ, w.maxZ]) {
    const dot = dx * (cx - x) + dz * (cz - z);
    if (dot <= 0 || dot >= lengthSq) continue;
    if ((x + dx * dot / lengthSq - cx) ** 2 + (z + dz * dot / lengthSq - cz) ** 2 < rr) return true;
  }
  return false;
}

test('Road lab • 1,000 pedestrians • three minutes of lot trips and replay', t => {
  const seed = 42, count = 1000, minute = HZ * 60, stop = 3 * minute;
  const map = editableMap(engineeringMap());
  const arena = generateArena({ version: 2, layout: 'island', travel: 'lots', map, count, seed });
  const run = new Session(arena), c = run.crowd;
  const { walks, bounds, radius } = arena;
  assert.ok(walks && c.visits);
  assert.equal(walks.unreachableLots, 0);
  assert.equal(walks.entrances.length, map.lots.length);
  for (const a of walks.entrances) for (const b of walks.entrances) {
    assert.ok(a.next[b.node] >= 0, `No pedestrian connection from lot ${b.id} to ${a.id}`);
  }

  // Rebuild preferred pavement from the map and its explicit markings without
  // using any of the route planner's surfaces, nodes or crossing counters.
  const road = (id: number) => map.roads.find(r => r.id === id)!;
  const lots = map.lots.map(l => {
    const building = lotGeometry(road(l.road), l);
    return { ...building, id: l.id, arrivals: 0, walls: perimeter(building) };
  });
  assert.ok(lots.every(l => !l.pad.outline && !l.threshold.outline));
  const { sidewalks, crossings } = compileNetwork(map.roads);
  assert.equal(crossings.length, 21);
  assert.ok(crossings.every(gate => !gate.automatic));
  const stripes = map.roads.flatMap(r => r.crossings!.flatMap(s =>
    roadSections(r, -laneWidth, laneWidth, s - crossingWidth / 2, s + crossingWidth / 2)));
  const pavement = [...sidewalks, ...stripes, ...lots.flatMap(l => [l.pad, ...sections(l.walk)])];
  function offPavement(x: number, z: number) {
    return !pavement.some(t => inside(t, x, z) &&
      (!t.outline || planes(t).every(p => x * p.x + z * p.z <= p.d + 1e-8)));
  }
  const x = c.x.slice(), z = c.z.slice(), trips = c.trips.slice();
  const { destination, remaining } = c.visits;
  const targets = Array.from(destination, id => lots.find(l => l.id === id)!);
  const goals = arena.goals.map(p => ({ ...p }));
  const entered = new Uint8Array(count), dwell = new Uint32Array(count);
  const order = arena.starts.map((_, i) => i);
  const limits = order.map(i => (1.15 + .65 * sample(seed, i + 1, 0, 1)) / HZ + 1e-10);
  const reach = 2 * (radius + Math.max(...limits));
  assert.ok(Math.max(...limits) < radius);
  const nearby = order.map(() => [] as typeof lots);
  const costs: number[] = [], perMinute = new Uint32Array(stop / minute);
  const durations = new Set<number>();
  let arrivals = 0, departures = 0, peakWait = 0, peakOff = 0;
  while (run.tick < stop) {
    // Each speed-checked step stays within this one-second search radius.
    if (!(run.tick % HZ)) for (const i of order) {
      nearby[i].length = 0;
      const pad = radius + limits[i] * HZ;
      for (const lot of lots) if (inside(lot.pad, x[i], z[i], -pad)) nearby[i].push(lot);
    }
    const before = performance.now();
    run.step();
    costs.push(performance.now() - before);
    for (let i = 0; i < count; i++) {
      const tx = c.x[i], tz = c.z[i], lot = targets[i];
      if (!((tx - x[i]) ** 2 + (tz - z[i]) ** 2 <= limits[i] ** 2) ||
          !inside(bounds, tx, tz, radius)) {
        assert.fail(`Illegal step by #${i + 1} at tick ${run.tick}`);
      }
      for (const building of nearby[i]) {
        for (const wall of building.walls) {
          if (hits(wall, x[i], z[i], tx, tz, radius)) {
            assert.fail(`#${i + 1} hit building ${building.id} at tick ${run.tick}`);
          }
        }
        const nowInside = inside(building.pad, tx, tz);
        if (inside(building.pad, x[i], z[i]) !== nowInside) {
          if (!inside(building.threshold, tx, tz)) assert.fail(`Missed door of ${building.id} at tick ${run.tick}`);
          if (building === lot) entered[i] = Number(nowInside);
        }
      }
      peakWait = Math.max(peakWait, c.waitTicks[i]);
      if (dwell[i] === 1) {
        assert.notEqual(destination[i], lot.id);
        assert.equal(remaining[i], 0);
        assert.equal(c.trips[i], trips[i]);
        targets[i] = lots.find(l => l.id === destination[i])!;
        goals[i] = { ...c.goal(i + 1) };
        assert.ok(inside(targets[i].pad, goals[i].x, goals[i].z, radius));
        entered[i] = dwell[i] = 0;
        departures++;
        continue;
      }
      if (destination[i] !== lot.id) assert.fail(`Early destination change for #${i + 1} at tick ${run.tick}`);
      if (dwell[i]) {
        if (remaining[i] !== --dwell[i] || tx !== x[i] || tz !== z[i] ||
            c.trips[i] !== trips[i] || c.waitTicks[i] || c.blockedBy[i]) {
          assert.fail(`Broken visit by #${i + 1} at tick ${run.tick}`);
        }
        continue;
      }
      if (remaining[i] || c.trips[i] !== trips[i]) {
        if (++trips[i] !== c.trips[i] || !entered[i] || !inside(lot.pad, tx, tz, radius) ||
            tx !== goals[i].x || tz !== goals[i].z || remaining[i] < HZ * 4 || remaining[i] >= HZ * 13) {
          assert.fail(`False arrival by #${i + 1} at lot ${lot.id} on tick ${run.tick}`);
        }
        dwell[i] = remaining[i];
        durations.add(dwell[i]);
        perMinute[Math.floor((run.tick - 1) / minute)]++;
        lot.arrivals++;
        arrivals++;
      }
    }
    // Passing on the grass or road is legal. Check the instantaneous
    // headcount against independently drawn tile geometry once a second.
    if (!(run.tick % HZ)) {
      let off = 0;
      for (let i = 0; i < count; i++) if (offPavement(c.x[i], c.z[i])) off++;
      assert.equal(c.pedestrianStats()!.offPavement, off, `Off pavement at tick ${run.tick}`);
      peakOff = Math.max(peakOff, off);
    }
    checkPairs(run, x, z, order, reach);
    x.set(c.x);
    z.set(c.z);
  }
  const stats = c.pedestrianStats()!;
  assert.equal(arrivals, stats.arrivals);
  assert.equal(arrivals - departures, stats.visiting);
  assert.equal(stats.walking + stats.visiting, count);
  assert.ok(departures && stats.crossings && durations.size > 1);
  assert.ok(Number.isInteger(stats.unmarkedCrossings) && stats.unmarkedCrossings >= 0);
  assert.ok(perMinute.every(n => n > 0), 'lot traffic stopped');
  for (const lot of lots) assert.ok(lot.arrivals, `No visits to lot ${lot.id}`);
  const elapsed = timings(costs);
  t.diagnostic(`${count * stop} body sweeps, ${arrivals} arrivals at ${lots.length} lots, ${departures} departures, ` +
    `${stats.crossings} marked and ${stats.unmarkedCrossings} unmarked crossings, ` +
    `${peakOff} peak off pavement at 1 Hz, peak wait ${(peakWait / HZ).toFixed(2)} s`);
  t.diagnostic(`Arrivals per minute ${perMinute.join(', ')}. ${trips.filter(n => n).length} distinct visitors.`);
  t.diagnostic(`Session step ms including checkpoints, excluding checks. Mean ${elapsed.meanMs}, ` +
    `p95 ${elapsed.p95Ms}, p99 ${elapsed.p99Ms}, maximum ${elapsed.maxMs}`);
  const replay = verifyIncident(JSON.parse(JSON.stringify(run.capture())));
  assert.equal(replay.checkpoints, stop / HZ + 1);
  assert.equal(replay.completed, arrivals);
  assert.equal(replay.digest, run.checkpoint().digest);
  t.diagnostic(`Replay MATCH at all ${replay.checkpoints} checkpoints`);
});

test('Two lots • opposing streams keep using both doors under load', t => {
  const run = new Session(generateArena({ version: 2, layout: 'island', travel: 'lots',
    seed: 42, count: 220, map: twoLotMap() }));
  const c = run.crowd, progress = c.progress!;
  const x = c.x.slice(), z = c.z.slice(), order = run.world.starts.map((_, i) => i);
  let before = [0, 0];
  for (let second = 1; second <= 150; second++) {
    for (let tick = 0; tick < HZ; tick++) {
      run.step();
      checkPairs(run, x, z, order, 2 * (run.world.radius + 1.8 / HZ));
      x.set(c.x);
      z.set(c.z);
    }
    if (second === 120) before = progress.locations().filter(p => p.arrivals !== undefined).map(p => p.arrivals!);
  }
  const rows = progress.locations(), doors = rows.filter(p => p.arrivals !== undefined);
  const stats = c.pedestrianStats()!;
  assert.equal(doors.length, 2);
  doors.forEach((door, i) => assert.ok(door.arrivals! > before[i], door.label + ' lost all throughput'));
  assert.equal(doors.reduce((total, door) => total + door.arrivals!, 0), c.completed);
  assert.equal(doors.reduce((total, door) => total + door.departures!, 0), c.completed - stats.visiting);
  assert.equal(rows.reduce((sum, p) => sum + (p.crossings ?? 0), 0), stats.crossings);
  assert.equal(rows.reduce((sum, p) => sum + (p.unmarkedCrossings ?? 0), 0), stats.unmarkedCrossings);
  assert.equal(Math.max(...rows.map(p => p.peakStallTicks)), stats.progress!.peakStallTicks);
  const replay = verifyIncident(JSON.parse(JSON.stringify(run.capture())));
  assert.equal(replay.digest, run.checkpoint().digest);
  t.diagnostic(`${c.completed} arrivals, ${doors.map(d => d.arrivals).join(' / ')} by lot, ` +
    `peak stall ${(stats.progress!.peakStallTicks / HZ).toFixed(2)} s, ${replay.checkpoints} checkpoints matched`);
});
