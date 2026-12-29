import assert from 'node:assert/strict';
import test from 'node:test';
import { generateArena } from '../src/arena.js';
import { coursePoints } from '../src/driveCourse.js';
import { footprint } from '../src/drive.js';
import { engineeringMap } from '../src/map.js';
import { clearSegment, clearTiles, type Waypoint } from '../src/navigation.js';
import { HZ } from '../src/protocol.js';
import { Traffic } from '../src/traffic.js';
import type { Point } from '../src/world.js';

// Isolate the eastbound pickup at Crosswalk 4 on the seed-42 island.
// Only prescribe initial poses and routes. Both solvers run every tick.
function pickupArena(count: number, network = false) {
  return generateArena({ version: 2, layout: 'island', seed: 42, map: engineeringMap(),
    count, travel: 'mixed', vehicleCount: 1, drive: { profile: 2, speed: 40, direction: 1, network } });
}

function pickup(starts: Point[], routes: Waypoint[][], network = false) {
  const arena = pickupArena(starts.length, network);
  const plan = arena.fleet![0];
  const p = coursePoints(plan.course.samples).find(p => p.z === -98 && p.x >= 13)!;
  plan.start = p.distance + 13.79652 - p.x;
  arena.starts = starts;
  return new Traffic(arena, routes);
}

function checkStep(run: Traffic) {
  const { crowd, fleet } = run;
  const x = crowd.x.slice(), z = crowd.z.slice();
  run.step();
  const d = fleet.drivers[0];
  const box = footprint(d.pose, d.plan.profile);
  for (let i = 0; i < x.length; i++) {
    assert.ok(Math.hypot(crowd.x[i] - x[i], crowd.z[i] - z[i]) <= 1.8 / HZ + 1e-8);
    if (d.speed) continue;
    for (const p of crowd.route(i + 1)) if (p.detour) {
      assert.ok(clearTiles([box], p.x, p.z, p.x, p.z, crowd.arena.radius), 'detour target overlaps pickup');
    }
  }
  assert.equal(run.stats().impacts + run.stats().overlaps + fleet.stats().safetyStops, 0);
}

test('Crosswalk 4 clears three stale detours inside a stopped pickup on both route modes', () => {
  // Tick 99,000. Walkers #393, #888 and #912 each aim into the bumper.
  // Keep their next two detours and kerb guide, then continue south.
  const walkers = [
    [18.93653, -97.24114, 18.12952, -97.39903, 17.36400, -95.55133, 18.38797, -95.11203],
    [18.93656, -98.01781, 18.15305, -98.21566, 17.98475, -96.46547, 18.62274, -94.87726],
    [18.93674, -98.61866, 18.12005, -98.93622, 18.02156, -97.19037, 18.70548, -94.79452],
  ];
  for (const network of [false, true]) {
    const starts = walkers.map(([x, z]) => ({ x, z }));
    const goals = walkers.map(w => ({ x: w[6], z: -80 }));
    const run = pickup(starts, walkers.map(([, , ax, az, bx, bz, x, z], i) => [
      { x: ax, z: az, detour: true, passRadius: .27 }, { x: bx, z: bz, detour: true, passRadius: .27 },
      { x, z, passRadius: .9 }, goals[i],
    ]), network);
    checkStep(run);
    assert.equal(run.fleet.moving, 0);
    while (run.tick < 8 * HZ) checkStep(run);
    assert.ok(run.crowd.z.every(z => z > -96), 'pedestrians failed to cross');
    assert.ok(run.fleet.drivers[0].odometer > 4, 'pickup never resumed');
    assert.equal(run.crowd.completed, 0);
    goals.forEach((goal, i) => assert.deepEqual(run.crowd.goal(i + 1), goal));
  }
});

test('a new crowd bypass near the bumper must fit around the truck', () => {
  // A pair standing at the far edge of the lane leaves more room on the
  // right of the walker, except that the pickup occupies that gap.
  const pair = [{ x: 19.2, z: -96.7 }, { x: 20, z: -96.7 }];
  const run = pickup([{ x: 19.2, z: -98 }, ...pair], [[{ x: 19.2, z: -80 }], ...pair.map(p => [p])]);
  while (run.tick < 4 * HZ) checkStep(run);
  assert.ok(run.crowd.z[0] > -96);
});

test('a walker facing the flank can pass a pickup that stays stationary', () => {
  const run = pickup([{ x: 15.4, z: -96.43 }], [[{ x: 15.4, z: -110 }]]);
  run.fleet.drivers[0].dwell = 15 * HZ;
  while (run.tick < 10 * HZ) checkStep(run);
  assert.equal(run.fleet.drivers[0].odometer, 0);
  assert.ok(run.crowd.z[0] < -100, 'walker waited at the flank despite open space at either end');
});

