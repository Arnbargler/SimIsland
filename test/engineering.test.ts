import assert from 'node:assert/strict';
import test from 'node:test';
import { clearSegment, generateArena, plan, validGoal } from '../src/arena.js';
import { expanded, overlaps, polygon } from '../src/geometry.js';
import { engineeringMap, lotGeometry, validateMap, type IslandMap } from '../src/map.js';
import { compileNetwork, cornerRadius, halfStreet, junctionReach, maxBend, sidewalkWidth, streetPoint, streetProfiles, type Road } from '../src/network.js';
import { legacyScenario } from '../src/protocol.js';
import { Session, verifyIncident } from '../src/session.js';

function district(roads: Road[]) {
  const map: IslandMap = { version: 1, lots: [], roads };
  return generateArena({ ...legacyScenario, count: 20, map });
}

test('both profiles share sidewalks and preserve the legacy default', () => {
  assert.deepEqual(streetProfiles.map(p => [p.lanes, p.enabled]), [[2, true], [4, true]]);
  assert.ok(streetProfiles.every(p => p.sidewalk === 3 && p.laneWidth === 4));
  assert.equal(halfStreet, 7);
  assert.equal(cornerRadius, 9);
  assert.equal(junctionReach, 13);
  const road = { id: 1, axis: 'x', x: 0, z: 0, length: 200, crossing: 0 };
  const load = (extra: object) => validateMap({ version: 1, roads: [{ ...road, ...extra }], lots: [] });
  assert.deepEqual(load({ lanes: 2, bend: 0 }).roads, [road]);
  assert.equal(load({ lanes: 4 }).roads[0].lanes, 4);
  for (const lanes of [1, 3, 5, '2']) assert.throws(() => load({ lanes }));
  const limit = maxBend(road.length);
  for (const bend of [limit, -limit]) assert.equal(load({ bend }).roads[0].bend, bend);
  for (const bend of [limit + 1, -limit - 1, 1.5, null]) assert.throws(() => load({ bend }));
  assert.throws(() => load({ length: 60, bend: 1 }));
  assert.throws(() => load({ z: 460, bend: limit }));
  assert.throws(() => validateMap({ version: 1, lots: [], roads: [
    { ...road, bend: -20 }, { ...road, id: 2, axis: 'z' },
  ] }), /curved road/);
});

test('the collision sweep and overlay follow oblique edges, including inside a broad bounding box', () => {
  const tile = polygon([{ x: 0, z: 0 }, { x: 10, z: 0 }, { x: 0, z: 10 }]);
  const arena = { radius: 1, walls: [tile], bounds: { minX: -20, minZ: -20, maxX: 20, maxZ: 20 } };
  for (const reverse of [false, true]) {
    if (reverse) arena.walls = [polygon([...tile.outline!].reverse())];
    assert.ok(clearSegment(arena, 2, 10, 10, 2));
    assert.ok(!clearSegment(arena, 2, 9, 9, 2));
    assert.ok(!clearSegment(arena, 10, 10, -5, -5));
    const overlay = polygon(expanded(arena.walls[0], 1));
    const box = (x: number) => ({ minX: x, maxX: x + .01, minZ: x, maxZ: x + .01 });
    assert.ok(overlaps(overlay, box(5.5)));
    assert.ok(!overlaps(overlay, box(6)));
  }
});

test('a rounded corner blocks the asphalt apron but leaves a pedestrian turn on the sidewalk', () => {
  const world = district(engineeringMap().roads);
  const network = compileNetwork(world.scenario.map!.roads);
  const j = network.junctions.find(j => j.kind === 'four-way')!;
  assert.ok(!validGoal(world, { x: j.x + 5, z: j.z + 5 }));
  assert.ok(validGoal(world, { x: j.x + 8, z: j.z + 8 }));
  assert.ok(clearSegment(world, j.x + 5.5, j.z + 14, j.x + 8, j.z + 8));
  for (const line of network.stopLines) {
    assert.ok(network.surfaces.some(s => overlaps(s, line)));
    assert.ok(!network.crossings.some(c => overlaps(c.area, line)));
  }
});

