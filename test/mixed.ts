import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { generateArena } from '../src/arena.js';
import { footprint } from '../src/drive.js';
import { coursePoints, sampleCourse } from '../src/driveCourse.js';
import { overlaps } from '../src/geometry.js';
import { engineeringMap } from '../src/map.js';
import { clearTiles } from '../src/navigation.js';
import { HZ } from '../src/protocol.js';
import { Session, verifyIncident } from '../src/session.js';
import { Traffic } from '../src/traffic.js';
import { vehicles } from '../src/turns.js';

// An optional previous island recording supplies just the map and seed.
// Keep the input outside Git. Exercise the current movement revision.
const source = process.env.SIMISLAND_REPLAY;
const { map, seed } = source ? JSON.parse(readFileSync(source, 'utf8')).scenario : { map: engineeringMap(), seed: 42 };
const fleetSize = Number(process.env.MIXED_VEHICLES ?? 24);
const seconds = Number(process.env.MIXED_SECONDS ?? 180);

test('mixed traffic • every pedestrian against every vehicle, progress and replay', t => {
  assert.ok(map?.roads && Number.isInteger(seed));
  assert.ok(Number.isInteger(seconds) && seconds >= 60 && seconds <= 3600);
  const world = generateArena({ version: 2, layout: 'island', map, seed, count: 1000, travel: 'mixed',
    vehicleCount: fleetSize, drive: { profile: -1, speed: 40, direction: 0, network: true } });
  const run = new Session(world), a = run.actors;
  assert.ok(a instanceof Traffic);
  const { fleet, crowd } = a;
  const x = a.x.slice(), z = a.z.slice(), angles = fleet.headings.slice();
  const crossings = world.ground!.crossings;
  const occupied = fleet.drivers.map(d => {
    const box = footprint(d.pose, d.plan.profile);
    return crossings.map(c => c.tiles.some(tile => overlaps(tile, box)));
  });
  const stoppedAt = fleet.drivers.map(() => -Infinity);
  let entries = 0, occupiedEntries = 0;
  let nearest = Infinity, vehicleWait = 0, walkerWait = 0;
  const yielding = new Set<number>(), waiting = new Set<number>();
  for (let tick = 1; tick <= HZ * seconds; tick++) {
    run.step();
    assert.equal(crowd.tick, fleet.tick);
    assert.equal(a.x.length, 1000 + fleetSize);
    // Independently project walker centres onto the two axes of each
    // vehicle, using the two actual poses and a halfway sample. Broad
    // rejection covers a 10.15 m engine's full reach from its rear axle.
    for (const [i, driver] of fleet.drivers.entries()) {
      // Compare actual bodies to the full painted area, independently of
      // compiled stop stations. Check both sides of the entry tick.
      const box = footprint(driver.pose, driver.plan.profile);
      if (!driver.speed) stoppedAt[i] = driver.odometer;
      for (const [k, c] of crossings.entries()) {
        const on = overlaps(c.area, box) && c.tiles.some(tile => overlaps(tile, box));
        if (on && !occupied[i][k]) {
          entries++;
          for (let j = a.vehicleCount; j < a.x.length; j++) {
            if (!clearTiles(c.tiles, x[j], z[j], a.x[j], a.z[j], world.radius)) {
              const status = a.vehicleStatus(i + 1).crossing;
              // Measure the last metre along the path. On a tight turn
              // the fire engine's outer corner sweeps substantially farther.
              assert.ok(driver.odometer - stoppedAt[i] <= 1 + 1 / HZ + 1e-5 &&
                driver.speed <= 1 && status?.creeping && status.passed === 3,
                `Vehicle #${i + 1} entered crossing ${k + 1} without a stop and a gap at tick ${tick}`);
              occupiedEntries++;
              break;
            }
          }
        }
        occupied[i][k] = on;
      }
      const v = vehicles[driver.plan.profile];
      const angle = fleet.headings[i] - angles[i];
      const half = angles[i] + Math.atan2(Math.sin(angle), Math.cos(angle)) / 2;
      const headings = [angles[i], half, fleet.headings[i]];
      const cos = headings.map(Math.cos), sin = headings.map(Math.sin);
      for (let j: number = a.vehicleCount; j < a.x.length; j++) {
        const dx = a.x[j] - a.x[i], dz = a.z[j] - a.z[i];
        if (Math.abs(dx) > 12 || Math.abs(dz) > 12) continue;
        for (let k = 0; k < 3; k++) {
          const u = (x[j] - x[i]) * (1 - k / 2) + dx * k / 2;
          const w = (z[j] - z[i]) * (1 - k / 2) + dz * k / 2;
          const longitudinal = u * cos[k] + w * sin[k];
          const transverse = Math.abs(w * cos[k] - u * sin[k]);
          const gap = Math.hypot(Math.max(0, -v.rear - longitudinal, longitudinal - v.wheelbase - v.front),
            Math.max(0, transverse - v.width / 2)) - world.radius;
          if (gap < -1e-6) throw new Error(`Vehicle #${i + 1} and walker #${j + 1} overlap by ${-gap} m at tick ${tick}`);
          nearest = Math.min(nearest, gap);
        }
      }
      if (a.yieldingTo[i]) yielding.add(i);
      vehicleWait = Math.max(vehicleWait, a.waitTicks[i]);
    }
    for (let j: number = a.vehicleCount; j < a.x.length; j++) {
      if (a.yieldingTo[j]) waiting.add(j);
      walkerWait = Math.max(walkerWait, a.waitTicks[j]);
    }
    x.set(a.x); z.set(a.z); angles.set(fleet.headings);
  }
  const stats = a.stats(), p = crowd.pedestrianStats()!;
  t.diagnostic(`${entries} marked crossing entries, ${occupiedEntries} occupied entries after stopping, ${stats.creeps} slow starts`);
  t.diagnostic(`Seed ${seed}, ${seconds} s, ${world.scenario.map!.roads.length} roads, ${fleet.completed} vehicle checkpoints, ` +
    `${p.arrivals} lot arrivals, ${p.crossings} marked and ${p.unmarkedCrossings} unmarked crossings`);
  t.diagnostic(`${stats.yields} yields, ${stats.resumes} releases, ${yielding.size} drivers yielded, ${waiting.size} walkers waited, ` +
    `longest waits ${(vehicleWait / HZ).toFixed(2)} s driving and ${(walkerWait / HZ).toFixed(2)} s walking`);
  t.diagnostic(`Minimum independent gap ${nearest.toFixed(4)} m, ${stats.impacts} impacts, ${stats.overlaps} overlaps, ` +
    `${fleet.stats().safetyStops} safety stops, vehicle checkpoints ${Array.from(fleet.trips)}`);
  t.diagnostic(`${fleetSize} vehicles, ${fleet.stats().junctions?.passed} junctions cleared`);
  assert.ok(fleet.trips.every(n => n > 0));
  assert.ok(p.arrivals && p.crossings && stats.yields && stats.resumes && waiting.size);
  assert.equal(stats.overlaps, 0);
  assert.equal(stats.impacts, 0);
  assert.equal(stats.yields, stats.resumes + stats.yieldingVehicles);
  const result = verifyIncident(JSON.parse(JSON.stringify(run.capture())));
  assert.equal(result.digest, run.checkpoint().digest);
  assert.equal(result.completed, a.completed);
  t.diagnostic(`MATCH at all ${result.checkpoints} checkpoints`);
});

