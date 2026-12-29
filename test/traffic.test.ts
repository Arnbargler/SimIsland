import assert from 'node:assert/strict';
import test from 'node:test';
import { generateArena, type Scenario } from '../src/arena.js';
import { footprint } from '../src/drive.js';
import { sampleCourse } from '../src/driveCourse.js';
import { crossingWidth, engineeringMap, laneWidth, type IslandMap } from '../src/map.js';
import { inspect, Monitor } from '../src/monitor.js';
import { encodePose, decodePose, VISITING } from '../src/poses.js';
import { Session, verifyIncident } from '../src/session.js';
import { Traffic } from '../src/traffic.js';

const scenario = { version: 2, layout: 'island', seed: 42, count: 1, vehicleCount: 1, travel: 'mixed' } as const;
function straight(stripes: number[]): IslandMap {
  return { version: 1, lots: [], roads: [
    { id: 1, axis: 'x', x: 0, z: -80, length: 320, crossing: 0, crossings: stripes },
    { id: 2, axis: 'x', x: 0, z: 80, length: 320, crossing: 0, crossings: [] },
    { id: 3, axis: 'z', x: -160, z: 0, length: 160, crossing: 0, crossings: [] },
    { id: 4, axis: 'z', x: 160, z: 0, length: 160, crossing: 0, crossings: [] },
  ] };
}

// Isolate a single pedestrian crossing the upper straight on an otherwise
// empty island. Only the initial poses and first walking route are prescribed.
function encounter(start: number, z: number, end: number, profile = 3, stripes = [0]) {
  const direction = start < 0 ? 1 : -1;
  const world = generateArena({ ...scenario, map: straight(stripes), drive: { profile, direction, speed: 40 } });
  const plan = world.fleet![0];
  plan.start = plan.course.samples.find(p => p.z < -70 && direction * (p.x - start) >= 0)!.distance;
  world.starts = [{ x: 0, z }];
  const run = new Traffic(world, [[{ x: 0, z: end }]]);
  run.fleet.drivers[0].speed = 10;
  return run;
}

test('both approaches stop before the stripes until a walker leaving the far lane clears the crossing', () => {
  for (const direction of [1, -1]) {
    const a = encounter(-14 * direction, -80 - direction, -80 - 15 * direction);
    const driver = a.fleet.drivers[0];
    driver.speed = 4; // 3.5 m to the stripes, 2.2 m to brake normally.
    let stopped = 0;
    while (Math.abs(a.crowd.z[0] + 80) < laneWidth) {
      assert.ok(a.tick < 240, 'walker failed to leave the crossing');
      a.step();
      const body = footprint(driver.pose, driver.plan.profile);
      const nose = direction > 0 ? body.maxX : -body.minX;
      assert.ok(nose < -crossingWidth / 2, 'front bumper entered the occupied crossing');
      if (driver.speed > 0 && !stopped) continue;
      assert.equal(driver.speed, 0);
      assert.equal(a.blockedBy[0], 2);
      stopped++;
    }
    assert.ok(stopped >= 30, 'driver must come to a sustained stop');
    for (let i = 0; i < 300; i++) a.step();
    assert.ok(direction * a.fleet.x[0] > crossingWidth / 2);
    assert.deepEqual(a.events.map(e => e.type), ['brake', 'resume']);
    assert.equal(a.fleet.stats().safetyStops, 0);
  }
});

test('a clear crossing beside a walker and an unmarked far-lane departure allow free passage', () => {
  for (const a of [encounter(-26, -75, -65), encounter(-26, -81, -95, 3, [])]) {
    for (let i = 0; i < 240; i++) {
      a.step();
      assert.equal(a.fleet.braking[0], 0);
      assert.equal(a.yieldingTo[0], 0);
    }
    assert.ok(a.fleet.x[0] > crossingWidth / 2);
  }
});

