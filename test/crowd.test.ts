import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { clearSegment, generateArena, plan, speed, validGoal, type Layout } from '../src/arena.js';
import { Crowd, sweptContact } from '../src/crowd.js';
import { HZ } from '../src/protocol.js';

const fixture = (layout: Layout, count = 1000, seed = 42) =>
  generateArena({ version: 2, layout, count, seed });

test('seeded generation places 1,000 separated shapes and rejects invalid input', () => {
  assert.deepEqual(fixture('passage'), fixture('passage'));
  assert.notDeepEqual(fixture('open', 5).starts, fixture('open', 5, 41).starts);
  for (const n of [-1, 0, 1.5, 1001]) assert.throws(() => fixture('open', n));
  for (const seed of [-1, Infinity, 3.1, 4294967296]) assert.throws(() => fixture('open', 1, seed));
});

test('sweeps catch a thin divider, disc crossings and grazing contacts between ticks', () => {
  const arena = fixture('passage');
  assert.ok(!validGoal(arena, { x: 0, z: 25 }));
  assert.ok(!validGoal(arena, { x: -79.5, z: 10 }));
  assert.ok(!clearSegment(arena, -8, 25, 8, 25));
  assert.ok(clearSegment(arena, -8, 0, 8, 0));
  assert.ok(!clearSegment(arena, -8, 0, 8, 16));
  assert.ok(sweptContact(-4, 0, 8, 0, 1.3));
  assert.ok(sweptContact(-4, 1.299, 8, 0, 1.3));
  assert.ok(!sweptContact(-4, 1.3, 8, 0, 1.3));
  assert.ok(!sweptContact(-4, 0, -8, 0, 1.3));
  const from = { x: -12, z: -16 }, to = { x: 18, z: 23 };
  const path = plan(arena, from, to)!;
  assert.deepEqual(path.at(-1), to);
  let previous = from;
  for (const point of path) {
    assert.ok(clearSegment(arena, previous.x, previous.z, point.x, point.z));
    previous = point;
  }
});

test('opposing shapes pass without crossing through one another', () => {
  const arena = fixture('open', 2);
  arena.starts = [{ x: -5, z: 0 }, { x: 5, z: 0 }];
  arena.goals = arena.starts.slice().reverse();
  const crowd = new Crowd(arena);
  for (let i = 0; i < 200; i++) {
    crowd.step();
    assert.ok(Math.hypot(crowd.x[0] - crowd.x[1], crowd.z[0] - crowd.z[1]) >= 1.3);
    if (crowd.completed === 2) break;
  }
  assert.deepEqual([...crowd.trips], [1, 1]);
});

test('pressure beside a wall slows a clear approach without reversing it', () => {
  const arena = fixture('passage', 2);
  const start = { x: .67, z: -17 }, ahead = { x: .7, z: -15.6 };
  arena.starts = [start, ahead];
  const crowd = new Crowd(arena, [[{ x: .67, z: -4.5 }], [{ x: 4, z: 1 }]]);
  const step = speed(42, 1) / HZ;
  // Shape 1 has priority. A full direct step would clear the other disc.
  assert.ok(Math.hypot(ahead.x - start.x, ahead.z - start.z - step) > 2 * arena.radius);
  crowd.step();
  checkPositions(crowd);
  assert.ok(crowd.z[0] > start.z && crowd.z[0] < start.z + step);
});

test('a safe sidestep can hide the goal, then rejoin it around an offset wall', () => {
  const arena = fixture('open', 2);
  arena.walls = [{ minX: 8, maxX: 10, minZ: -20, maxZ: -4 }];
  const corner = { x: 10 + arena.radius, z: -4 + arena.radius };
  const start = { x: corner.x, z: corner.z + .45 };
  const target = { x: corner.x, z: -15 };
  arena.starts = [start, { x: start.x + 1.33, z: start.z }];
  const crowd = new Crowd(arena, [[target], [{ x: 35, z: start.z }]]);
  crowd.step();
  assert.ok(clearSegment(arena, start.x, start.z, crowd.x[0], crowd.z[0]));
  assert.ok(!clearSegment(arena, crowd.x[0], crowd.z[0], target.x, target.z));
  assert.deepEqual(crowd.route(1), [corner, target]);
  while (crowd.tick < 3 * HZ && !crowd.trips[0]) {
    checkPositions(crowd);
    const next = crowd.route(1)[0];
    assert.ok(clearSegment(arena, crowd.x[0], crowd.z[0], next.x, next.z));
    assert.equal(crowd.goal(1), target);
    crowd.step();
  }
  assert.equal(crowd.trips[0], 1);
  assert.deepEqual({ x: crowd.x[0], z: crowd.z[0] }, target);
});

