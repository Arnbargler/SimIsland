import assert from 'node:assert/strict';
import test from 'node:test';
import { generateArena, type Scenario } from '../src/arena.js';
import { Fleet } from '../src/fleet.js';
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