test('opposing drivers wait for the last pedestrian and identify the remaining blocker', () => {
  const world = generateArena({ ...scenario, map: straight([0]), vehicleCount: 2, count: 2,
    drive: { profile: 3, direction: 0, speed: 40 } });
  for (const plan of world.fleet!) {
    plan.start = plan.course.samples.find(p => p.z < -70 && p.x * plan.direction >= -14)!.distance;
  }
  world.starts = [{ x: -4, z: -82 }, { x: 4, z: -77 }];
  const a = new Traffic(world, [[{ x: -4, z: -95 }], [{ x: 4, z: -95 }]]);
  for (const d of a.fleet.drivers) d.speed = 4;
  let held = 0;
  for (let t = 0; t < 600; t++) {
    const last = a.crowd.z[0] < -84 - world.radius && a.crowd.z[1] > -84 - world.radius;
    a.step();
    if (last && t > 90) {
      assert.deepEqual([...a.fleet.blockedBy], [4, 4]);
      assert.equal(a.fleet.moving, 0);
      held++;
    }
  }
  assert.ok(held > 60);
  assert.ok(a.fleet.x[0] > 6 && a.fleet.x[1] < -6);
  assert.equal(a.stats().resumes, 2);
});

test('occupied mid-block crossing and unmarked crossing both trigger braking then release', () => {
  for (const stripes of [[0], []]) {
    const a = encounter(-16, -79.2, -65, 3, stripes);
    a.step();
    assert.equal(a.yieldingTo[0], 2);
    assert.equal(inspect(a, 1).selected.yieldingTo, 2);
    assert.ok(a.fleet.braking[0]);
    for (let i = 0; i < 430; i++) a.step();
    assert.ok(a.crowd.z[0] > -76);
    assert.ok(a.fleet.x[0] > 12);
    assert.equal(a.fleet.status(1).speed, 40);
    assert.equal(a.fleet.status(1).dwellTicks, 0);
    assert.deepEqual(a.events.map(e => e.type), ['brake', 'resume']);
    assert.equal(a.stats().impacts + a.stats().overlaps, 0);
  }
});

test('a late walker waits outside the passing minibus then crosses behind it', () => {
  const a = encounter(-14, -76, -95);
  for (let i = 0; i < 40; i++) a.step();
  assert.equal(a.blockedBy[1], 1);
  assert.equal(a.yieldingTo[1], 1);
  assert.equal(inspect(a, 2).selected.blockedBy, 1);
  assert.equal(a.stats().waitingWalkers, 1);
  for (let i = 0; i < 400; i++) a.step();
  assert.ok(a.crowd.z[0] < -84);
  assert.equal(a.blockedBy[1], 0);
  assert.equal(a.stats().waitingWalkers, 0);
  assert.ok(a.stats().closest! > .1);
  assert.equal(a.fleet.stats().safetyStops, 0);
});

test('a late arrival at the opposite kerb waits until the rear clears the stripes', () => {
  const a = encounter(-14, -84.4, -65);
  const driver = a.fleet.drivers[0];
  while (footprint(driver.pose, driver.plan.profile).minX < crossingWidth / 2) {
    assert.ok(a.tick < 160);
    assert.ok(a.crowd.z[0] + .3 <= -84);
    a.step();
    assert.equal(a.yieldingTo[0], 0);
  }
  for (let i = 0; i < 60; i++) a.step();
  assert.ok(a.crowd.z[0] > -84);
  assert.ok(a.events.some(e => e.type === 'wait' && e.vehicle === 1));
  assert.ok(a.events.some(e => e.type === 'cross' && e.vehicle === 1));
});

test('a fire engine sees a walker in its turning envelope, stops and drives on', () => {
  const world = generateArena({ ...scenario, map: straight([]), drive: { profile: 4, direction: 1, speed: 40 } });
  const plan = world.fleet![0];
  plan.start = plan.course.turns[0].start + 22;
  const p = sampleCourse(plan.course, plan.start);
  const x = Math.cos(p.heading), z = Math.sin(p.heading);
  const across = (side: number) => ({ x: p.x + 9 * x - side * z, z: p.z + 9 * z + side * x });
  world.starts = [across(.6)];
  const a = new Traffic(world, [[across(12)]]);
  a.fleet.drivers[0].speed = 3;
  let waited = false;
  for (let i = 0; i < 240; i++) {
    a.step();
    if (a.fleet.waitTicks[0]) {
      waited = true;
      assert.equal(a.blockedBy[0], 2);
      assert.equal(a.fleet.drivers[0].speed, 0);
    }
  }
  assert.ok(waited);
  assert.ok(a.events.some(e => e.type === 'brake' && e.steering > 30));
  assert.ok(a.events.some(e => e.type === 'resume'));
  assert.ok(a.fleet.drivers[0].speed > 0);
  assert.equal(a.stats().impacts + a.stats().overlaps, 0);
});

