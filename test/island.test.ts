import assert from 'node:assert/strict';
import test from 'node:test';
import { clearSegment, generateArena, initialRoutes, plan, validGoal } from '../src/arena.js';
import { bounds, lotGeometry, roadGeometry, starterMap, validateMap, type IslandMap } from '../src/map.js';
import { defaultScenario } from '../src/protocol.js';
import { Session, verifyIncident } from '../src/session.js';
import type { Point } from '../src/world.js';

function compile(map: IslandMap, count = 10) {
  return generateArena({ version: 2, layout: 'island', seed: 42, count, map });
}

test('starter district and reloaded placements produce the same world and seed', () => {
  const original = generateArena({ ...defaultScenario, map: starterMap() });
  assert.deepEqual(original.bounds, { minX: -500, minZ: -500, maxX: 500, maxZ: 500 });
  const map = starterMap();
  assert.equal(map.roads.length, 1);
  assert.equal(map.lots.length, 12);
  for (const lot of map.lots) {
    const { access } = lotGeometry(map.roads[0], lot);
    assert.ok(validGoal(original, access));
    assert.ok(clearSegment(original, access.x, access.z, access.x, lot.side * 7));
  }
  const file = JSON.parse(JSON.stringify({ ...map, lots: map.lots.reverse(), view: { zoom: 2 } }));
  const loaded = compile(file, 1000);
  assert.deepEqual(loaded.scenario.map, starterMap());
  assert.equal(loaded.revision, original.revision);
  assert.deepEqual(loaded.starts, original.starts);
  assert.deepEqual(loaded.goals, original.goals);
  assert.deepEqual(initialRoutes(loaded), initialRoutes(original));
  assert.equal(new Session(loaded).checks[0].digest, new Session(original).checks[0].digest);
});

test('invalid files, overlaps, off-island geometry and orphan lots fail before installation', () => {
  const map = starterMap(), street = map.roads[0], lot = map.lots[0];
  for (const bad of [null, { ...map, version: 2 }, { ...map, roads: [] }, { ...map, lots: null },
    { ...map, roads: [street, street] }, { ...map, roads: [street, { ...street, axis: 'z', id: 2 }] },
    { ...map, lots: [...map.lots, { ...lot, id: 99 }] }, { ...map, lots: [lot, lot] },
    { ...map, roads: [{ ...street, z: 460 }] }, { ...map, roads: [{ ...street, x: 390 }] },
    ...[{ crossing: 105 }, { axis: 'y' }, { length: 12 }, { x: .25 }, { z: NaN }].map(change =>
      ({ ...map, roads: [{ ...street, ...change }] })),
    ...[{ road: 2 }, { side: 0 }, { offset: 119 }, { depth: 0 }, { width: '20' }].map(change =>
      ({ ...map, lots: [{ ...lot, ...change }] }))]) {
    assert.throws(() => validateMap(bad));
  }
  assert.deepEqual(validateMap(map), starterMap());
});

test('a moved crossing reroutes both manual and autonomous trips, including after rotation', () => {
  for (const axis of ['x', 'z'] as const) {
    const map = starterMap();
    const road = map.roads[0];
    road.axis = axis;
    const across = (a: number, b: number) => axis === 'x' ? { x: a, z: b } : { x: b, z: a };
    const a = across(0, -8), b = across(0, 8);
    const original = compile(map);
    assert.deepEqual(plan(original, a, b), [b]);
    road.crossing = 24;
    const world = compile(map);
    assert.notEqual(world.revision, original.revision);
    assert.ok(!validGoal(world, across(0, 0)));
    assert.ok(validGoal(world, across(24, 0)));
    assert.ok(!validGoal(world, across(18.5, 0)), 'disc must clear the kerb');
    assert.ok(!plan(world, a, across(18, 30)), 'building pad is solid');
    assert.ok(!plan(world, a, across(500, 0)));
    for (const circulating of [false, true]) {
      const route = plan(world, a, b, circulating);
      assert.ok(route && route.length > 1);
      let current = a;
      for (const p of route) {
        assert.ok(clearSegment(world, current.x, current.z, p.x, p.z));
        current = p;
      }
      assert.deepEqual(current, b);
      assert.ok(route.some(p => Math.abs((axis === 'x' ? p.x : p.z) - 24) < 6));
    }
    const { access } = lotGeometry(road, map.lots[0]);
    assert.ok(validGoal(world, access));
    assert.deepEqual(plan(world, { x: -5, z: 160 }, { x: 5, z: 160 }, true), [{ x: 5, z: 160 }]);
  }
});

test('crowd fits on a small boundary street and the starter without spawning on roads or overlapping', () => {
  const edge: IslandMap = { version: 1, roads: [{ id: 2, x: 486, z: 476, length: 40, crossing: 4, axis: 'z' }], lots: [] };
  for (const map of [edge, starterMap()]) {
    const world = compile(map, 1000);
    const { surface } = roadGeometry(map.roads[0]);
    const full = { bounds, walls: world.walls, radius: world.radius };
    const routes = initialRoutes(world);
    for (let i = 0; i < 1000; i++) {
      const p = world.starts[i];
      for (const q of [p, world.goals[i]]) {
        assert.ok(validGoal(world, q));
        assert.ok(q.x < surface.minX || q.x > surface.maxX || q.z < surface.minZ || q.z > surface.maxZ);
      }
      for (let j = 0; j < i; j++) {
        const q = world.starts[j];
        if ((p.x - q.x) ** 2 + (p.z - q.z) ** 2 < (2 * world.radius) ** 2) assert.fail('overlap');
      }
      let last: Point = p;
      for (const next of routes[i]) {
        assert.ok(clearSegment(full, last.x, last.z, next.x, next.z));
        last = next;
      }
      assert.deepEqual(last, world.goals[i]);
    }
  }
});

test('island replay reconstructs the edited map and rejects missing or changed geometry', () => {
  const map = starterMap();
  map.roads[0].crossing = -20;
  map.lots.pop();
  const run = new Session(compile(map));
  for (let i = 0; i < 121; i++) run.step();
  const file = structuredClone(run.capture());
  assert.equal(verifyIncident(file).checkpoints, 4);
  file.scenario.map!.lots[0].depth--;
  assert.throws(() => verifyIncident(file), /revision mismatch/);
  delete file.scenario.map;
  assert.throws(() => verifyIncident(file), /Missing island map/);
});