test('a crossing on a sloped bend is walkable in both directions and adjacent asphalt stays closed', () => {
  for (const axis of ['x', 'z'] as const) for (const bend of [-26, 26]) {
    const road: Road = { id: 1, axis, x: -20, z: 15, length: 200, bend, crossing: 34 };
    const world = district([road]);
    for (const sign of [-1, 1]) {
      const from = streetPoint(road, 34, 9 * sign), to = streetPoint(road, 34, -9 * sign);
      assert.ok(clearSegment(world, from.x, from.z, to.x, to.z));
      const route = plan(world, from, to, true, 2);
      assert.ok(route && route.length === 3 && route[0].passRadius);
      let a = from;
      for (const b of route) {
        assert.ok(clearSegment(world, a.x, a.z, b.x, b.z));
        a = b;
      }
      assert.deepEqual(a, to);
      const left = streetPoint(road, 18, 8 * sign), right = streetPoint(road, 18, -8 * sign);
      assert.ok(!clearSegment(world, left.x, left.z, right.x, right.z));
      assert.ok(plan(world, left, right));
    }
  }
});

test('the default lab connects every lot and reproduces a redirect onto a curved street', () => {
  const world = generateArena({ ...legacyScenario, count: 30 });
  const map = engineeringMap();
  assert.deepEqual(world.scenario.map, map);
  for (const lot of map.lots) {
    const road = map.roads.find(r => r.id === lot.road)!;
    const { access } = lotGeometry(road, lot);
    assert.ok(validGoal(world, access));
    assert.ok(plan(world, world.starts[0], access));
  }
  const run = new Session(world), point = streetPoint(map.roads[2], 0, 0);
  const route = plan(world, world.starts[0], point);
  assert.ok(route);
  run.step({ command: { tick: 1, seq: 1, entity: 1, point }, route });
  for (let i = 0; i < 120; i++) run.step();
  const incident = JSON.parse(JSON.stringify(run.capture()));
  assert.equal(verifyIncident(incident).digest, run.checkpoint().digest);
  incident.scenario.map.roads[2].bend++;
  assert.throws(() => verifyIncident(incident), /revision mismatch/i);
});

test('moving a crossing leaves the kerb, lot, driveway and walkway fixed on a curve', () => {
  const road: Road = { id: 1, axis: 'x', x: 0, z: 0, length: 200, bend: 28, crossing: -50 };
  const lot = { id: 1, road: 1, side: -1 as const, offset: 5, width: 32, depth: 35, driveway: true };
  const initial = lotGeometry(road, lot);
  for (let crossing = -49; crossing <= 50; crossing++) {
    assert.deepEqual(lotGeometry({ ...road, crossing }, lot), initial);
  }
});

test('a continuous 3 m pavement follows both sides of each rounded kerb', () => {
  const network = compileNetwork(engineeringMap().roads);
  const j = network.junctions.find(j => j.kind === 'four-way')!;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const x = j.x + sx * junctionReach, z = j.z + sz * junctionReach;
    const near = network.sidewalks.filter(tile => tile.outline?.every(p =>
      Math.abs(Math.hypot(p.x - x, p.z - z) - (cornerRadius - sidewalkWidth / 2)) <= sidewalkWidth / 2 + 1e-8));
    const lengths = near.map(({ outline }) => {
      const [a, b, c, d] = outline!;
      for (const [inner, outer] of [[a, d], [b, c]]) {
        assert.ok(Math.abs(Math.hypot(inner.x - outer.x, inner.z - outer.z) - sidewalkWidth) < 1e-8);
        assert.ok(Math.abs(Math.hypot(inner.x - x, inner.z - z) - cornerRadius) < 1e-8);
      }
      return 2 * Math.asin(Math.hypot(a.x - b.x, a.z - b.z) / (2 * cornerRadius));
    });
    assert.ok(Math.abs(lengths.reduce((a, b) => a + b, 0) - Math.PI / 2) < 1e-8);
  }
});
