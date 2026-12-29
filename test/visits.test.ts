import assert from 'node:assert/strict';
import test from 'node:test';
import { clearSegment, generateArena, initialRoutes } from '../src/arena.js';
import { Crowd } from '../src/crowd.js';
import { twoLotMap, type IslandMap } from '../src/map.js';
import { pathRoad } from '../src/network.js';
import { defaultScenario, HZ } from '../src/protocol.js';
import { quarterPath, type RoadPath } from '../src/roadPath.js';
import { Session, verifyIncident } from '../src/session.js';
import { chooseVisit, walkRoute } from '../src/walking.js';
import type { Point } from '../src/world.js';

const island = (map: IslandMap, count = 24) => generateArena({ ...defaultScenario, count, map });

test('unmarked asphalt and grass allow travel, solid walls only open at a doorway', () => {
  const map = twoLotMap();
  map.roads[0].crossings = [];
  const arena = island(map);
  assert.equal(arena.walks!.unreachableLots, 0);
  assert.deepEqual(arena.scenario.map!.roads[0].crossings, []);
  assert.ok(clearSegment(arena, 0, -5.5, 0, 5.5));
  assert.ok(clearSegment(arena, 120.5, -5.5, 120.5, 5.5));
  assert.ok(clearSegment(arena, 0, -5.5, 0, -18));
  assert.ok(clearSegment(arena, -28, -5.5, -28, -18));
  assert.ok(!clearSegment(arena, -25, -5.5, -25, -18));
  assert.ok(!clearSegment(arena, -28, -47, -28, -18));
  const c = new Crowd(arena);
  for (let tick = 0; tick < 100 * HZ; tick++) c.step();
  const stats = c.pedestrianStats()!;
  assert.ok(stats.arrivals > 0 && stats.unmarkedCrossings > 0);
  assert.equal(stats.crossings, 0);
});

test('a tiny two-lot map can use open grass to start the full crowd without overlap', () => {
  const map = twoLotMap();
  Object.assign(map.roads[0], { length: 40, crossings: [] });
  for (const lot of map.lots) Object.assign(lot, { offset: 0, width: 6, depth: 6 });
  const arena = island(map, 1000);
  const crowd = new Crowd(arena);
  assert.ok(crowd.pedestrianStats()!.offPavement > 0);
  for (const [i, p] of arena.starts.entries()) {
    assert.ok(clearSegment(arena, p.x, p.z, p.x, p.z));
    for (let j = 0; j < i; j++) {
      const q = arena.starts[j];
      assert.ok((p.x - q.x) ** 2 + (p.z - q.z) ** 2 >= .6 ** 2);
    }
  }
});

test('a gap between separate roads can be crossed on grass, at a lower walking speed', () => {
  const map = twoLotMap();
  map.roads[0].z = -60;
  map.roads.push({ ...map.roads[0], id: 2, z: 60 });
  map.lots[1].road = 2;
  const arena = island(map, 1);
  assert.equal(arena.walks!.unreachableLots, 0);
  const along = (z: number) => {
    arena.starts = [{ x: 20, z }];
    const c = new Crowd(arena, [[{ x: 30, z }]]);
    c.step();
    return c.x[0] - 20;
  };
  assert.ok(Math.abs(along(0) / along(-65.5) - .8) < 1e-8);
});

test('a pedestrian goes around a stationary group even beyond the sidewalk or crossing stripes', () => {
  for (const crossing of [false, true]) {
    const count = crossing ? 19 : 5;
    const arena = island(twoLotMap(), count + 1);
    const point = (ahead: number, across: number) => crossing
      ? { x: across, z: ahead } : { x: 40 + ahead, z: 5.5 + across };
    // Freeze a row of bodies across the entire preferred path. Leave the
    // real collision, route following and steering code running for #1.
    arena.starts = [point(-5, 0), ...Array.from({ length: count }, (_, i) => point(0, (i - (count - 1) / 2) * .65))];
    const c = new Crowd(arena, [[{ ...point(0, 0), passRadius: .9 }, point(5, 0)],
      ...arena.starts.slice(1).map(p => [p])]);
    c.visits!.remaining.fill(2000, 1);
    let deviation = 0;
    while (!c.completed && c.tick < 1800) {
      c.step();
      deviation = Math.max(deviation, Math.abs(crossing ? c.x[0] : c.z[0] - 5.5));
      for (let i = 1; i <= count; i++) {
        assert.ok(Math.hypot(c.x[0] - c.x[i], c.z[0] - c.z[i]) >= .6 - 1e-9);
      }
    }
    assert.ok(deviation > (crossing ? 6 : 1.5));
    assert.deepEqual({ x: c.x[0], z: c.z[0] }, point(5, 0));
    if (crossing) assert.equal(c.pedestrianStats()!.unmarkedCrossings, 1);
  }
});

