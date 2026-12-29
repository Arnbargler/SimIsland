import assert from 'node:assert/strict';
import test from 'node:test';
import { generateArena, type Scenario } from '../src/arena.js';
import { Fleet, type FleetTraffic } from '../src/fleet.js';
import { sampleCourse } from '../src/driveCourse.js';
import { HZ } from '../src/protocol.js';
import { type IslandMap } from '../src/map.js';
import { decodePose, encodePose } from '../src/poses.js';
import { Session, verifyIncident } from '../src/session.js';

const scenario: Scenario = { version: 2, layout: 'island', travel: 'vehicles', count: 1, seed: 42 };
const drive = { profile: 3, direction: 1, speed: 40 } as const;

test('driving settings and manual commands cannot silently change a recorded run', () => {
  assert.throws(() => generateArena({ ...scenario, count: 13 }));
  assert.throws(() => generateArena({ ...scenario, layout: 'passage' }));
  assert.throws(() => generateArena({ ...scenario, drive, travel: 'lots' }));
  for (const bad of [{ speed: 61 }, { speed: 9 }, { speed: 12.5 }, { profile: 5 }, { profile: -2 }]) {
    assert.throws(() => generateArena({ ...scenario, drive: { ...drive, ...bad } }));
  }
  const run = new Session(generateArena({ ...scenario, drive }));
  for (let i = 0; i < 541; i++) run.step();
  const recording = run.capture();
  assert.equal(verifyIncident(recording).tick, run.tick);
  assert.throws(() => verifyIncident({ ...recording, scenario: { ...recording.scenario,
    drive: { ...drive, speed: 30 } } }), /revision/);
  assert.throws(() => verifyIncident({ ...recording, commands: [
    { seq: 1, tick: 1, entity: 1, point: { x: 0, z: 0 } }] }), /manual/);
  recording.checks[2].digest = 'bad';
  assert.throws(() => verifyIncident(recording), /tick 120/);
});

test('odd fleet wire frames preserve steering orientation, brake lights and blockers', () => {
  const headings = Float64Array.of(-Math.PI, 0, 1.25);
  const braking = Uint8Array.of(1, 0, 1);
  const data = encodePose(21, 17, Float64Array.of(1, 2, 3), Float64Array.of(-1, -2, -3),
    Int32Array.of(0, 1, 2), undefined, { headings, braking });
  const pose = decodePose(data, true);
  assert.deepEqual(pose.positions, Float32Array.of(1, -1, 2, -2, 3, -3));
  assert.deepEqual(pose.headings, Float32Array.from(headings));
  assert.deepEqual(pose.braking, braking);
  assert.deepEqual(pose.blocked, Int16Array.of(0, 1, 2));
  assert.throws(() => decodePose(data.slice(0, -1), true));
});

test('an overloaded short loop retains its queue and reports the actual blockers', () => {
  const map: IslandMap = { version: 1, roads: [
    { id: 1, axis: 'x', x: 0, z: -39.5, length: 72, crossing: 0 },
    { id: 2, axis: 'x', x: 0, z: 39.5, length: 72, crossing: 0 },
    { id: 3, axis: 'z', x: -36, z: 0, length: 79, crossing: 0 },
    { id: 4, axis: 'z', x: 36, z: 0, length: 79, crossing: 0 },
  ], lots: [] };
  const run = new Session(generateArena({ ...scenario, count: 12, map, drive: { profile: 4, direction: 0, speed: 60 } }));
  const f = run.actors;
  assert.ok(f instanceof Fleet);
  for (let i = 0; i < 3000; i++) run.step();
  assert.equal(f.moving, 0);
  assert.ok(f.blockedBy.every((other, i) => other > 0 && other !== i + 1));
  const x = f.x.slice(), z = f.z.slice(), waits = f.waitTicks.slice();
  for (let i = 0; i < 300; i++) run.step();
  assert.deepEqual(f.x, x);
  assert.deepEqual(f.z, z);
  assert.deepEqual(f.waitTicks, waits.map(ticks => ticks + 300));
  assert.equal(f.stats().safetyStops, 0);
  assert.equal(verifyIncident(run.capture()).digest, run.checkpoint().digest);
});

