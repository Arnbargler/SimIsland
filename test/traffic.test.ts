import { vehicles } from '../src/turns.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateArena, type Scenario } from '../src/arena.js';
import { footprint } from '../src/drive.js';
import { coursePoints, sampleCourse } from '../src/driveCourse.js';
import { crossingWidth, engineeringMap, laneWidth, type IslandMap } from '../src/map.js';
import { inspect, Monitor } from '../src/monitor.js';
import { encodePose, decodePose, VISITING } from '../src/poses.js';
import { HZ } from '../src/protocol.js';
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
  plan.start = coursePoints(plan.course.samples).find(p => p.z < -70 && direction * (p.x - start) >= 0)!.distance;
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
    plan.start = coursePoints(plan.course.samples).find(p => p.z < -70 && p.x * plan.direction >= -14)!.distance;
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

// One minibus with room to brake. Each pedestrian walks a separate line
// across the stripes, following the given Z coordinates in order.
function busyCrossing(paths: [x: number, start: number, ...targets: number[]][]) {
  const world = generateArena({ ...scenario, count: paths.length, map: straight([0]),
    drive: { profile: 3, direction: 1, speed: 40 } });
  const plan = world.fleet![0];
  plan.start = coursePoints(plan.course.samples).find(p => p.z < -70 && p.x >= -14)!.distance;
  world.starts = paths.map(([x, z]) => ({ x, z }));
  const routes = paths.map(([x, , ...targets]) => targets.map(z => ({ x, z, passRadius: .03 })));
  const a = new Traffic(world, routes);
  a.fleet.drivers[0].speed = 4;
  return a;
}

test('a stopped driver lets three people through then inches forward while a fourth is still crossing', () => {
  // The first walker exits during braking and must not count toward the three.
  const a = busyCrossing([[-4.5, -83.7, -110], [-2.3, -81.3, -110], [4.5, -74.3, -110],
    [2.3, -77, -110], [0, -79.6, -110]]);
  const d = a.fleet.drivers[0];
  const cleared = () => a.crowd.z.filter(z => z < -80 - laneWidth - a.crowd.arena.radius).length;
  while (d.speed > 0 && a.tick < 2 * HZ) a.step();
  assert.equal(d.speed, 0);
  assert.equal(cleared(), 1);
  const stop = d.pose.x;
  while (cleared() < 4 && a.tick < 10 * HZ) {
    a.step();
    assert.equal(d.pose.x, stop, 'moved before three more people cleared the crossing');
  }
  assert.equal(cleared(), 4);
  while (cleared() === 4 && a.tick < 12 * HZ) {
    a.step();
    assert.ok(d.speed <= 1, 'accelerated through an occupied crossing');
  }
  assert.ok(footprint(d.pose, d.plan.profile).maxX > -crossingWidth / 2, 'never entered the available gap');
  assert.deepEqual(inspect(a, 1).selected.vehicle?.crossing, { passed: 3, target: 3, creeping: true });
  assert.equal(cleared(), 5);
  for (let i = 0; i < 10 * HZ; i++) a.step();
  assert.ok(a.fleet.x[0] > crossingWidth / 2 && d.speed > 1);
  assert.equal(inspect(a, 1).selected.vehicle?.crossing, undefined);
  assert.equal(a.stats().impacts + a.stats().overlaps + a.fleet.stats().safetyStops, 0);
});

test('an inching minibus brakes again for a pedestrian lingering in its lane', () => {
  const a = busyCrossing([[-2, -81.3, -110], [1, -80.5, -110], [4, -79.6, -110],
    [-5, -78, ...Array(4).fill([-77.5, -78.5]).flat(), -110]]);
  let held = 0;
  for (let t = 0; t < 18 * HZ; t++) {
    a.step();
    assert.ok(a.crowd.z[3] <= -77.4, 'the minibus turned a pedestrian back from the middle of the lane');
    if (a.stats().creeps && a.fleet.blockedBy[0] === 5) held++;
  }
  assert.ok(held > 0);
  assert.equal(a.stats().creeps, 1);
  assert.equal(a.events.filter(e => e.type === 'creep').length, 1);
  assert.ok(a.fleet.x[0] > crossingWidth / 2);
  assert.equal(a.stats().impacts + a.stats().overlaps + a.fleet.stats().safetyStops, 0);
});

test('one walker crossing repeatedly cannot trigger creeping while another stays on the stripes', () => {
  const pacing = Array(12).fill([-83, -81]).flat();
  const a = busyCrossing([[-3, -81, ...pacing, -130], [0, -79, -86, -74, -86, -74, -120]]);
  let exits = 0;
  for (let t = 0; t < 24 * HZ; t++) {
    const inside = Math.abs(a.crowd.z[1] + 80) < laneWidth;
    a.step();
    if (inside && Math.abs(a.crowd.z[1] + 80) >= laneWidth) exits++;
    if (t > 2 * HZ) assert.equal(a.fleet.drivers[0].speed, 0);
  }
  assert.equal(exits, 3);
  assert.equal(a.vehicleStatus(1).crossing?.passed, 1);
  assert.equal(a.stats().creeps, 0);
});

