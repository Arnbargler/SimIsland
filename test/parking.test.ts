import assert from 'node:assert/strict';
import test from 'node:test';
import { generateArena, type Scenario } from '../src/arena.js';
import { footprint } from '../src/drive.js';
import { coursePoints, sampleCourse } from '../src/driveCourse.js';
import { Fleet } from '../src/fleet.js';
import { corners, overlaps, planes } from '../src/geometry.js';
import { twoLotMap, validateMap } from '../src/map.js';
import { parkingFrame, parkingLabMap, parkingLayouts, type ParkingKind } from '../src/parkingLayout.js';
import { parkingPath } from '../src/parkingPath.js';
import { HZ } from '../src/protocol.js';
import { Session, verifyIncident } from '../src/session.js';
import { vehicles } from '../src/turns.js';
import type { Point, Rect } from '../src/world.js';

const drive = { destinations: true, parking: true, direction: 0, network: true, speed: 40, profile: 0 } as const;
const base: Scenario = { version: 2, layout: 'island', seed: 42, count: 1, travel: 'vehicles', drive };
const inside = (rect: Rect, p: Point) => planes(rect).every(n => p.x * n.x + p.z * n.z < n.d + .01);

test('lot settings survive a round trip and a bad driveway cannot overwrite existing geometry', () => {
  const map = twoLotMap();
  map.lots[0].parking = 'single';
  map.lots[1].parking = 'none';
  const saved = JSON.stringify(map);
  const loaded = validateMap(JSON.parse(saved));
  const sites = parkingLayouts(loaded);
  assert.equal(sites.size, 1);
  assert.equal(sites.get(1)!.bays.length, 1);
  assert.equal(loaded.lots[1].parking, 'none');
  assert.equal(JSON.stringify(map), saved);
  map.lots[0].parking = 'angled';
  assert.throws(() => validateMap(map), /46 × 38/);
  map.lots[0].parking = 'single';
  map.lots[0].offset = 0;
  assert.throws(() => validateMap(map), /clear access/);
  assert.throws(() => generateArena({ ...base, map: loaded, drive: { ...drive, destinations: false } }), /point-to-point/);
  const noSpaces = twoLotMap();
  for (const l of noSpaces.lots) l.parking = 'none';
  assert.throws(() => generateArena({ ...base, map: noSpaces }), /No reachable driveways/);
});

test('both gears fit all four layouts for the full vehicle catalogue', () => {
  const map = parkingLabMap(), before = JSON.stringify(map);
  const w = generateArena({ ...base, count: 5, drive: { ...drive, profile: -1 }, map });
  for (const { journey, profile } of w.fleet!) {
    const { graph, variant } = journey!;
    const seen = new Set<ParkingKind>(), v = vehicles[profile];
    for (const target of graph.targets[variant]) {
      const site = graph.parking!.get(target.lot!)!;
      if (seen.has(site.kind)) continue;
      seen.add(site.kind);
      const frame = parkingFrame(site), course = graph.lanes.get(target.lane)!.paths[variant].course;
      for (const bay of site.bays) {
        const path = parkingPath(site, bay, course, target.station, profile);
        assert.ok(path);
        const forward = coursePoints(path.entry.samples);
        const back = coursePoints(path.exit.samples).reverse();
        assert.ok(forward.length > 50);
        for (const [k, pose] of forward.entries()) {
          const other = back[k];
          assert.equal(other.x, pose.x);
          assert.equal(other.z, pose.z);
          assert.equal(other.heading, pose.heading);
          assert.ok(Math.atan(Math.abs(pose.curvature * v.wheelbase)) * 180 / Math.PI <= v.lock);
          const box = footprint(pose, profile);
          assert.ok(!overlaps(box, site.frontage.pad));
          for (const p of corners(box)) {
            if (frame.local(p).z > 4.01) assert.ok(site.pavement.some(r => inside(r, p)), site.kind + ' ' + v.name);
          }
        }
        for (const p of corners(footprint(forward.at(-1)!, profile))) assert.ok(inside(bay.area, p));
        const original = sampleCourse(course, target.station);
        assert.equal(back[0].x, original.x);
        assert.equal(back[0].z, original.z);
      }
    }
    assert.equal(seen.size, 4);
  }
  assert.equal(JSON.stringify(map), before);
});

