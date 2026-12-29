import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advance, generate, isValidGoal, planRoute, scenario } from '../src/world.js';

const world = generate(scenario);
const { start, goal } = world;

test('generation is reproducible and rejects unsupported scenario data', () => {
  assert.deepEqual(generate(structuredClone(scenario)), world);
  const varied = generate({ ...scenario, seed: 43 });
  assert.notEqual(varied.revision, world.revision);
  assert.notDeepEqual(varied.obstacle, world.obstacle);
  assert.throws(() => generate({ ...scenario, name: 'unknown' }));
  for (const seed of [-1, 2 ** 32, 1.1, NaN]) {
    assert.throws(() => generate({ ...scenario, seed }));
  }
});

test('destinations require full clearance, including at the edge of the map', () => {
  assert.ok(isValidGoal(world, { x: 15.5, z: -9.5 }));
  assert.ok(isValidGoal(world, { x: 3.5, z: 0 }));
  for (const p of [
    { x: 0, z: 0 }, { x: 3.49, z: 0 }, { x: 0, z: -4.49 },
    { x: -15.51, z: 0 }, { x: 0, z: 9.51 }, { x: NaN, z: 0 }, { x: 0, z: Infinity },
  ]) {
    assert.equal(isValidGoal(world, p), false);
    assert.equal(planRoute(world, start, p), null);
    assert.equal(planRoute(world, p, goal), null);
  }
});

test('routing handles direct travel, one corner, symmetric ties and shorter detours', () => {
  const north = { x: 0, z: 5 };
  const left = { x: -3.5, z: 4.5 }, right = { x: 3.5, z: 4.5 };
  assert.deepEqual(planRoute(world, start, start), []);
  assert.deepEqual(planRoute(world, left, right), [right]);
  assert.deepEqual(planRoute(world, start, north), [left, north]);
  assert.deepEqual(planRoute(world, start, goal), [left, right, goal]);
  assert.deepEqual(planRoute(world, goal, start), [right, left, start]);
  const lower = { x: 11, z: -1 };
  assert.deepEqual(planRoute(world, start, lower), [
    { x: -3.5, z: -4.5 }, { x: 3.5, z: -4.5 }, lower,
  ]);
});

test('fixed steps preserve distance through turns and stop exactly at the destination', () => {
  const route = planRoute(world, start, goal)!;
  const original = structuredClone(route);
  const firstLeg = Math.hypot(7.5, 4.5);
  assert.deepEqual(advance(start, route, firstLeg + 1), {
    position: { x: -2.5, z: 4.5 }, route: route.slice(1),
  });
  let state = { position: start, route };
  const step = world.speed / 60;
  const ticks = Math.ceil((2 * firstLeg + 7) / step);
  for (let i = 0; i < ticks; i++) {
    assert.ok(state.route.length);
    state = advance(state.position, state.route, step);
    assert.ok(isValidGoal(world, state.position));
  }
  assert.deepEqual(state, { position: goal, route: [] });
  assert.deepEqual(route, original);
});