test('pedestrians can get around every side of all five stopped vehicle profiles', t => {
  const island = engineeringMap();
  island.lots = [];
  let cases = 0, longest = 0;
  for (const [profile, v] of vehicles.entries()) {
    const arena = generateArena({ version: 2, layout: 'island', seed: 42, count: 1, vehicleCount: 1,
      travel: 'mixed', drive: { profile, speed: 40, direction: 1 }, map: island });
    const plan = arena.fleet![0];
    const front = v.wheelbase + v.front, rear = -v.rear, half = v.width / 2;
    for (const angle of [0, .6, 1.5, 2.7]) {
      plan.start = coursePoints(plan.course.samples).find(p => p.heading >= angle)!.distance;
      const p = sampleCourse(plan.course, plan.start);
      const c = Math.cos(p.heading), s = Math.sin(p.heading);
      const at = (u: number, h: number) => ({ x: p.x + u * c - h * s, z: p.z + u * s + h * c });
      for (const side of [-.95, 0, .95]) for (const gap of [.49, 2.1]) {
        const u = rear + (front - rear) * (side + 1) / 2;
        const z = half * side;
        for (const [start, goal] of [
          [at(front + gap, z), at(rear - 3, z)], [at(rear - gap, z), at(front + 3, z)],
          [at(u, -half - gap), at(u, half + 3)], [at(u, half + gap), at(u, -half - 3)],
        ]) {
          arena.starts = [start];
          const a = new Traffic(arena, [[goal]]);
          a.fleet.drivers[0].dwell = 30 * HZ;
          while (!a.crowd.completed && a.tick < 20 * HZ) a.step();
          assert.equal(a.crowd.completed, 1, JSON.stringify({ profile, angle, start, goal }));
          assert.equal(a.fleet.drivers[0].odometer, 0);
          assert.equal(a.stats().overlaps + a.stats().impacts + a.fleet.stats().safetyStops, 0);
          longest = Math.max(longest, a.tick);
          cases++;
        }
      }
    }
  }
  t.diagnostic(`${cases} approaches, longest trip ${(longest / HZ).toFixed(2)} seconds`);
});
