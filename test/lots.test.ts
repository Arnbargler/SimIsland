import assert from 'node:assert/strict';
import test from 'node:test';
import { corners, overlaps } from '../src/geometry.js';
import { lotGeometry, validateMap, type Lot } from '../src/map.js';
import { halfStreet, laneWidth, roadGeometry, roadSections, type Road } from '../src/network.js';
import type { Point, Rect } from '../src/world.js';

const street: Road = { id: 1, x: 0, z: 0, axis: 'x', length: 300, crossing: 0 };
const parcel: Lot = { id: 1, road: 1, side: 1, offset: 60, width: 36, depth: 38 };

function place(lots: Lot[], roads = [street]) {
  return validateMap({ version: 1, lots, roads });
}

test('pads follow the narrower sidewalks and the smallest lot has room for both entrances', () => {
  const original = lotGeometry(street, parcel);
  assert.deepEqual(original.pad, { minX: 46, maxX: 74, minZ: 12, maxZ: 41 });
  assert.deepEqual(original.access, { x: 60, z: 10 });
  assert.equal(original.drive, undefined);
  const tiny = { ...parcel, width: 6, depth: 6, driveway: true, setback: 7.5 };
  place([tiny]);
  const { footprint, pad, walk, drive, access } = lotGeometry(street, tiny);
  assert.ok(drive);
  assert.equal(footprint.minZ, halfStreet + 7.5);
  assert.ok(pad.minX < pad.maxX && pad.minZ < pad.maxZ);
  assert.ok(walk.minX < access.x && access.x < walk.maxX && access.z < pad.minZ - .65);
  assert.ok(drive.maxX - drive.minX >= 3 && walk.maxX - walk.minX >= 1.5);
  assert.ok(walk.maxX < drive.minX);
  assert.ok(pad.minX <= walk.minX && drive.maxX <= pad.maxX);
  assert.equal(walk.minZ, halfStreet);
  assert.equal(drive.minZ, laneWidth);
  assert.equal(walk.maxZ, pad.minZ);
  assert.equal(drive.maxZ, pad.minZ);
});

// Distance to the tiled edge, independent of how the lot builder clips it.
function onBoundary(p: Point, tiles: Rect[]) {
  return tiles.some(tile => {
    const ring = corners(tile);
    return ring.some((a, i) => {
      const b = ring[(i + 1) % ring.length];
      const distance = (v: Point, w: Point) => Math.hypot(v.x - w.x, v.z - w.z);
      return Math.abs(distance(a, b) - distance(a, p) - distance(p, b)) < 1e-7;
    });
  });
}

test('both orientations and sides fit a bend and connect exactly to the sidewalk and kerb', () => {
  for (const axis of ['x', 'z'] as const) for (const side of [1, -1] as const) {
    const road = { ...street, x: -24, z: 38, axis, bend: side * 30 };
    const lot = { ...parcel, side, width: 23.5, depth: 72.5, offset: -66.5, driveway: true };
    place([lot], [road]);
    const { footprint, walk, drive } = lotGeometry(road, lot);
    const tiles = roadSections(road, -halfStreet, halfStreet);
    assert.ok(overlaps(roadGeometry(road).footprint, footprint), 'broad street bounds would reject this location');
    assert.ok(!tiles.some(t => overlaps(t, footprint)));
    assert.ok(tiles.some(t => overlaps(t, footprint, .001)), 'front sits flush against the sidewalk');
    assert.ok(drive);
    for (const [path, radius] of [[walk, halfStreet], [drive, laneWidth]] as const) {
      assert.ok(path.outline);
      const edge = roadSections(road, -radius, radius);
      for (const p of path.outline.slice(1, -1)) assert.ok(onBoundary(p, edge));
    }
  }
});

test('touching lots fit, while overlaps and obstructed access paths fail', () => {
  const next = { ...parcel, id: 2, width: 12, depth: 48.5, offset: 84 };
  place([parcel, next]);
  assert.throws(() => place([parcel, { ...next, offset: 83.5 }]), /overlaps/);
  assert.throws(() => place([{ ...parcel, depth: 500 }]), /island/);
  const back = { ...parcel, id: 2, setback: 50, driveway: true };
  for (const offset of [60, 72]) {
    const inner = { ...parcel, offset, width: 6 };
    assert.throws(() => place([inner, back]), /overlaps/);
    assert.throws(() => place([back, inner]), /overlaps/);
  }
  const parallel = { ...street, id: 2, z: 38 };
  assert.throws(() => place([back], [street, parallel]), /street/);
});

test('a lot may extend past the street end if all its entrances still fit', () => {
  const lot = { ...parcel, offset: 140 };
  place([lot]);
  assert.throws(() => place([{ ...lot, driveway: true }]), /frontage/);
  assert.throws(() => place([{ ...lot, offset: 149 }]), /frontage/);
});

test('distinct half-metre lots roundtrip with access settings and reject invalid dimensions', () => {
  const lots = [{ ...parcel, width: 9.5, offset: 34.5, depth: 7.5, setback: 12.5, driveway: true },
    { ...parcel, id: 2, offset: -57, width: 83, depth: 131 }];
  const map = place(lots, [{ ...street, bend: -25 }]);
  assert.deepEqual(map.lots, lots);
  assert.deepEqual(validateMap(JSON.parse(JSON.stringify(map))), map);
  for (const bad of [{ width: 5.5 }, { depth: 27.2 }, { width: 500.5 }, { offset: .25 },
    { setback: -.5 }, { setback: 100.5 }, { setback: .1 }, { driveway: 'yes' }]) {
    assert.throws(() => validateMap({ ...map, lots: [{ ...parcel, ...bad }] }));
  }
});

test('driveways avoid mid-block and automatic crossings as well as junctions', () => {
  const lot = { ...parcel, width: 8, offset: 0, driveway: true };
  assert.throws(() => place([lot]), /crossings/);
  place([{ ...lot, driveway: false }]);
  const roads: Road[] = [street, { ...street, id: 2, axis: 'z' }];
  assert.throws(() => place([{ ...lot, offset: 16 }], roads), /crossings/);
  assert.throws(() => place([lot], roads), /junction/);
  place([{ ...lot, offset: 30 }], roads);
});

test('a crossing on a curve occupies a different range on each kerb', () => {
  const road = { ...street, bend: 30, crossing: -60 };
  const lot = { ...parcel, width: 8, offset: -55, driveway: true };
  place([lot], [road]);
  assert.throws(() => place([{ ...lot, side: -1 }], [road]), /crossings/);
});

test('a building or an entrance cannot cut across a rounded sidewalk beyond the straight frontage', () => {
  const roads: Road[] = [street, { ...street, id: 2, axis: 'z' }];
  // The 3 m band curves away from the straight 7 m street edge.
  const lot = { ...parcel, width: 8, depth: 10, offset: 12 };
  assert.throws(() => place([lot], roads), /junction/);
  assert.throws(() => place([{ ...lot, setback: 4 }], roads), /junction/);
  place([{ ...lot, offset: 17 }], roads);
  // Across the stem of a T the pavement is straight and the same lot fits.
  place([{ ...lot, side: -1 }], [street, { ...roads[1], z: 150 }]);
});
