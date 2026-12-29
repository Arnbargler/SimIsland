import assert from 'node:assert/strict';
import test from 'node:test';
import { clearSegment, generateArena, plan, validGoal } from '../src/arena.js';
import { networkMap, validateMap, type IslandMap } from '../src/map.js';
import { compileNetwork, crossingWidth, junctionReach, stopDistance } from '../src/network.js';
import { Session, verifyIncident } from '../src/session.js';
import type { Rect } from '../src/world.js';

// A zero spans the junction. A sign keeps just the arm on that side.
function junction(east = 0, south = 0): IslandMap {
  return { version: 1, lots: [], roads: [
    { id: 1, axis: 'x', x: east * 40, z: 0, length: east ? 80 : 160, crossing: 0 },
    { id: 2, axis: 'z', x: 0, z: south * 40, length: south ? 80 : 160, crossing: 0 },
  ] };
}

function district(map: IslandMap) {
  return generateArena({ version: 2, layout: 'island', seed: 42, count: 16, map });
}

function covers(rects: Rect[], x: number, z: number) {
  return rects.some(r => r.minX <= x && x <= r.maxX && r.minZ <= z && z <= r.maxZ);
}

test('each real arm has a walkable crossing and each missing arm has a continuous sidewalk', () => {
  for (const east of [-1, 0, 1]) for (const south of [-1, 0, 1]) {
    const map = junction(east, south), net = compileNetwork(map.roads), world = district(map);
    const arms = 4 - Math.abs(east) - Math.abs(south);
    assert.equal(net.junctions.length, 1);
    assert.equal(net.junctions[0].kind, arms === 4 ? 'four-way' : arms === 3 ? 'T' : 'corner');
    assert.equal(net.crossings.filter(c => c.automatic).length, arms);
    assert.ok(covers(net.surfaces, 0, 0));
    assert.ok(!validGoal(world, { x: 0, z: 0 }));
    assert.ok(!covers(net.dashes, 0, 0));
    for (const road of map.roads) for (const sign of [-1, 1]) {
      const along = (n: number, side = 0) => road.axis === 'x'
        ? { x: sign * n, z: side } : { x: side, z: sign * n };
      const a = along(7, -7), b = along(7, 7), p = along(7);
      const missing = Math.sign(road[road.axis]) === -sign;
      assert.equal(clearSegment(world, a.x, a.z, b.x, b.z), missing);
      assert.equal(covers(net.sidewalks, p.x, p.z), missing);
      if (missing) continue;
      const station = junctionReach + crossingWidth / 2;
      const centre = along(station), entry = along(station, -5.5), exit = along(station, 5.5);
      const crossing = net.crossings.find(c => c.automatic && c.road === road.id &&
        covers([c.area], centre.x, centre.z));
      assert.ok(crossing && crossing.stripes.length > 0);
      assert.ok(clearSegment(world, entry.x, entry.z, exit.x, exit.z));
      assert.ok(!validGoal(world, along(junctionReach + .5)), 'disc must clear the crossing edge');
      assert.ok(!validGoal(world, along(stopDistance)));
    }
  }
});

test('a nearby junction suppresses a mid-block crossing until the kerb gap reaches 10 m', () => {
  const map = junction();
  for (const crossing of [40, 41]) {
    map.roads[0].crossing = crossing;
    const net = compileNetwork(map.roads);
    const marked = net.crossings.filter(c => !c.automatic);
    assert.deepEqual(marked.map(c => c.offset), crossing === 41 ? [41] : []);
    assert.equal(validGoal(district(map), { x: crossing, z: 0 }), crossing === 41);
  }
  map.roads[0].crossing = 40;
  map.roads.pop();
  assert.deepEqual(compileNetwork(map.roads).crossings.map(c => c.offset), [40]);
  assert.ok(validGoal(district(map), { x: 40, z: 0 }));
});

