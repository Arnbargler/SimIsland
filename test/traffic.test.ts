import assert from 'node:assert/strict';
import test from 'node:test';
import { generateArena, type Scenario } from '../src/arena.js';
import { sampleCourse } from '../src/driveCourse.js';
import { engineeringMap, type IslandMap } from '../src/map.js';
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
  const world = generateArena({ ...scenario, map: straight(stripes), drive: { profile, direction: 1, speed: 40 } });
  const plan = world.fleet![0];
  plan.start = plan.course.samples.find(p => p.z < -70 && p.x >= start)!.distance;
  world.starts = [{ x: 0, z }];
  const run = new Traffic(world, [[{ x: 0, z: end }]]);
  run.fleet.drivers[0].speed = 10;
  return run;
}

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