test('a complete visit keeps the body on the pad, changes lots and returns through the door', () => {
  const map = twoLotMap();
  const run = new Session(island(map, 1));
  const { crowd: c, world: w } = run, v = c.visits!;
  const first = v.destination[0], goal = c.goal(1);
  let visit = 0, second = 0, out = false, crossed = false, back = false;
  const door = w.walks!.entrances.find(e => e.id === first)!.door;
  while (run.tick < 300 * HZ && c.completed < 2) {
    const x = c.x[0], z = c.z[0], wait = v.remaining[0], before = v.crossings;
    run.step();
    assert.ok(Math.hypot(x - c.x[0], z - c.z[0]) <= 1.8 / HZ + 1e-9);
    assert.ok(clearSegment(w, x, z, c.x[0], c.z[0]));
    // An unobstructed trip on this seed takes the nearby preferred crossing.
    if (Math.abs(c.z[0]) < 4) assert.ok(Math.abs(c.x[0]) <= 6);
    if ((c.z[0] - door.z) * (z - door.z) <= 0 && c.z[0] !== z) {
      assert.ok(Math.abs(c.x[0] - door.x) <= 1.5 - w.radius + .03);
      if (!visit) out = true;
      else back = true;
    }
    if (!visit && v.remaining[0]) {
      visit = v.remaining[0];
      assert.ok(visit >= 4 * HZ && visit < 13 * HZ && out);
      assert.ok(Math.abs(goal.z) > 12);
      assert.equal(c.trips[0], 1);
    }
    if (wait > 1) {
      assert.deepEqual({ x: c.x[0], z: c.z[0] }, goal);
      assert.equal(v.remaining[0], wait - 1);
      assert.equal(c.blockedBy[0], 0);
      assert.equal(c.waitTicks[0], 0);
      assert.equal(c.moving, 0);
      assert.equal(c.completed, 1);
      assert.equal(v.destination[0], first);
    }
    if (wait === 1) {
      second = v.destination[0];
      assert.notEqual(second, first);
      assert.equal(v.remaining[0], 0);
    }
    if (second && v.crossings > before) crossed = true;
  }
  assert.ok(visit && second && back && crossed);
  assert.equal(c.completed, 2);
  assert.equal(c.trips[0], 2);
  assert.ok(v.remaining[0] > 0 && v.remaining[0] !== visit);
  assert.equal(verifyIncident(JSON.parse(JSON.stringify(run.capture()))).digest, run.checkpoint().digest);
});

test('rotated, curved and setback entrances work in both directions, including narrow lots', () => {
  const paths: RoadPath[] = [
    { kind: 'line', start: { x: -120, z: -90 }, end: { x: 120, z: 90 } },
    { kind: 'curve', start: { x: 120, z: 30 }, apex: { x: 0, z: -90 }, end: { x: -120, z: 30 } },
    quarterPath({ x: -105, z: -40 }, { x: 25, z: 90 }, false),
  ];
  for (const path of paths) {
    const map = twoLotMap();
    map.roads[0] = { ...pathRoad(1, path), crossings: [0] };
    Object.assign(map.lots[0], { width: 6, depth: 6, driveway: true });
    Object.assign(map.lots[1], { setback: 21, driveway: true, width: 20 });
    const arena = island(map, 60), walks = arena.walks!;
    function check(p: Point, route: Point[]) {
      for (const q of route) {
        assert.ok(clearSegment(arena, p.x, p.z, q.x, q.z), path.kind);
        p = q;
      }
    }
    initialRoutes(arena).forEach((route, i) => check(arena.starts[i], route));
    for (const e of walks.entrances) {
      const origin = { node: e.node, lot: e.id };
      const { destination, goal } = chooseVisit(walks, origin, 1, 4, 2);
      assert.notEqual(e.id, destination);
      check(e.inside, walkRoute(walks, e.inside, origin, destination, goal, 1, 4));
    }
  }
});

test('sidewalk traffic varies in speed and lateral position while maintaining clearance', () => {
  const map = twoLotMap();
  map.roads[0].crossings = [];
  map.lots[1].side = -1;
  const c = new Crowd(island(map, 64));
  const x = c.x.slice(), z = c.z.slice();
  c.step();
  const speeds = Array.from(x, (a, i) => Math.hypot(c.x[i] - a, c.z[i] - z[i]) * HZ);
  assert.ok(speeds.some(v => v > 1.6) && speeds.some(v => v < 1.4 && v > 1));
  const offsets = new Set<number>();
  for (let i = 1; i <= x.length; i++) for (const p of c.route(i)) {
    if (p.z >= -6.7 && p.z <= -4.3) offsets.add(Math.round(p.z * 10));
  }
  assert.ok(offsets.size > 12);
});
