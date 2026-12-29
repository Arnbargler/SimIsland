import assert from 'node:assert/strict';
import test from 'node:test';
import { clearSegment, generateArena, plan, validGoal } from '../src/arena.js';
import { corners, overlaps } from '../src/geometry.js';
import { insetLot, lotGeometry, type Lot } from '../src/lots.js';
import { validateMap } from '../src/map.js';
import { halfStreet, laneWidth, pathRoad, roadSections, streetPoint, type Road } from '../src/network.js';
import { quarterPath, type RoadPath } from '../src/roadPath.js';
import type { Point } from '../src/world.js';

const paths: RoadPath[] = [
  { kind: 'line', start: { x: -120, z: -90 }, end: { x: 120, z: 90 } },
  { kind: 'curve', start: { x: 120, z: 30 }, apex: { x: 0, z: -90 }, end: { x: -120, z: 30 } },
  quarterPath({ x: -105, z: -40 }, { x: 25, z: 90 }, false),
];
const parcel: Lot = { id: 1, road: 1, side: 1, width: 26, depth: 24, offset: 20.5, driveway: true };
const place = (road: Road, lots = [parcel]) => validateMap({ version: 1, roads: [road], lots });
const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.z - a.z);
const near = (value: number, expected: number) => assert.ok(Math.abs(value - expected) < 1e-7);

test('angled roads, half circles and 90° bends keep rectangular lots tangent to their frontage', () => {
  for (const path of paths) for (const side of [-1, 1] as const) {
    const road = pathRoad(1, path), lot = { ...parcel, side };
    const map = place(road, [lot]);
    assert.deepEqual(validateMap(JSON.parse(JSON.stringify(map))), map);
    const { footprint, pad, walk, drive, access } = lotGeometry(road, lot);
    const [a, b, c] = corners(footprint);
    near(distance(a, b), lot.width);
    near(distance(b, c), lot.depth);
    const o = streetPoint(road, lot.offset, 0), n = streetPoint(road, lot.offset, 1);
    near((b.x - a.x) * (n.x - o.x) + (b.z - a.z) * (n.z - o.z), 0);
    const [l, r] = corners(insetLot(footprint, .25));
    near(distance(l, r), lot.width - .5);
    assert.ok(overlaps(footprint, pad));
    const tiles = roadSections(road, -halfStreet, halfStreet);
    assert.ok(!tiles.some(t => overlaps(t, footprint)));
    assert.ok(tiles.some(t => overlaps(t, footprint, .001)));
    assert.ok(drive);
    for (const [piece, width] of [[walk, halfStreet], [drive, laneWidth]] as const) {
      const edges = roadSections(road, -width, width).map(tile => {
        const [a, b, c, d] = corners(tile);
        return side === 1 ? [d, c] : [a, b];
      });
      for (const p of corners(piece).slice(1, -1)) {
        assert.ok(edges.some(([a, b]) => Math.abs(distance(a, p) + distance(p, b) - distance(a, b)) < 1e-7));
      }
    }
    const world = generateArena({ version: 2, layout: 'island', seed: 42, count: 4, map });
    const sidewalk = streetPoint(road, lot.offset, 5.5 * side);
    assert.ok(validGoal(world, access));
    assert.ok(clearSegment(world, access.x, access.z, sidewalk.x, sidewalk.z));
    const behind = streetPoint(road, lot.offset, side * 40);
    assert.ok(!clearSegment(world, access.x, access.z, behind.x, behind.z));
    const route = plan(world, behind, access);
    assert.ok(route && route.length > 1);
  }
});

test('driveways respect manual crosswalks on each side without shifting the lot', () => {
  for (const path of paths) for (const side of [-1, 1] as const) {
    const road = pathRoad(1, path), lot = { ...parcel, side };
    const marked = { ...road, crossings: [-35, 28] };
    assert.throws(() => place(marked, [lot]), /crossing/);
    place(marked, [{ ...lot, driveway: false }]);
    const clear = { ...road, crossings: [-35] };
    place(clear, [lot]);
    assert.deepEqual(lotGeometry(road, lot), lotGeometry(clear, lot));
    assert.throws(() => place(road, [{ ...lot, offset: Math.floor(road.length / 2) - 1 }]), /frontage/);
  }
});

test('rotated lots may share an edge and a large inside lot cannot cross the far side of an arc', () => {
  const line = pathRoad(1, paths[0]);
  const next = { ...parcel, id: 2, offset: parcel.offset + parcel.width };
  place(line, [parcel, next]);
  assert.throws(() => place(line, [parcel, { ...next, offset: next.offset - .5 }]), /overlap/);
  const arc = pathRoad(1, paths[1]);
  const deep = { ...parcel, side: -1 as const, width: 90, depth: 300, offset: 140 };
  assert.throws(() => place(arc, [deep]), /overlap/);
});
