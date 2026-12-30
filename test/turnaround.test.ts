import assert from 'node:assert/strict';
import test from 'node:test';
import { corners, overlaps } from '../src/geometry.js';
import { validateMap, type IslandMap } from '../src/map.js';
import { compileNetwork, pathRoad, type Road } from '../src/network.js';
import { addTurnarounds, turnaroundPath } from '../src/turnaround.js';
import { directedLanes, vehicleBody, vehicles } from '../src/turns.js';
import { buildSurface, onSurface } from '../src/walkSurface.js';

const east: Road = { id: 1, axis: 'x', x: 0, z: 0, length: 160, crossing: 0, crossings: [] };
const north: Road = { ...east, axis: 'z' };
const joined: Road = { ...north, id: 2, x: 80 };
const map = (...roads: Road[]): IslandMap => ({ version: 1, roads, lots: [] });

test('the turning bulb carries each vehicle from its lane to the opposite lane without clipping a kerb', () => {
  const diagonal = pathRoad(1, { kind: 'line', start: { x: -80, z: -50 }, end: { x: 31, z: 100 } });
  const curve = pathRoad(1, { kind: 'curve', start: { x: -90, z: 20 }, apex: { x: 30, z: 121 }, end: { x: 100, z: 39 } });
  for (const road of [east, north, diagonal, curve]) {
    const layout = validateMap(map(road));
    const network = compileNetwork(layout.roads);
    assert.deepEqual([...addTurnarounds(layout, network)], ['start-1', 'end-1']);
    const lanes = directedLanes(network);
    const asphalt = buildSurface(network.surfaces);
    for (const sign of [-1, 1]) {
      const path = turnaroundPath(road, sign);
      const [approach, exit] = sign > 0 ? lanes : [...lanes].reverse();
      assert.deepEqual({ x: path[0].x, z: path[0].z }, approach.points.at(-1));
      assert.deepEqual({ x: path.at(-1)!.x, z: path.at(-1)!.z }, exit.points[0]);
      for (const [p, h] of [[path[0], approach.endHeading], [path.at(-1)!, exit.heading]] as const) {
        assert.ok(Math.hypot(Math.cos(p.heading) - h.x, Math.sin(p.heading) - h.z) < 1e-8);
      }
      for (let i = 0; i < path.length; i++) {
        const p = path[i], q = path[i + 1] ?? p;
        const distance = Math.hypot(q.x - p.x, q.z - p.z);
        const turn = Math.abs(q.heading - p.heading);
        if (q !== p) {
          assert.ok(distance > 0 && distance <= .25);
          const heading = (p.heading + q.heading) / 2;
          assert.ok(Math.abs((q.x - p.x) * Math.sin(heading) - (q.z - p.z) * Math.cos(heading)) < 1e-8);
        }
        for (const v of vehicles) {
          assert.ok(turn <= distance * Math.tan(v.lock * Math.PI / 180) / v.wheelbase);
          const box = vehicleBody(p, { x: Math.cos(p.heading), z: Math.sin(p.heading) }, v);
          assert.ok(!network.sidewalks.some(tile => overlaps(tile, box)));
          for (const { x, z } of corners(box)) assert.ok(onSurface(asphalt, x, z, x, z, .15));
        }
      }
    }
  }
});

test('a real junction keeps its original lanes and crossings while free ends gain walkable pavement', () => {
  const layout = validateMap(map({ ...east, crossings: [0] }, joined));
  const network = compileNetwork(layout.roads);
  const file = structuredClone(layout), before = structuredClone(network);
  assert.deepEqual([...addTurnarounds(layout, network)], ['start-1', 'start-2', 'end-2']);
  assert.deepEqual(layout, file);
  assert.deepEqual(network.links, before.links);
  assert.deepEqual(network.crossings, before.crossings);
  assert.deepEqual(compileNetwork(layout.roads), before);
  const walk = buildSurface(network.sidewalks);
  for (const tile of network.sidewalks.slice(before.sidewalks.length)) {
    const [a, , c] = corners(tile);
    const x = (a.x + c.x) / 2, z = (a.z + c.z) / 2;
    assert.ok(onSurface(walk, x, z, x, z, .3));
  }
  assert.ok(onSurface(walk, -79, 5.5, -82, 5.5, .3));
  assert.ok(onSurface(walk, -79, -5.5, -82, -5.5, .3));
});

test('turnarounds avoid the boundary, other roads, earlier bulbs and overhanging parcels', () => {
  function available(draft: IslandMap) {
    const layout = validateMap(draft);
    return [...addTurnarounds(layout, compileNetwork(layout.roads))];
  }
  assert.deepEqual(available(map({ ...east, x: 390 })), ['start-1']);
  assert.deepEqual(available(map(east, { ...joined, x: 105 })), ['start-1', 'start-2', 'end-2']);
  const opposite = { ...east, x: 220, id: 2 };
  assert.deepEqual(available(map(opposite, east)), ['start-1', 'end-1', 'end-2']);
  const overhang = map(east);
  overhang.lots.push({ id: 1, road: 1, side: 1, depth: 22, width: 60, offset: 70 });
  assert.deepEqual(available(overhang), ['start-1']);
});
