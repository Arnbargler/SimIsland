import assert from 'node:assert/strict';
import test from 'node:test';
import { clearSegment, generateArena, plan, type Arena } from '../src/arena.js';
import { crossingWidth, laneWidth, starterMap, streetPoint, type IslandMap } from '../src/map.js';
import { Session, verifyIncident } from '../src/session.js';
import type { Point } from '../src/world.js';

function district(map: IslandMap) {
  return generateArena({ version: 2, layout: 'island', seed: 42, count: 64, map });
}

function checkPath(world: Arena, from: Point, path: Point[], destination: Point) {
  let prev = from;
  for (const next of path) {
    assert.ok(clearSegment(world, prev.x, prev.z, next.x, next.z));
    prev = next;
  }
  assert.deepEqual(prev, destination);
}

for (const axis of ['x', 'z'] as const) {
  test(`walkers spread out and keep right through a shifted crossing on the ${axis} axis`, () => {
    const map = starterMap(), road = map.roads[0];
    road.axis = axis;
    road.crossing = 28;
    road.x = -70;
    road.z = 55;
    const arena = district(map);
    for (const direction of [-1, 1]) {
      const from = streetPoint(road, 0, -direction * 9);
      const to = streetPoint(road, 0, direction * 9);
      const offsets = new Set<number>();
      for (let id = 1; id <= 64; id++) {
        const route = plan(arena, from, to, true, id)!;
        checkPath(arena, from, route, to);
        assert.deepEqual(plan(arena, from, to, false, id), route);
        assert.equal(route.length, 3);
        const [entry, exit] = route;
        assert.equal(entry[axis], exit[axis]);
        assert.ok(entry.passRadius && entry.passRadius < laneWidth);
        assert.equal(entry.passRadius, exit.passRadius);
        const across = axis === 'x' ? 'z' : 'x';
        assert.ok((entry[across] - road[across]) * direction < -laneWidth);
        assert.ok((exit[across] - road[across]) * direction > laneWidth);
        const offset = (entry[axis] - road[axis] - road.crossing) * direction * (axis === 'x' ? -1 : 1);
        assert.ok(offset >= arena.radius && offset <= crossingWidth / 2 - arena.radius);
        offsets.add(Math.floor(offset));
      }
      assert.ok(offsets.size >= 3, 'approaches must use multiple metres of the available width');
    }
  });
}

test('a straight trip distributes across both streets in travel order, regardless of street ID order', () => {
  const road = starterMap().roads[0];
  const arena = district({ version: 1, lots: [], roads: [{ ...road, z: 50 }, { ...road, id: 2, z: -50 }] });
  const a = { x: 0, z: -80 }, b = { x: 0, z: 80 };
  const route = plan(arena, a, b, true, 5)!;
  checkPath(arena, a, route, b);
  assert.equal(route.length, 5);
  assert.ok(route.slice(0, -1).every(p => p.x < 0));
  assert.deepEqual(route.map(p => p.z), route.map(p => p.z).sort((l, r) => l - r));
  // An unobstructed explicit destination or a trip ending on the stripes
  // must not send the walker to the far side first.
  assert.deepEqual(plan(arena, a, b, false, 5), [b]);
  const stop = { x: 0, z: -50 };
  assert.deepEqual(plan(arena, a, stop, true, 5), [stop]);
});

test('walkers spread around open road ends but stay inside a tight island boundary', () => {
  const map = starterMap(), road = map.roads[0];
  for (const x of [0, 376]) {
    road.x = x;
    const world = district(map);
    const from = streetPoint(road, 110, 9), to = streetPoint(road, 110, -9);
    const routes = [1, 2].map(id => plan(world, from, to, true, id)!);
    for (const route of routes) {
      checkPath(world, from, route, to);
      assert.ok(route.some(p => p.x > road.x + road.length / 2));
    }
    if (x === 0) assert.notDeepEqual(routes[0], routes[1]);
  }
});

test('redirect replay uses the selected walker’s crossing preference', () => {
  const world = district(starterMap());
  const entity = 37;
  const from = world.starts[entity - 1];
  const point = { x: 20, z: from.z < 0 ? 8 : -8 };
  const route = plan(world, from, point, false, entity)!;
  assert.notDeepEqual(plan(world, from, point, false, 1), route);
  const s = new Session(world);
  s.step({ command: { tick: 1, seq: 1, entity, point }, route });
  assert.equal(verifyIncident(s.capture()).digest, s.checkpoint().digest);
});