test('reject near misses, parallel overlaps, stub arms and lots encroaching on the junction', () => {
  const map = junction(), [h, v] = map.roads;
  for (const road of [{ ...v, z: 45, length: 80 }, { ...v, axis: 'x', z: 15 }, { ...v, x: 49 }]) {
    assert.throws(() => validateMap({ ...map, roads: [h, road] }));
  }
  assert.throws(() => validateMap({ ...map, lots: [
    { id: 1, road: 1, offset: 0, width: 18, depth: 20, side: 1 },
  ] }));
  const spaced = (gap: number) => ({ ...map, roads: [h, { ...v, x: -30 }, { ...v, x: gap - 30, id: 3 }] });
  assert.throws(() => validateMap(spaced(59)));
  assert.equal(compileNetwork(validateMap(spaced(60)).roads).junctions.length, 2);
});

test('diagonal trips use two marked arms and avoid the junction centre in both directions', () => {
  const world = district(junction());
  for (const sign of [-1, 1]) for (const automatic of [true, false]) {
    const from = { x: 8 * sign, z: 8 * sign }, to = { x: -from.x, z: -from.z };
    assert.ok(!clearSegment(world, from.x, from.z, to.x, to.z));
    const path = plan(world, from, to, automatic, 12);
    assert.ok(path);
    let previous = from, traversals = 0;
    for (const next of path) {
      assert.ok(clearSegment(world, previous.x, previous.z, next.x, next.z));
      for (const axis of ['x', 'z'] as const) {
        if (previous[axis] * next[axis] >= 0) continue;
        const other = axis === 'x' ? 'z' : 'x';
        const t = previous[axis] / (previous[axis] - next[axis]);
        const at = Math.abs(previous[other] + (next[other] - previous[other]) * t);
        assert.ok(at >= junctionReach + world.radius && at <= junctionReach + crossingWidth - world.radius);
        traversals++;
      }
      previous = next;
    }
    assert.equal(traversals, 2);
    assert.deepEqual(previous, to);
  }
});

test('the network preset replays a redirect after reordering the saved placements', () => {
  const map = networkMap(), world = district(map), run = new Session(world);
  const { area } = compileNetwork(map.roads).crossings.find(c => c.automatic)!;
  const point = { x: (area.minX + area.maxX) / 2, z: (area.minZ + area.maxZ) / 2 };
  const route = plan(world, world.starts[7], point, false, 8);
  assert.ok(route);
  run.step({ command: { tick: 1, seq: 1, entity: 8, point }, route });
  for (let n = 0; n < 120; n++) run.step();
  const file = structuredClone(run.capture());
  file.scenario.map!.roads.reverse();
  file.scenario.map!.lots.reverse();
  assert.equal(verifyIncident(file).digest, run.checkpoint().digest);
});

test('the preset splits streets into connected links, with the same topology in either placement order', () => {
  const { roads } = networkMap(), net = compileNetwork(roads);
  assert.deepEqual(compileNetwork([...roads].reverse()), net);
  assert.equal(net.links.length, 11);
  assert.equal(net.junctions.length, 6);
  assert.equal(net.crossings.filter(c => c.automatic).length, 18);
  for (const j of net.junctions) {
    const degree = net.links.filter(l => l.from === j.id || l.to === j.id).length;
    assert.equal(degree, { corner: 2, T: 3, 'four-way': 4 }[j.kind]);
  }
  for (const road of roads) {
    const links = net.links.filter(l => l.road === road.id);
    assert.equal(links[0].start, -road.length / 2);
    assert.equal(links.at(-1)!.end, road.length / 2);
    for (let i = 1; i < links.length; i++) {
      assert.equal(links[i].from, links[i - 1].to);
      assert.equal(links[i].start, links[i - 1].end);
    }
  }
  const reached = new Set([net.links[0].from]);
  for (const id of reached) {
    for (const { from, to } of net.links) {
      if (from === id) reached.add(to);
      if (to === id) reached.add(from);
    }
  }
  assert.equal(reached.size, 10, 'six junctions and four open ends form a single network');
});
