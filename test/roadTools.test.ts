import assert from 'node:assert/strict';
import test from 'node:test';
import { clearSegment, generateArena } from '../src/arena.js';
import { editableMap, engineeringMap, validateMap, type IslandMap } from '../src/map.js';
import { compileNetwork, roadStation, streetPoint } from '../src/network.js';
import { pathMetrics } from '../src/roadPath.js';
import { add, pieces, striped, toggle } from './roadPieces.js';

const blank: IslandMap = { version: 1, roads: [], lots: [] };

function walkable(map: IslandMap, id: number, offset: number) {
  const road = map.roads.find(r => r.id === id)!;
  const a = streetPoint(road, offset, -5.5), b = streetPoint(road, offset, 5.5);
  return clearSegment({ walls: compileNetwork(map.roads).barriers, radius: .65,
    bounds: { minX: -500, maxX: 500, minZ: -500, maxZ: 500 } }, a.x, a.z, b.x, b.z);
}

test('all six pieces connect without creating crosswalks, including at a four-way', () => {
  const map = pieces(), net = compileNetwork(map.roads);
  assert.equal(map.roads.length, 10);
  assert.equal(net.junctions[0].kind, 'four-way');
  assert.equal(net.pathJoins.length, 6);
  assert.equal(net.crossings.length, 0);
  assert.ok(map.roads.every(r => r.crossings?.length === 0));
  const road = map.roads[3], apex = { x: -20, z: 120 };
  const p = streetPoint(road, roadStation(road, apex), 0);
  assert.ok(Math.hypot(p.x - apex.x, p.z - apex.z) < 1e-7);
  for (const [i, sign] of [[1, 1], [8, -1]]) {
    const m = pathMetrics(map.roads[i].path!);
    assert.equal(m.sweep, sign * Math.PI / 2);
    assert.ok(Math.abs(m.radius - 80) < 1e-7);
  }
  const saved = striped(map);
  assert.deepEqual(validateMap(JSON.parse(JSON.stringify(saved))), saved);
  const crossings = compileNetwork(saved.roads).crossings;
  assert.equal(crossings.length, 4);
  for (const { road, offset, automatic } of crossings) {
    assert.equal(automatic, false);
    assert.equal(walkable(map, road, offset), false);
    assert.equal(walkable(saved, road, offset), true);
  }
});

test('multiple stripes survive extensions in world space and can be individually removed', () => {
  let map = add(blank, 'straight', -100, 0, 100, 0);
  map = toggle(toggle(map, 1, -50, 0), 1, 10, 0);
  assert.throws(() => toggle(map, 1, 25, 0), /between crosswalk/);
  assert.throws(() => add(map, 'straight', 10, -120, 10, 120), /crosswalk/);
  map = add(map, 'straight', 105, 3, 180, 0);
  assert.equal(map.roads.length, 1);
  const road = map.roads[0];
  assert.deepEqual(road.crossings!.map(u => streetPoint(road, u, 0).x), [-50, 10]);
  map = toggle(map, 1, -52, 0);
  assert.equal(walkable(map, 1, -50 - road.x), false);
  assert.equal(walkable(map, 1, 10 - road.x), true);
});

test('a legacy layout keeps its markings until edited and never restores a deleted one', () => {
  const preset = engineeringMap();
  const draft = editableMap(preset);
  const all = compileNetwork(draft.roads).crossings;
  assert.equal(all.length, 21);
  assert.deepEqual(validateMap(draft), draft);
  const first = all[0];
  const r = draft.roads.find(r => r.id === first.road)!;
  const p = streetPoint(r, first.offset, 0);
  const saved = editableMap(toggle(draft, r.id, p.x, p.z));
  assert.deepEqual(compileNetwork(saved.roads).crossings, all.slice(1));
  assert.equal(compileNetwork(preset.roads).crossings.length, 21);
});

test('a closed block saves without stripes and becomes traversable only after manual placement', () => {
  let map = add(blank, 'straight', -100, -100, 100, -100);
  map = add(map, 'straight', 100, -100, 100, 100);
  map = add(map, 'straight', 100, 100, -100, 100);
  map = add(map, 'straight', -100, 100, -100, -100);
  const apply = (map: IslandMap) => generateArena({ version: 2, layout: 'island', map, count: 100, seed: 42 });
  assert.equal(compileNetwork(map.roads).crossings.length, 0);
  assert.throws(() => apply(map), /crosswalk/);
  assert.equal(apply(toggle(map, 1, 0, -100)).starts.length, 100);
});

test('diagonal roads exclude the pavement while keeping adjacent land usable on both sides', () => {
  const map = add(blank, 'angled', -350, -350, 350, 350);
  const world = generateArena({ version: 2, layout: 'island', map, count: 1000, seed: 42 });
  for (const sign of [-1, 1]) {
    assert.ok(world.starts.some(p => Math.abs(p.x) < 200 && Math.abs(p.z) < 200 && sign * (p.x - p.z) > 10));
  }
  assert.ok(world.starts.every(p => clearSegment(world, p.x, p.z, p.x, p.z)));
});

test('Straight can start or finish on the side of a free angle without rounding off the joint', () => {
  const map = add(blank, 'angled', -200, -110, 200, 140);
  for (const next of [add(map, 'straight', 22, -162, 20, 32), add(map, 'straight', 22, 32, 20, -162)]) {
    const [join] = compileNetwork(next.roads).pathJoins;
    assert.equal(join.kind, 'T');
    assert.ok(Math.abs(join.z - (.625 * join.x + 15)) < 1e-7);
    assert.equal(compileNetwork(next.roads).crossings.length, 0);
  }
});

test('a quarter bend follows a tilted road and another straight can start at its exact tip', () => {
  let map = add(blank, 'angled', -180, -100, 0, 0);
  map = add(map, 'right', 2, 4, 34, 100);
  const tip = map.roads[1].path!.end;
  map = add(map, 'straight', tip.x, tip.z, tip.x, 230);
  const net = compileNetwork(map.roads);
  assert.equal(net.pathJoins[0].kind, 'continuation');
  assert.equal(net.pathJoins.length, 2);
  assert.deepEqual(map.roads[2].path!.start, tip);
});