test('a real trip parks once, stays visible for 15 seconds and backs out to exactly the original lane', () => {
  const run = new Session(generateArena({ ...base, map: twoLotMap() }));
  const f = run.actors;
  assert.ok(f instanceof Fleet);
  const d = f.drivers[0];
  run.step({ command: { tick: 1, entity: 1, seq: 1, point: { x: 28, z: 20 } } });
  const entry = f.goal(1);
  assert.equal(f.stats().parking!.occupied, 0);
  let dwell = 0, reversed = 0, forward = 0;
  for (let k = 0; !f.stats().parking!.departures && k < HZ * 150; k++) {
    const before = d.pose, phase = d.plan.manoeuvre;
    if (phase && !dwell) assert.throws(() => f.redirect(1, { x: -28, z: -20 }), /returned/);
    run.step();
    const dx: number = f.x[0] - before.x, dz: number = f.z[0] - before.z;
    const distance: number = dx * Math.cos(before.heading) + dz * Math.sin(before.heading);
    assert.ok(Math.hypot(dx, dz) < .2);
    assert.ok(Math.cos(d.pose.heading - before.heading) > .999);
    if (phase === 'entering') {
      assert.ok(distance >= -1e-8);
      forward += distance;
    } else if (phase === 'parked') {
      assert.equal(distance, 0);
      assert.equal(f.stats().parking!.occupied, 1);
      dwell++;
    } else if (phase === 'reversing') {
      assert.ok(distance <= 1e-8);
      reversed -= distance;
    }
  }
  assert.equal(dwell, 15 * HZ);
  assert.ok(reversed > 10 && Math.abs(reversed - forward) < .01);
  assert.ok(Math.hypot(entry.x - f.x[0], entry.z - f.z[0]) < 1e-8);
  assert.deepEqual(f.stats().parking, { spaces: 4, occupied: 0, parking: 0, reversing: 0, arrivals: 1,
    departures: 1, alternatives: 0 });
  assert.equal(f.completed, 1);
  assert.equal(f.status(1).destination?.manual, false);
  const recording = JSON.parse(JSON.stringify(run.capture()));
  assert.equal(verifyIncident(recording).digest, run.checkpoint().digest);
});

test('two drivers can choose the same single driveway and the first to arrive gets it', () => {
  const map = twoLotMap();
  for (const lot of map.lots) lot.parking = 'single';
  const f = new Fleet(generateArena({ ...base, count: 2, seed: 4, map }).fleet!);
  for (const id of [1, 2]) f.redirect(id, { x: 28, z: 20 });
  assert.ok(f.status(1).remaining > f.status(2).remaining);
  assert.equal(f.stats().parking!.occupied, 0);
  while (!f.stats().parking!.alternatives && f.tick < HZ * 90) f.step();
  assert.equal(f.status(2).parking?.phase, 'parked');
  assert.equal(f.status(2).parking?.lot, 2);
  assert.equal(f.status(1).parking?.phase, 'searching');
  assert.equal(f.status(1).parking?.lot, 1);
  assert.equal(f.status(1).parking?.space, undefined);
  assert.equal(f.completed, 1);
  assert.equal(f.stats().parking!.occupied, 1);
  assert.equal(f.stats().safetyStops, 0);
});

test('an arrival leaves the exit clear for a reversing driver on the shared aisle', () => {
  const f = new Fleet(generateArena({ ...base, count: 48, drive: { ...drive, profile: -1 }, map: parkingLabMap() }).fleet!);
  for (let i = 0; i < HZ * 100; i++) f.step();
  assert.ok(f.stats().parking!.alternatives > 0);
  assert.ok(f.stats().parking!.departures > 0);
  assert.equal(f.stats().safetyStops, 0);
  for (const [i, blocker] of f.blockedBy.entries()) {
    if (!blocker) continue;
    assert.notEqual(f.blockedBy[blocker - 1], i + 1, 'mutual hold at an entrance');
  }
});