test('a walker backs away from a moving minibus in normal steps and resumes the crossing behind it', () => {
  const a = encounter(-2, -75, -95, 3, []);
  const d = a.fleet.drivers[0];
  d.speed = 2;
  const start = footprint(d.pose, d.plan.profile).maxZ + a.crowd.arena.radius + .25;
  a.crowd.z[0] = start;
  let retreat = 0;
  for (let i = 0; i < 9 * HZ; i++) {
    const x = a.crowd.x[0], z = a.crowd.z[0];
    a.step();
    assert.ok(Math.hypot(a.crowd.x[0] - x, a.crowd.z[0] - z) <= 1.8 / HZ + 1e-8);
    if (d.speed && a.fleet.x[0] < 1) retreat = Math.max(retreat, a.crowd.z[0] - start);
  }
  assert.ok(retreat > .05, 'walker stayed still or kept approaching the vehicle');
  assert.ok(a.crowd.z[0] < -84);
  assert.equal(a.stats().impacts + a.stats().overlaps + a.fleet.stats().safetyStops, 0);
});

test('a walker travelling alongside a passing minibus can keep walking straight', () => {
  const a = encounter(-2, -75, -95, 3, []);
  const d = a.fleet.drivers[0];
  d.speed = 2;
  const z = footprint(d.pose, d.plan.profile).maxZ + a.crowd.arena.radius + .8;
  a.crowd.z[0] = z;
  a.crowd.route(1)[0] = { x: 20, z };
  for (let i = 0; i < HZ; i++) {
    a.step();
    assert.equal(a.crowd.z[0], z);
    assert.equal(a.blockedBy[1], 0);
  }
  assert.ok(a.crowd.x[0] > 1);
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
  // A late walker now steps back onto the pavement. Measure the crossing
  // from the rear clearing the stripes, including the extra distance.
  const d = a.fleet.drivers[0];
  let farthest = a.crowd.z[0];
  while (footprint(d.pose, d.plan.profile).minX < crossingWidth / 2) {
    assert.ok(a.tick < 2 * HZ);
    assert.ok(a.crowd.z[0] >= -76, 'entered in front of the passing minibus');
    farthest = Math.max(farthest, a.crowd.z[0]);
    a.step();
  }
  assert.ok(farthest > -76 + a.crowd.arena.radius, 'never stepped fully back onto the kerb');
  for (let i = 0; i < 7 * HZ; i++) a.step();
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
  const across = (side: number) => ({ x: p.x + (vehicles[4].wheelbase+vehicles[4].front+1.6) * x - side * z, z: p.z + (vehicles[4].wheelbase+vehicles[4].front+1.6) * z + side * x });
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

test('Stage 2.3 and 2.3.1 mixed replays retain their original driving rules', () => {
  const request = { ...scenario, count: 120, vehicleCount: 6, map: engineeringMap() };
  const current = generateArena(request).revision;
  // Recorded on a1bf4d82d925 (individual paths) and 63bedee1443c (full crossing waits).
  for (const [mode, digest] of [
    ['mixed', '52719970a00edbbfffb525bda72e2abf430e3a5f45e6d622a8b2c2001fe3e3a4'],
    ['mixed2', '21c741e54ab7d52f91920a9ff2f98ae6fcad4e295fec23eb4e746a5b9fe490f6'],
  ] as const) {
    const original = new Session(generateArena(request, mode));
    assert.notEqual(original.world.revision, current);
    while (original.tick < 1500) original.step();
    assert.equal(original.checkpoint().digest, digest);
    assert.equal(verifyIncident(original.capture()).digest, digest);
  }
});

test('mixed replay verifies both populations and rejects inconsistent settings or edits', () => {
  for (const bad of [{ vehicleCount: 0 }, { vehicleCount: 501 }, { vehicleCount: 1.5 }, { layout: 'open' },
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

test('network walkers can sidestep either corner of a stopped fire engine even when aiming inwards', () => {
  const world = generateArena({ ...scenario, map: straight([]),
    drive: { profile: 4, direction: 1, speed: 40, network: true } });
  const plan = world.fleet![0];
  const p = sampleCourse(plan.course, plan.start);
  for (const side of [-1, 1]) {
    const at = (along: number, right: number) => ({
      x: p.x + along * Math.cos(p.heading) - right * Math.sin(p.heading),
      z: p.z + along * Math.sin(p.heading) + right * Math.cos(p.heading),
    });
    // Engine #35 and walker #694 in the seed-42 stress run. The first
    // safe step around the bumper increases distance to the goal.
    const start = at(vehicles[4].wheelbase+vehicles[4].front+.49, side * 1.23), goal = at(-40, side * -2);
    world.starts = [start];
    const a = new Traffic(world, [[goal]]);
    const distance = () => Math.hypot(a.crowd.x[0] - goal.x, a.crowd.z[0] - goal.z);
    const initial = distance();
    a.step();
    assert.equal(a.fleet.drivers[0].speed, 0);
    assert.ok(distance() > initial);
    for (let i = 0; i < 6 * HZ; i++) a.step();
    assert.ok(distance() < initial - 3);
    assert.ok(a.fleet.drivers[0].odometer > 3);
    assert.equal(a.fleet.stats().safetyStops + a.stats().impacts + a.stats().overlaps, 0);
  }
});
