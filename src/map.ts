import type { Point, Rect } from './world.js';

// Map files contain placements in metres. Both the browser and the server
// derive all surfaces from these definitions, including after a rotation.
export interface Road {
  id: number;
  x: number;
  z: number;
  axis: 'x' | 'z';
  length: number;
  crossing: number; // signed distance from the centre along the street
}

export interface Lot {
  id: number;
  road: number;
  side: 1 | -1; // sign on the perpendicular world axis
  offset: number;
  width: number;
  depth: number;
}

export interface IslandMap { version: 1; roads: Road[]; lots: Lot[] }

export const bounds: Rect = { minX: -500, minZ: -500, maxX: 500, maxZ: 500 };
export const districtMargin = 40;
export const laneWidth = 4;
export const sidewalkWidth = 6;
export const crossingWidth = 12;
export const halfStreet = laneWidth + sidewalkWidth;

export function starterMap(): IslandMap {
  const roads: Road[] = [{ id: 1, x: 0, z: 0, axis: 'x', length: 240, crossing: 0 }];
  const lots: Lot[] = [];
  for (const side of [-1, 1] as const) {
    for (let i = 0; i < 6; i++) {
      lots.push({ id: lots.length + 1, road: 1, side, offset: 36 * (i - 2.5), width: 36, depth: 38 });
    }
  }
  return { version: 1, roads, lots };
}

// A reproducible editor draft of the two-street congestion case. Keep the
// same placements for browser, server and headless tests, without a recording.
export function crossingTestMap(): IslandMap {
  const map = starterMap();
  map.roads[0].crossing = -90;
  map.roads.push({ id: 2, x: 50, z: 110, axis: 'x', length: 364, crossing: 0 });
  for (const side of [-1, 1] as const) {
    const offsets = side < 0 ? [-160, -124, -88, -41, 19, 68, 128] : [-127, 39, 111, -47];
    for (const offset of offsets) {
      map.lots.push({ id: map.lots.length + 1, road: 2, side, offset, width: 36, depth: 38 });
    }
  }
  return map;
}

export function streetPoint(road: Road, along: number, across: number): Point {
  return road.axis === 'x' ? { x: road.x + along, z: road.z + across }
    : { x: road.x + across, z: road.z + along };
}

function strip(road: Road, start: number, end: number, near: number, far: number): Rect {
  const a = streetPoint(road, start, near), b = streetPoint(road, end, far);
  return { minX: Math.min(a.x, b.x), minZ: Math.min(a.z, b.z),
    maxX: Math.max(a.x, b.x), maxZ: Math.max(a.z, b.z) };
}

export function roadGeometry(road: Road) {
  const l = road.length / 2, w = laneWidth;
  const before = road.crossing - crossingWidth / 2, after = road.crossing + crossingWidth / 2;
  return {
    surface: strip(road, -l, l, -w, w),
    footprint: strip(road, -l, l, -halfStreet, halfStreet),
    sidewalks: [strip(road, -l, l, -halfStreet, -w), strip(road, -l, l, w, halfStreet)],
    crossing: strip(road, before, after, -w, w),
    stripes: Array.from({ length: 2 * w }, (_, i) => strip(road, before, after, i - w + .25, i - w + .75)),
    barriers: [strip(road, -l, before, -w, w), strip(road, after, l, -w, w)],
  };
}

export function lotGeometry(road: Road, lot: Lot) {
  const a = lot.offset - lot.width / 2, b = lot.offset + lot.width / 2;
  const front = halfStreet * lot.side, back = (halfStreet + lot.depth) * lot.side;
  return {
    footprint: strip(road, a, b, front, back),
    pad: strip(road, a + 4, b - 4, front + 5 * lot.side, back - 4 * lot.side),
    access: streetPoint(road, lot.offset, front + 3 * lot.side),
  };
}

export function districtBounds(map: IslandMap): Rect {
  if (!map.roads.length) return { ...bounds };
  const boxes = map.roads.map(r => roadGeometry(r).footprint);
  for (const lot of map.lots) {
    const road = map.roads.find(r => r.id === lot.road);
    if (road) boxes.push(lotGeometry(road, lot).footprint);
  }
  return {
    minX: Math.min(...boxes.map(b => b.minX)), minZ: Math.min(...boxes.map(b => b.minZ)),
    maxX: Math.max(...boxes.map(b => b.maxX)), maxZ: Math.max(...boxes.map(b => b.maxZ)),
  };
}