test('crossing traffic prompts a rightward yield even from a standing start', () => {
  // At the same spacing, change only the neighbours' intended directions.
  function firstStep(crossing: boolean) {
    const arena = fixture('open', 5);
    arena.starts = [{ x: 0, z: 0 }, ...[-1.6, 1.6].flatMap(x => [{ x, z: -1.6 }, { x, z: 1.6 }])];
    arena.goals = arena.starts.map(({ x, z }, i) =>
      i && crossing ? { x: x - 10, z } : { x, z: z - 10 });
    const crowd = new Crowd(arena);
    crowd.step();
    checkPositions(crowd);
    assert.ok(crowd.z[0] < 0);
    return crowd.x[0];
  }
  assert.equal(firstStep(false), 0);
  assert.ok(firstStep(true) > 0);
});

test('neighbours with conflicting close goals can yield and both arrive', () => {
  for (const seed of [0, 3, 10, 42]) {
    for (const offset of [0, .35]) {
      const arena = fixture('open', 2, seed);
      arena.starts = [{ x: -.65, z: 0 }, { x: .65, z: 0 }];
      arena.goals = [{ x: -offset, z: 0 }, { x: offset, z: 0 }];
      const crowd = new Crowd(arena);
      for (let tick = 0; tick < 5 * HZ && !crowd.trips.every(Boolean); tick++) {
        crowd.step();
        checkPositions(crowd);
      }
      assert.ok(crowd.trips.every(Boolean), `seed ${seed}, offset ${offset}`);
    }
  }
});

test('a redirect clears the old heading immediately', () => {
  const arena = fixture('open', 2);
  arena.starts = [{ x: 0, z: 0 }, { x: 0, z: 2.5 }];
  arena.goals = [{ x: 5, z: 0 }, { x: 5, z: 2.5 }];
  const crowd = new Crowd(arena);
  for (let tick = 0; tick < 10; tick++) crowd.step();
  const before = crowd.x[0], point = { x: -5, z: 0 };
  assert.ok(before > 0);
  crowd.step({ entity: 1, point, route: [point] });
  assert.ok(crowd.x[0] < before);
});

test('a queue with no room to pass can remain stopped indefinitely', () => {
  const arena = fixture('open', 2);
  arena.bounds = { minX: -1.3, maxX: 1.3, minZ: -.65, maxZ: .65 };
  arena.starts = [{ x: -.65, z: 0 }, { x: .65, z: 0 }];
  arena.goals = arena.starts.slice().reverse();
  const crowd = new Crowd(arena);
  for (let tick = 0; tick < 180 * HZ; tick++) crowd.step();
  assert.deepEqual([...crowd.x], [-.65, .65]);
  assert.deepEqual([...crowd.z], [0, 0]);
  assert.deepEqual([...crowd.waitTicks], [crowd.tick, crowd.tick]);
  assert.equal(crowd.completed, 0);
});

function digest(crowd: Crowd) {
  const hash = createHash('sha256');
  crowd.hashInto(hash);
  return hash.digest('hex');
}

test('a new destination for ID 1,000 is deterministic and visible in the digest immediately', () => {
  const arena = fixture('open');
  const a = new Crowd(arena), b = new Crowd(arena), control = new Crowd(arena);
  const point = { x: -32, z: 27 };
  const move = { entity: 1000, point, route: plan(arena, arena.starts[999], point)! };
  a.step(move);
  b.step(move);
  control.step();
  assert.deepEqual(a.goal(1000), point);
  assert.notEqual(digest(a), digest(control));
  for (let i = 0; i < 120; i++) {
    a.step();
    b.step();
  }
  assert.equal(digest(a), digest(b));
});

// All-pairs checks deliberately independent of the engine's spatial index.
function checkPositions(crowd: Crowd) {
  const { x, z, arena } = crowd;
  for (let i = 0; i < x.length; i++) {
    assert.ok(validGoal(arena, { x: x[i], z: z[i] }));
    for (let j = 0; j < i; j++) {
      const dx = x[i] - x[j], dz = z[i] - z[j];
      if (dx * dx + dz * dz < 4 * arena.radius ** 2 - 1e-10) {
        assert.fail(`overlap ${i + 1}/${j + 1} at tick ${crowd.tick}`);
      }
    }
  }
}

for (const layout of ['open', 'passage'] as const) {
  test(`1,000 shapes complete trips in ${layout} while preserving clearance`, () => {
    const crowd = new Crowd(fixture(layout));
    checkPositions(crowd);
    let maxWait = 0;
    for (let tick = 1; tick <= 1200; tick++) {
      crowd.step();
      if (tick % 60 === 0) {
        checkPositions(crowd);
        maxWait = Math.max(maxWait, ...crowd.waitTicks);
      }
    }
    assert.equal(crowd.completed, crowd.trips.reduce((a, b) => a + b, 0));
    assert.ok(crowd.completed > (layout === 'open' ? 1000 : 30));
    if (layout === 'passage') assert.ok(maxWait > 60);
  });
}