test('Stage 2.2 minibus recording retains the original full stop and playback digest', () => {
  const run = new Session(generateArena({ ...scenario, drive }, false, true));
  while (run.tick < 1332) run.step();
  assert.ok(run.actors instanceof Fleet);
  assert.equal(run.actors.status(1).dwellTicks, 2 * HZ);
  // Recorded at the first destination on e568f36c160d, seed 42.
  const digest = 'ed7a69fd68f766efd6c83fb55c08ea8c3dfc23e219790c2f06648f5805cd8008';
  assert.equal(run.checkpoint().digest, digest);
  assert.equal(verifyIncident(run.capture()).digest, digest);
});

function straight(crossings: number[], direction: 1 | -1) {
  const map: IslandMap = { version: 1, roads: [
    { id: 1, axis: 'x', x: 0, z: -80, length: 320, crossing: 0, crossings },
    { id: 2, axis: 'x', x: 0, z: 80, length: 320, crossing: 0, crossings: [] },
    { id: 3, axis: 'z', x: -160, z: 0, length: 160, crossing: 0, crossings: [] },
    { id: 4, axis: 'z', x: 160, z: 0, length: 160, crossing: 0, crossings: [] },
  ], lots: [] };
  const plan = generateArena({ ...scenario, map, drive: { ...drive, direction } }).fleet![0];
  const { course } = plan;
  const destination = course.stops.findIndex(station => {
    const p = sampleCourse(course, station);
    return Math.abs(p.x) < 1 && p.z < -70;
  });
  assert.ok(destination >= 0);
  return new Fleet([{ ...plan, start: course.stops[destination] - 90, destination }]);
}

test('a mid-block crosswalk with no pedestrians leaves both directions at full road speed', () => {
  for (const direction of [1, -1] as const) {
    const marked = straight([0], direction), bare = straight([], direction);
    for (let tick = 0; tick < HZ * 14; tick++) {
      marked.step();
      bare.step();
      assert.equal(marked.x[0], bare.x[0]);
      assert.equal(marked.z[0], bare.z[0]);
      assert.equal(marked.drivers[0].speed, bare.drivers[0].speed);
      if (Math.abs(marked.x[0]) < 15) {
        assert.equal(marked.status(1).speed, 40);
        assert.equal(marked.braking[0], 0);
      }
    }
    assert.equal(marked.completed, 1);
    assert.ok(marked.x[0] * direction > 25);
    assert.equal(marked.status(1).lastStop, undefined);
  }
});

test('a late incursion triggers bounded braking before the swept-body veto, with no timed dwell', () => {
  const fleet = straight([0], 1);
  for (let tick = 0; tick < HZ * 7; tick++) fleet.step();
  let yields = 0, contact = false;
  const traffic: FleetTraffic = {
    obstacle: () => ({ gap: 0, entity: 21 }),
    yielding: (i, id) => { assert.equal(i, 0); assert.equal(id, 21); yields++; },
    sweep: () => contact ? 21 : 0,
  };
  const previous = fleet.drivers[0].speed;
  fleet.step(traffic);
  assert.ok(Math.abs(previous - fleet.drivers[0].speed - 8 / HZ) < 1e-8);
  assert.equal(fleet.braking[0], 1);
  const x = fleet.x[0], z = fleet.z[0];
  contact = true;
  fleet.step(traffic);
  contact = false;
  fleet.step(traffic);
  assert.equal(yields, 3);
  assert.equal(fleet.x[0], x);
  assert.equal(fleet.z[0], z);
  assert.equal(fleet.blockedBy[0], 21);
  assert.equal(fleet.waitTicks[0], 2);
  assert.equal(fleet.stats().safetyStops, 1);
  assert.equal(fleet.status(1).dwellTicks, 0);
  assert.equal(fleet.status(1).lastStop?.speed, 40);
  assert.equal(fleet.completed, 0);
  fleet.step();
  assert.ok(fleet.x[0] > x);
  assert.equal(fleet.blockedBy[0], 0);
});
