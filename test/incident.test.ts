import assert from 'node:assert/strict';
import test from 'node:test';
import { generateArena, plan } from '../src/arena.js';
import { twoLotMap } from '../src/map.js';
import { inspect, Monitor } from '../src/monitor.js';
import { encodePose, decodePose, VISITING } from '../src/poses.js';
import { defaultScenario, legacyScenario, HISTORY, HZ, type Incident } from '../src/protocol.js';
import { Session, verifyIncident } from '../src/session.js';
import { verify } from '../src/replay.js';

test('binary snapshots preserve stable indexing, signed blockers and long tick values', () => {
  const x = Float64Array.of(0, -1.625, 4);
  const z = Float64Array.of(-3, 5, 0);
  const data = encodePose(4, 2 ** 32 + 1, x, z, Int32Array.of(-1, 0, 2));
  const pose = decodePose(data);
  assert.equal(pose.runId, 4);
  assert.equal(pose.tick, 2 ** 32 + 1);
  assert.deepEqual([...pose.positions], [0, -3, -1.625, 5, 4, 0]);
  assert.deepEqual([...pose.blocked], [-1, 0, 2]);
  assert.throws(() => decodePose(data.slice(1)));
});

test('visitors retain their positions and change only the transmitted status', () => {
  const x = Float64Array.of(1, 3, 5), z = Float64Array.of(2, 4, 6);
  const blockers = Int32Array.of(-1, 0, 2);
  const remaining = Uint32Array.of(0, 120, 0);
  const during = decodePose(encodePose(1, 20, x, z, blockers, remaining));
  assert.deepEqual([...during.positions], [1, 2, 3, 4, 5, 6]);
  assert.deepEqual([...during.blocked], [-1, VISITING, 2]);
  assert.deepEqual([...blockers], [-1, 0, 2]);
  remaining[1] = 0;
  const after = decodePose(encodePose(1, 140, x, z, blockers, remaining));
  assert.deepEqual(after.positions, during.positions);
  assert.deepEqual([...after.blocked], [-1, 0, 2]);
});

test('export during a real visit retains the selected dot, destination and remaining visit time', () => {
  const run = new Session(generateArena({ ...defaultScenario, count: 40, map: twoLotMap() }));
  const { crowd } = run;
  while (!crowd.completed && run.tick < HZ * 120) run.step();
  const visits = crowd.visits!;
  const i = visits.remaining.findIndex(ticks => ticks > 0);
  assert.ok(i >= 0, 'at least one pedestrian entered a lot');
  const meter = new Monitor(0, 0);
  const recording: Incident = { ...run.capture(), build: 'test', runtime: process.version, focus: i + 1,
    inspection: inspect(crowd, i + 1), performance: { server: meter.read(crowd, true, 1, 0, true) } };
  const { selected } = recording.inspection;
  const { latest, samples } = recording.performance.server;
  const pose = decodePose(encodePose(1, run.tick, crowd.x, crowd.z, crowd.blockedBy, visits.remaining));
  assert.equal(pose.blocked[i], VISITING);
  assert.equal(pose.positions[i * 2], Math.fround(selected.position.x));
  assert.equal(pose.positions[i * 2 + 1], Math.fround(selected.position.z));
  assert.equal(selected.blockedBy, null);
  assert.equal(selected.waitTicks, 0);
  assert.equal(selected.destinationLot, visits.destination[i]);
  assert.equal(selected.visitingTicks, visits.remaining[i]);
  assert.equal(latest.pedestrians!.visiting, pose.blocked.filter(b => b === VISITING).length);
  assert.deepEqual(samples.at(-1)?.pedestrians, latest.pedestrians);
  assert.equal(verify(JSON.parse(JSON.stringify(recording))).digest, run.checkpoint().digest);
});

test('diagnostics bound history, report active waits and retain a partial interval', () => {
  const { crowd } = new Session(generateArena({ ...legacyScenario, count: 12 }));
  const meter = new Monitor(2, 3);
  for (let i = 0; i <= HISTORY; i++) {
    meter.step(1, 0, true);
    meter.read(crowd, false, 2, 0, true);
  }
  crowd.blockedBy[0] = -1;
  crowd.waitTicks[0] = 120;
  crowd.blockedBy[1] = 1;
  crowd.waitTicks[1] = 450;
  meter.step(27, 12, false);
  const { latest, samples, partial } = meter.read(crowd, true, 2, 0);
  assert.equal(samples.length, HISTORY);
  assert.equal(partial.maxStepMs, 27);
  assert.equal(latest.maxLagMs, 12);
  assert.equal(latest.longestWaitId, 2);
  const report = inspect(crowd, 1);
  assert.equal(report.selected.blockedBy, 'wall');
  assert.deepEqual(report.longestWaits.map(s => s.entity), [2, 1]);
});

test('replay detects a changed direction even across consecutive updates and a regular checkpoint', () => {
  const world = generateArena({ ...legacyScenario, layout: 'passage', count: 70, seed: 78 });
  const run = new Session(world);
  const meter = new Monitor(0, 0);
  for (let tick = 1; tick <= 175; tick++) {
    if (tick === 59 || tick === 60 || tick === 61) {
      const entity = 17;
      const point = { x: 30, z: 60 - tick };
      const start = { x: run.crowd.x[entity - 1], z: run.crowd.z[entity - 1] };
      const route = plan(world, start, point)!;
      run.step({ command: { tick, seq: tick - 58, point, entity }, route });
    } else run.step();
  }
  const recording: Incident = { ...run.capture(), build: 'test', runtime: process.version,
    focus: 17, inspection: inspect(run.crowd, 17), performance: { server: meter.read(run.crowd, true, 1, 0) } };
  const copy = structuredClone(recording);
  copy.focus = 3;
  copy.performance.server.latest.hz = 1;
  assert.equal(verify(copy).digest, run.checkpoint().digest);
  copy.commands[1].point.z = 10;
  assert.throws(() => verify(copy), /diverged at checkpoint tick 60/);
  recording.checks.pop();
  assert.throws(() => verify(recording));
});

test('a Stage 2.1.7 recording replays under its own rules while the same live map uses new steering', () => {
  const scenario = { ...defaultScenario, map: twoLotMap(), count: 70 };
  const original = new Session(generateArena(scenario, 'lots'));
  const live = new Session(generateArena(scenario));
  assert.notEqual(original.world.revision, live.world.revision);
  assert.equal(original.crowd.progress, undefined);
  assert.ok(live.crowd.progress);
  while (original.tick < 300) original.step();
  // Recorded against 2de16272c2eb, including the initial routes and full input state.
  const digest = 'cf171a1239b2fde4a3a8e31da4c6560564b5dfdf2d6605a5878656c8ff3a12b8';
  assert.equal(original.checkpoint().digest, digest);
  const recording = original.capture();
  assert.equal(verifyIncident(recording).digest, digest);
  assert.throws(() => verifyIncident({ ...recording, revision: live.world.revision }), /diverged/);
});