function overlaps(a: Rect, b: Rect, gap = 0) {
  return a.minX < b.maxX + gap && b.minX < a.maxX + gap &&
    a.minZ < b.maxZ + gap && b.minZ < a.maxZ + gap;
}

function inside(box: Rect, margin = 0) {
  return box.minX >= bounds.minX + margin && box.maxX <= bounds.maxX - margin &&
    box.minZ >= bounds.minZ + margin && box.maxZ <= bounds.maxZ - margin;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a map or placement object.');
  return value as Record<string, unknown>;
}

function integer(value: unknown, label: string, min = -500, max = 500): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${label} must be a whole number from ${min} to ${max}.`);
  }
  return value === 0 ? 0 : value;
}

// Rebuild known fields in stable ID order. File order, browser metadata and
// transient editor selection cannot influence collision or route tie breaks.
export function validateMap(input: unknown): IslandMap {
  const data = record(input);
  if (data.version !== 1) throw new Error('Expected a SimIsland map, version 1.');
  if (!Array.isArray(data.roads) || !data.roads.length || data.roads.length > 8) {
    throw new Error('Place 1 to 8 streets before starting or saving.');
  }
  if (!Array.isArray(data.lots) || data.lots.length > 32) throw new Error('Expected a list of up to 32 lots.');
  const roads: Road[] = [], lots: Lot[] = [];
  const streets: Rect[] = [], parcels: Rect[] = [];
  for (const item of data.roads) {
    const r = record(item);
    const id = integer(r.id, 'Street ID', 1, 2147483647);
    if (roads.some(road => road.id === id)) throw new Error(`Duplicate street ID ${id}.`);
    if (r.axis !== 'x' && r.axis !== 'z') throw new Error('Streets run east–west or north–south.');
    const road: Road = { id, axis: r.axis, x: integer(r.x, 'Street X'), z: integer(r.z, 'Street Z'),
      length: integer(r.length, 'Street length', 40, 800), crossing: integer(r.crossing, 'Crossing offset') };
    if (Math.abs(road.crossing) + crossingWidth / 2 + 10 > road.length / 2) {
      throw new Error('Leave 10 m between the crossing edge and each street end.');
    }
    const { footprint } = roadGeometry(road);
    // Leave room to walk around every end even on a boundary street.
    if (!inside(footprint, 4)) throw new Error('Keep streets and sidewalks 4 m inside the island edge.');
    if (streets.some(box => overlaps(footprint, box, 12))) throw new Error('Leave 12 m between streets including sidewalks.');
    roads.push(road);
    streets.push(footprint);
  }
  for (const item of data.lots) {
    const l = record(item);
    const id = integer(l.id, 'Lot ID', 1, 2147483647);
    if (lots.some(lot => lot.id === id)) throw new Error(`Duplicate lot ID ${id}.`);
    const road = roads.find(r => r.id === l.road);
    if (!road) throw new Error(`Lot ${id} needs a street.`);
    if (l.side !== -1 && l.side !== 1) throw new Error('Choose a side of the street.');
    const lot: Lot = { id, road: road.id, side: l.side, offset: integer(l.offset, 'Lot offset'),
      width: integer(l.width, 'Lot width', 18, 60), depth: integer(l.depth, 'Lot depth', 18, 60) };
    if (Math.abs(lot.offset) + lot.width / 2 > road.length / 2) throw new Error('Keep the entire lot frontage on its street.');
    const { footprint } = lotGeometry(road, lot);
    if (!inside(footprint)) throw new Error('Keep lots inside the island.');
    if (streets.some(box => overlaps(footprint, box))) throw new Error('Lot overlaps a street or sidewalk.');
    if (parcels.some(box => overlaps(footprint, box))) throw new Error('Lot overlaps another lot.');
    lots.push(lot);
    parcels.push(footprint);
  }
  return { version: 1, roads: roads.sort((a, b) => a.id - b.id), lots: lots.sort((a, b) => a.id - b.id) };
}
