import assert from 'node:assert/strict';
import test from 'node:test';
import { compileDriveCourse, driveCircuits } from '../src/driveCourse.js';
import { engineeringMap, starterMap } from '../src/map.js';
import { junctionReach, pathRoad, stopDistance } from '../src/network.js';
import { vehicles } from '../src/turns.js';

test('Road lab has an outer circuit and two blocks in each direction, with stable lane IDs', () => {
  const map = engineeringMap();
  const lanes = new Set<string>();
  for (const direction of [1, -1] as const) {
    const routes = driveCircuits(map, direction);
    assert.deepEqual(routes, driveCircuits({ ...map, roads: [...map.roads].reverse() }, direction));
    assert.deepEqual(routes.map(route => route.map(l => l.road.id).sort()), [
      [1, 1, 2, 2, 3, 5], [1, 2, 3, 4], [1, 2, 4, 5],
    ]);
    for (const route of routes) {
      assert.equal(new Set(route.map(l => l.lane.from)).size, route.length);
      for (const [i, leg] of route.entries()) {
        lanes.add(leg.id);
        assert.equal(leg.lane.to, route[(i + 1) % route.length].lane.from);
      }
    }
    const original = compileDriveCourse(map, 0, direction, 42, 1, false);
    const { links, junctions, ...outer } = compileDriveCourse(map, 0, direction, 42, 1, false, routes[0]);
    assert.deepEqual(outer, original);
    assert.equal(links?.length, 6);
    assert.deepEqual(junctions?.filter(j => j.turn === 'straight').map(j => j.id).sort(), ['join-1-4', 'join-2-4']);
  }
  assert.equal(lanes.size, 14); // Seven two-way links. Four dead ends are excluded.
  assert.throws(() => driveCircuits(starterMap(), 1), /closed loop/);
});

test('every profile turns through both central junctions with contiguous lane and movement stations', () => {
  const map = engineeringMap();
  for (const direction of [1, -1] as const) {
    const [, west, east] = driveCircuits(map, direction);
    for (const block of [west, east]) for (const profile of vehicles.keys()) {
      const { length, samples, links, junctions } = compileDriveCourse(map, profile, direction, 42, 3, false, block);
      assert.ok(samples.clearance.every(gap => gap > 0));
      assert.ok(links && junctions);
      assert.equal(links.length, 4);
      assert.equal(junctions.length, links.length);
      assert.equal(links[0].start, 0);
      for (const [i, j] of junctions.entries()) {
        assert.equal(j.from, links[i].id);
        assert.equal(j.to, links[(i + 1) % links.length].id);
        assert.equal(j.inset, stopDistance - junctionReach);
        assert.equal(j.turn, direction === 1 ? 'right' : 'left');
        assert.equal(j.start, links[i].end);
        assert.ok(j.end > j.start);
        assert.equal(j.end, links[i + 1]?.start ?? length);
      }
    }
  }
});

test('through traffic occupies custom junctions but passes a simple seam without claiming space', () => {
  const map = engineeringMap();
  const [top] = map.roads;
  // Keep a single loop. Split its top road and add a branch off the second piece.
  map.roads = map.roads.filter(r => r.id !== 4);
  map.lots = [];
  map.roads[0] = { ...top, x: -155, length: 150, crossings: [] };
  map.roads.push({ ...top, id: 6, x: 75, length: 310, crossings: [] },
    pathRoad(7, { kind: 'line', start: { x: 80, z: -100 }, end: { x: 95, z: -185 } }));
  const [outer] = driveCircuits(map, 1);
  const { junctions } = compileDriveCourse(map, 4, 1, 42, 1, false, outer);
  const seam = junctions?.find(j => j.id.startsWith('continue-'));
  const fork = junctions?.find(j => j.id.startsWith('path-'));
  assert.ok(seam && fork);
  assert.equal(seam.inset, 0);
  assert.equal(seam.end, seam.start);
  assert.equal(fork.inset, 0);
  assert.equal(fork.turn, 'straight');
  assert.ok(fork.end > fork.start);
});

test('a four-block grid also sends traffic straight through the centre on both axes', () => {
  const roads = (['x', 'z'] as const).flatMap((axis, i) => [-150, 0, 150].map((at, j) => ({
    id: 3 * i + j + 1, axis, x: axis === 'x' ? 0 : at, z: axis === 'z' ? 0 : at,
    length: 300, crossing: 0, crossings: [],
  })));
  for (const direction of [1, -1] as const) {
    const through = new Set<string>();
    for (const loop of driveCircuits({ version: 1, roads, lots: [] }, direction)) {
      for (const [i, leg] of loop.entries()) {
        if (leg.lane.to === 'join-2-5' && leg.road === loop[(i + 1) % loop.length].road) through.add(leg.road.axis);
      }
    }
    assert.deepEqual(through, new Set(['x', 'z']));
  }
});
