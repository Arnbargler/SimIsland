import assert from 'node:assert/strict';
import test from 'node:test';
import { generateArena } from '../src/arena.js';
import { footprint } from '../src/drive.js';
import { coursePoints } from '../src/driveCourse.js';
import { laneWidth, sidewalkWidth, twoLotMap } from '../src/map.js';
import { clearTiles } from '../src/navigation.js';
import { HZ } from '../src/protocol.js';
import { vehicles } from '../src/turns.js';
import { Traffic } from '../src/traffic.js';

// One real parking trip, isolated from other traffic. Hold the pedestrian
// outside the driveway until the particular encounter under test begins.
function encounter(phase: 'entering' | 'reversing' | 'parked', profile = 0) {
  const world = generateArena({ version: 2, layout: 'island', seed: 42, count: 1,
    vehicleCount: 1, travel: 'mixed', map: twoLotMap(),
    drive: { profile, direction: 0, speed: 40, network: true, destinations: true, parking: true } });
  const run = new Traffic(world);
  run.crowd.visits!.remaining[0] = 200 * HZ;
  const d = run.fleet.drivers[0];
  run.fleet.redirect(1, { x: 28, z: 20 });
  while (d.plan.manoeuvre !== phase && run.tick < 150 * HZ) run.step();
  assert.equal(d.plan.manoeuvre, phase);
  return { run, d, walker: run.crowd };
}

for (const [profile, model] of vehicles.entries()) for (const phase of ['entering', 'reversing'] as const) {
  test(model.name + ' yields on the sidewalk while ' + phase, () => {
    const { run, d, walker } = encounter(phase, profile);
    const z = laneWidth + sidewalkWidth / 2;
    const axle = coursePoints(d.plan.course.samples).find(p => Math.abs(p.z - z) < .2)!;
    assert.ok(axle, 'the driveway manoeuvre must cross the adjacent sidewalk');
    walker.x[0] = axle.x;
    walker.z[0] = z;
    const start = run.tick;
    while (!run.fleet.blockedBy[0] && run.tick < start + 20 * HZ) run.step();
    assert.equal(run.fleet.blockedBy[0], 2);
    assert.equal(run.yieldingTo[0], 2);
    assert.equal(d.speed, 0);
    const stopped = d.odometer;
    for (let i = 0; i < HZ; i++) run.step();
    assert.equal(d.odometer, stopped, 'moved through an occupied driveway');
    assert.equal(run.stats().creeps, 0);
    // Walk along the sidewalk and let the vehicle complete the manoeuvre.
    walker.route(1).splice(0, Infinity, { x: 100, z });
    walker.visits!.remaining[0] = 0;
    while (d.plan.manoeuvre === phase && run.tick < start + 40 * HZ) {
      run.step();
      assert.ok(Math.abs(walker.z[0] - z) < sidewalkWidth / 2, 'the driver pushed the pedestrian off the sidewalk');
    }
    assert.ok(walker.x[0] > axle.x + 1);
    assert.notEqual(d.plan.manoeuvre, phase);
    assert.ok(d.odometer > stopped);
    assert.ok(run.stats().resumes > 0);
    assert.equal(run.stats().impacts + run.stats().overlaps + run.fleet.stats().safetyStops, 0);
  });
}

test('parking • walkers pass around the entire stationary vehicle', () => {
  const { run, d, walker } = encounter('parked');
  const box = footprint(d.pose, d.plan.profile), z = (box.minZ + box.maxZ) / 2;
  const start = d.odometer;
  walker.x[0] = box.minX - 3;
  walker.z[0] = z;
  walker.route(1).splice(0, Infinity, { x: box.maxX + 6, z });
  walker.visits!.remaining[0] = 0;
  for (let i = 0; i < 12 * HZ && walker.x[0] < box.maxX + 1; i++) {
    const x = walker.x[0], fromZ = walker.z[0];
    run.step();
    assert.ok(clearTiles([box], x, fromZ, walker.x[0], walker.z[0], walker.arena.radius));
    assert.equal(d.odometer, start);
  }
  assert.ok(walker.x[0] >= box.maxX + 1);
  assert.equal(run.stats().impacts + run.stats().overlaps, 0);
});