test('unavoidable swept contact records the impact without committing overlapping bodies', () => {
  const a = encounter(-3.8, -78, -65, 0);
  const start = a.fleet.x[0];
  a.step();
  assert.equal(a.stats().impacts, 1);
  assert.equal(a.stats().overlaps, 0);
  assert.equal(a.fleet.x[0], start);
  assert.equal(a.events[0].type, 'impact');
  assert.equal(a.events[0].tick, 1);
  assert.equal(a.events[0].speed, 36);
  assert.equal(a.blockedBy[0], 2);
  for (let i = 0; i < 250; i++) a.step();
  assert.equal(a.stats().impacts, 1);
  assert.ok(a.fleet.x[0] > start);
});

test('mixed poses preserve visiting walkers and brake lights in a single odd-sized frame', () => {
  const data = encodePose(10, 78, Float64Array.of(5, 6, 7), Float64Array.of(3, 2, 1),
    Int32Array.of(2, 0, 0), Uint32Array.of(0, 0, 123), { headings: Float64Array.of(-.5), braking: Uint8Array.of(1) });
  const pose = decodePose(data, 1);
  assert.equal(data.byteLength, 12 + 3 * 10 + 5);
  assert.deepEqual(pose.positions, Float32Array.of(5, 3, 6, 2, 7, 1));
  assert.deepEqual(pose.blocked, Int16Array.of(2, 0, VISITING));
  assert.deepEqual(pose.headings, Float32Array.of(-.5));
  assert.deepEqual(pose.braking, Uint8Array.of(1));
  assert.throws(() => decodePose(data, 5));
});

test('Stage 2.3 mixed replay retains its original driving rules', () => {
  const request = { ...scenario, count: 120, vehicleCount: 6, map: engineeringMap() };
  const original = new Session(generateArena(request, 'mixed'));
  assert.notEqual(original.world.revision, generateArena(request).revision);
  while (original.tick < 1500) original.step();
  // Recorded on a1bf4d82d925 with the original individual path checks.
  const digest = '52719970a00edbbfffb525bda72e2abf430e3a5f45e6d622a8b2c2001fe3e3a4';
  assert.equal(original.checkpoint().digest, digest);
  assert.equal(verifyIncident(original.capture()).digest, digest);
});

test('mixed replay verifies both populations and rejects inconsistent settings or edits', () => {
  for (const bad of [{ vehicleCount: 0 }, { vehicleCount: 13 }, { vehicleCount: 1.5 }, { layout: 'open' },
    { drive: { profile: 0, direction: 0, speed: 40, stops: true } }]) {
    assert.throws(() => generateArena({ ...scenario, ...bad } as Scenario));
  }
  const run = new Session(generateArena({ ...scenario, map: engineeringMap(), count: 32, vehicleCount: 2 }));
  const a = run.actors;
  assert.ok(a instanceof Traffic);
  for (let i = 0; i < 242; i++) run.step();
  const s = new Monitor(0, 0).read(a, false, 1, 0).latest;
  assert.ok(s.vehicles && s.pedestrians && s.traffic);
  assert.equal(s.vehicles.sweptChecks, 2 * run.tick);
  assert.equal(s.pedestrians.walking + s.pedestrians.visiting, 32);
  assert.equal(inspect(a, 1).selected.vehicle?.profile, 0);
  assert.equal(inspect(a, 34).selected.destinationLot, a.crowd.visits!.destination[31]);
  const recording = JSON.parse(JSON.stringify(run.capture()));
  assert.equal(verifyIncident(recording).digest, run.checkpoint().digest);
  recording.scenario.vehicleCount = 3;
  assert.throws(() => verifyIncident(recording), /revision/);
});
