import assert from 'node:assert/strict';
import test from 'node:test';
import { Run } from '../src/kernel.js';
import { verify } from '../src/replay.js';
import { generate, planRoute, scenario, type Point } from '../src/world.js';

function fixture(stop: number) {
  const world = generate(scenario);
  const run = new Run(world);
  const moves = new Map<number, Point>([
    [1, world.goal], [60, world.start], [61, world.goal],
    [165, { x: -5, z: -8 }], [251, world.goal],
  ]);
  for (let tick = 1; tick <= stop; tick++) {
    const point = moves.get(tick);
    if (!point) run.step();
    else {
      const route = planRoute(world, run.position, point);
      assert.ok(route);
      run.step({ command: { seq: run.commands.length + 1, tick, point }, route });
    }
  }
  return run.export(scenario, { build: 'test', runtime: process.version });
}

test('replay covers tick zero, mid-trip changes, consecutive commands and final ticks', () => {
  for (const stop of [0, 1, 59, 60, 61, 165, 200, 251, 601]) {
    const recording = fixture(stop);
    const result = verify(JSON.parse(JSON.stringify(recording)));
    assert.equal(result.tick, stop);
    assert.equal(result.digest, recording.checks.at(-1)!.digest);
    assert.deepEqual(recording, fixture(stop));
  }
  assert.deepEqual(verify(fixture(601)).position, generate(scenario).goal);
});

test('a different destination is detected even when the final position is identical', () => {
  const recording = fixture(601);
  recording.commands[1].point = { x: -10, z: 1 };
  assert.throws(() => verify(recording), /diverged at checkpoint tick 60/);
});

test('reject malformed, truncated and out-of-order recordings', () => {
  const a = fixture(92);
  a.checks.pop();
  assert.throws(() => verify(a));
  const b = fixture(60);
  b.commands.reverse();
  assert.throws(() => verify(b));
  const c = fixture(90);
  c.scenario = { ...scenario, seed: 45 };
  assert.throws(() => verify(c), /revision/);
  const d = fixture(92);
  d.stopTick = 12.5;
  assert.throws(() => verify(d));
  const e = fixture(73);
  e.commands[0].point = { x: 0, z: 0 };
  assert.throws(() => verify(e), /Invalid destination/);
});