test('a stationary pickup on a bend leaves its future turning path open to walkers', () => {
  const arena = pickupArena(1);
  const plan = arena.fleet![0];
  const p = coursePoints(plan.course.samples).find(p => p.heading >= .6)!;
  plan.start = p.distance;
  const c = Math.cos(p.heading), s = Math.sin(p.heading);
  // Cross the pickup from right to left, passing around the front corner.
  const at = (side: number) => ({ x: p.x + 3 * c - side * s, z: p.z + 3 * s + side * c });
  arena.starts = [at(2)];
  const goal = at(-4);
  const run = new Traffic(arena, [[goal]]);
  run.fleet.drivers[0].dwell = 15 * HZ;
  while (!run.crowd.completed && run.tick < 10 * HZ) checkStep(run);
  assert.equal(run.fleet.drivers[0].odometer, 0);
  assert.equal(run.crowd.completed, 1);
  assert.deepEqual({ x: run.crowd.x[0], z: run.crowd.z[0] }, goal);
});

test('two opposing pickups leave a route around both through the space between lanes', () => {
  const arena = generateArena({ version: 2, layout: 'island', seed: 42, map: engineeringMap(),
    count: 1, travel: 'mixed', vehicleCount: 2, drive: { profile: 2, speed: 40, direction: 0 } });
  for (const plan of arena.fleet!) {
    const p = coursePoints(plan.course.samples).find(p => p.z < -95 && p.x >= 13 && p.x <= 14)!;
    const x = plan.direction === 1 ? 13.8 : 17.1;
    plan.start = p.distance + plan.direction * (x - p.x);
  }
  arena.starts = [{ x: 15.4, z: -96.43 }];
  const goal = { x: 15.4, z: -110 };
  const run = new Traffic(arena, [[goal]]);
  for (const d of run.fleet.drivers) d.dwell = 30 * HZ;
  while (!run.crowd.completed && run.tick < 20 * HZ) checkStep(run);
  assert.ok(run.fleet.drivers.every(d => d.odometer === 0));
  assert.equal(run.crowd.completed, 1);
  assert.deepEqual({ x: run.crowd.x[0], z: run.crowd.z[0] }, goal);
});

test('a crowd detour can be discarded when another walker fills the gap', () => {
  const goal = { x: 23, z: -88 };
  const gap = { x: 21, z: -92, detour: true, passRadius: .27 };
  // The second walker fills the bypass after it was planned. Their pose
  // must be visible even though the first walker has the lower ID.
  const run = pickup([{ x: 23, z: -94 }, { x: gap.x, z: gap.z }], [
    [gap, goal], [{ x: 21, z: -86 }],
  ]);
  checkStep(run);
  assert.deepEqual(run.crowd.route(1), [goal]);
  assert.equal(run.crowd.completed, 0);
  assert.equal(run.crowd.x[0], 23);
  assert.ok(run.crowd.z[0] > -94);
});

test('a real destination covered by a truck never earns a shortcut or an arrival', () => {
  const goal = { x: 16, z: -98 };
  const run = pickup([{ x: 16, z: -96 }], [[goal]]);
  run.fleet.drivers[0].dwell = 10 * HZ;
  while (run.tick < 6 * HZ) checkStep(run);
  assert.equal(run.fleet.drivers[0].odometer, 0);
  assert.deepEqual(run.crowd.goal(1), goal);
  assert.equal(run.crowd.completed, 0);
});

test('a neighbour in a doorway cannot erase the guide needed to round the jamb', () => {
  const start = { x: -108.8, z: -83.0158 }, other = { x: -108.7879, z: -82.4159 };
  const guide = { x: -109.25, z: -82.21, passRadius: .6, detour: true } as const;
  const goal = { x: -98.628, z: -77.012 };
  const run = pickup([start, other], [[guide, goal], [
    { x: -109.4077, z: -94.4, passRadius: .9 }, { x: -105.6109, z: -93.9078 },
  ]]);
  const c = run.crowd;
  assert.ok(Math.hypot(other.x - guide.x, other.z - guide.z) < 2 * c.arena.radius);
  assert.ok(!clearSegment(c.arena, start.x, start.z, goal.x, goal.z));
  while (!c.trips[0] && run.tick < 15 * HZ) {
    const x = c.x[0], z = c.z[0];
    checkStep(run);
    assert.ok(clearSegment(c.arena, x, z, c.x[0], c.z[0]));
  }
  assert.equal(c.trips[0], 1);
  assert.deepEqual({ x: c.x[0], z: c.z[0] }, goal);
});
