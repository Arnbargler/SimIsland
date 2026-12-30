import { validateControls, type TrafficControl } from './controls.js';
import { busLayouts, validateBusLayouts, type BusStop, type BusRoute } from './busLayout.js';
import type { Rect } from './world.js';
import { parkingLayouts, parkingSize, type ParkingKind } from './parkingLayout.js';
import { readPath } from './roadPath.js';
import { pathRoad, compileNetwork, crossingWidth, maxBend, roadGeometry, type Road } from './network.js';
import { lotGeometry, validateLots, type Lot } from './lots.js';
export { lotGeometry, type Lot } from './lots.js';
export { crossingWidth, halfStreet, laneWidth, roadGeometry, sidewalkWidth, streetPoint, type Road } from './network.js';

export interface IslandMap { version: 1; roads: Road[]; lots: Lot[]; busStops?: BusStop[]; busRoutes?: BusRoute[]; controls?: TrafficControl[] }

export const bounds: Rect = { minX: -500, minZ: -500, maxX: 500, maxZ: 500 };
export const districtMargin = 40;
export const MAX_LOTS = 500;

// An explicit stripe is the only way to travel between these front doors.
export function twoLotMap(): IslandMap {
  return { version: 1,
    roads: [{ id: 1, axis: 'x', x: 0, z: 0, length: 240, crossing: 0, crossings: [0] }],
    lots: [
      { id: 1, road: 1, side: -1, offset: -28, width: 36, depth: 38 },
      { id: 2, road: 1, side: 1, offset: 28, width: 36, depth: 38 },
    ],
  };
}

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

// Two blocks sharing a spine. The north street extends beyond the loop,
// so one small layout exercises dead ends, corners, T and four-way joins.
export function networkMap(): IslandMap {
  const roads: Road[] = [
    { id: 1, axis: 'x', x: 0, z: -60, length: 400, crossing: 0 },
    { id: 2, axis: 'x', x: 0, z: 60, length: 240, crossing: 0 },
    { id: 3, axis: 'z', x: -120, z: 0, length: 120, crossing: 0 },
    { id: 4, axis: 'z', x: 0, z: 0, length: 300, crossing: 0 },
    { id: 5, axis: 'z', x: 120, z: 0, length: 120, crossing: 0 },
  ];
  const lots: Lot[] = [];
  function row(road: number, side: Lot['side'], offsets: number[]) {
    for (const offset of offsets) lots.push({ id: lots.length + 1, road, side, offset, width: 40, depth: 38 });
  }
  const inner = [-82, -38, 38, 82];
  row(1, -1, [-162, ...inner, 162]);
  row(1, 1, inner);
  row(2, -1, inner);
  row(2, 1, inner);
  row(3, -1, [-24, 24]);
  row(5, 1, [-24, 24]);
  return { version: 1, roads, lots };
}

// Four blocks keep all four approaches to the middle junction on
// closed routes. Put the crossings on the approaches explicitly.
export function fourWayMap(): IslandMap {
  const roads: Road[] = [], lots: Lot[] = [];
  for (const axis of ['x', 'z'] as const) {
    for (const at of [-160, 0, 160]) {
      const id = roads.length + 1;
      roads.push({ id, axis, x: axis === 'z' ? at : 0, z: axis === 'x' ? at : 0,
        length: 320, crossing: 0, crossings: [-141, -19, 19, 141] });
      for (const side of [-1, 1] as const) for (const offset of [-80, 80]) {
        lots.push({ id: lots.length + 1, road: id, side, offset, width: 34, depth: 30 });
      }
    }
  }
  return { version: 1, roads, lots };
}

// Curved frontages, different building footprints and every junction type.
// Keep enough clearance for front overhang at the apex of each bend.
// test:vehicles checks both directions between the junctions.
export function engineeringMap(): IslandMap {
  const roads: Road[] = [
    { id: 1, axis: 'x', x: 0, z: -100, length: 460, crossing: 0 },
    { id: 2, axis: 'x', x: 0, z: 100, length: 320, crossing: 0 },
    { id: 3, axis: 'z', x: -160, z: 0, length: 200, crossing: 0, bend: -21 },
    { id: 4, axis: 'z', x: 0, z: 0, length: 380, crossing: 0 },
    { id: 5, axis: 'z', x: 160, z: 0, length: 200, crossing: 0, bend: 20 },
  ];
  const lots: Lot[] = [];
  function add(road: number, side: Lot['side'], offset: number, width: number, depth: number,
               setback = 0, driveway = false) {
    lots.push({ id: lots.length + 1, road, side, offset, width, depth,
      ...(setback ? { setback } : {}), ...(driveway ? { driveway } : {}) });
  }
  for (const sign of [-1, 1] as const) {
    add(1, -1, sign * 46, 32, 24, 3, true);
    add(1, -1, sign * 101, 68, 47, 0, true);
    add(1, 1, sign * 55, 42.5, 34);
    add(1, 1, sign * 110, 37, 40, 5, true);
    add(2, -1, sign * 52, 37, 33, 0, true);
    add(2, -1, sign * 104, 50, 26);
    add(2, 1, sign * 48, 30, 22.5, 5);
    add(2, 1, sign * 98, 56, 39, 4, true);
    const arc = sign === -1 ? 3 : 5;
    add(arc, sign, -43, 30, 23, 4, true);
    add(arc, sign, 0, 33, 37);
    add(arc, sign, 43, 28, 25, 5, true);
  }
  return { version: 1, roads, lots };
}

export function districtBounds(map: IslandMap): Rect {
  if (!map.roads.length) return { ...bounds };
  const boxes = map.roads.map(r => roadGeometry(r).footprint);
  for (const lot of map.lots) {
    const road = map.roads.find(r => r.id === lot.road);
    if (road) boxes.push(lotGeometry(road, lot).footprint);
  }
  boxes.push(...busLayouts(map).map(s => s.area));
  return {
    minX: Math.min(...boxes.map(b => b.minX)), minZ: Math.min(...boxes.map(b => b.minZ)),
    maxX: Math.max(...boxes.map(b => b.maxX)), maxZ: Math.max(...boxes.map(b => b.maxZ)),
  };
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

function metres(value: unknown, name: string, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value * 2) || value < min || value > max) {
    throw new Error(`${name} must be ${min} to ${max} m in half-metre steps.`);
  }
  return value || 0;
}

// Rebuild known fields in stable ID order. File order, browser metadata and
// transient editor selection cannot influence collision or route tie breaks.
export function validateMap(input: unknown): IslandMap {
  const data = record(input);
  if (data.version !== 1) throw new Error('Expected a SimIsland map, version 1.');
  if (!Array.isArray(data.roads) || !data.roads.length) {
    throw new Error('Place at least one road before starting or saving.');
  }
  if (!Array.isArray(data.lots) || data.lots.length > MAX_LOTS) {
    throw new Error(`Expected a list of up to ${MAX_LOTS} lots.`);
  }
  const roads: Road[] = [], lots: Lot[] = [];
  const ids = new Set<number>();
  for (const item of data.roads) {
    const r = record(item);
    const id = integer(r.id, 'Road ID', 1, 2147483647);
    if (ids.has(id)) throw new Error(`Duplicate road ID ${id}.`);
    ids.add(id);
    if (r.lanes !== undefined && r.lanes !== 2 && r.lanes !== 4) throw new Error('Choose a two- or four-lane road.');
    let road: Road;
    if (r.path !== undefined) {
      if (r.bend !== undefined) throw new Error('Only one curve definition per road is allowed.');
      road = pathRoad(id, readPath(r.path));
    } else {
      if (r.axis !== 'x' && r.axis !== 'z') throw new Error('Choose a road direction.');
      road = { id, axis: r.axis, x: metres(r.x, 'Road X', -500, 500), z: metres(r.z, 'Road Z', -500, 500),
        length: integer(r.length, 'Road length', 40, 800),
        crossing: r.crossings === undefined ? metres(r.crossing, 'Crossing offset', -500, 500) : 0 };
      if (Math.abs(road.crossing) + crossingWidth / 2 + 10 > road.length / 2) {
        throw new Error('Leave 10 m between the crossing edge and each road end.');
      }
      if (r.bend !== undefined && r.bend !== 0) {
        const limit = maxBend(road.length);
        road.bend = integer(r.bend, 'Road bend', -limit, limit);
      }
    }
    if (r.lanes === 4) road.lanes = 4;
    if (r.crossings !== undefined) {
      if (!Array.isArray(r.crossings) || r.crossings.some(x => !Number.isFinite(x) || Math.abs(x) > road.length / 2)) {
        throw new Error('Keep each crosswalk on its road.');
      }
      road.crossings = [...r.crossings].sort((a, b) => a - b);
    }
    const { footprint } = roadGeometry(road);
    // Leave room to walk around every end even on a boundary street.
    if (!inside(footprint, 4)) throw new Error('Keep roads and sidewalks 4 m inside the island edge.');
    roads.push(road);
  }
  roads.sort((a, b) => a.id - b.id);
  const network = compileNetwork(roads);
  for (const junction of network.junctions) {
    if (!inside(junction.footprint, 4)) throw new Error('Keep junctions 4 m inside the island edge.');
  }
  for (const item of data.lots) {
    const l = record(item);
    const id = integer(l.id, 'Lot ID', 1, 2147483647);
    if (lots.some(lot => lot.id === id)) throw new Error(`Duplicate lot ID ${id}.`);
    const road = roads.find(r => r.id === l.road);
    if (!road) throw new Error(`Lot ${id} needs a road.`);
    if (l.side !== -1 && l.side !== 1) throw new Error('Choose a side of the road.');
    const lot: Lot = { id, road: road.id, side: l.side, offset: metres(l.offset, 'Lot offset', -1200, 1200),
      width: metres(l.width, 'Lot width', 6, 500), depth: metres(l.depth, 'Lot depth', 6, 500) };
    if (Math.abs(lot.offset) > road.length / 2) throw new Error('Keep the lot entrance on its road.');
    if (l.setback !== undefined && l.setback !== 0) lot.setback = metres(l.setback, 'Lot setback', 0, 100);
    if (l.driveway !== undefined && typeof l.driveway !== 'boolean') throw new Error('Driveway must be true or false.');
    if (l.driveway) lot.driveway = true;
    if (l.parking === 'none') lot.parking = 'none';
    else if (l.parking !== undefined) {
      if (typeof l.parking !== 'string' || !Object.hasOwn(parkingSize, l.parking)) throw new Error('Unknown parking layout.');
      lot.parking = l.parking as ParkingKind;
      const [width, depth] = parkingSize[lot.parking];
      if (lot.width < width || lot.depth < depth) {
        throw new Error('Choose at least ' + width + ' × ' + depth + ' m for ' + lot.parking + ' parking.');
      }
    }
    lots.push(lot);
  }
  lots.sort((a, b) => a.id - b.id);
  validateLots(roads, lots, bounds, network);
  const specified = lots.filter(l => l.parking && l.parking !== 'none');
  if (specified.length) {
    const layouts = parkingLayouts({ version: 1, roads, lots }, network);
    for (const l of specified) if (!layouts.has(l.id)) {
      throw new Error('Lot ' + l.id + ' needs clear access for its parking entrance. Move it away from crossings or obstructions.');
    }
  }
  const map: IslandMap = { version: 1, roads, lots };
  if(data.controls!==undefined){const c=validateControls(data.controls,map,network);if(c.length)map.controls=c;}
  if (data.busStops !== undefined) {
    if (!Array.isArray(data.busStops)) throw new Error('Expected a list of bus stops.');
    map.busStops = data.busStops.map(item => {
      const s = record(item);
      const id = integer(s.id, 'Stop ID', 1, 2147483647);
      if (s.side !== 1 && s.side !== -1) throw new Error('Choose a side for the bus stop.');
      return { id, road: integer(s.road,'Stop road',1,2147483647), side: s.side, offset: metres(s.offset,'Stop offset',-1200,1200) } as BusStop;
    }).sort((a,b)=>a.id-b.id);
    if (new Set(map.busStops.map(s=>s.id)).size !== map.busStops.length) throw new Error('Duplicate bus stop ID.');
    validateBusLayouts(map,network);
  }
  if (data.busRoutes !== undefined) {
    if (!Array.isArray(data.busRoutes)) throw new Error('Expected a list of bus routes.');
    map.busRoutes = data.busRoutes.map(item => {
      const r=record(item);
      if (!Array.isArray(r.stops) || r.stops.length < 2 || new Set(r.stops).size !== r.stops.length ||
        r.stops.some(id=>!map.busStops?.some(s=>s.id===id))) throw new Error('A bus route needs at least two distinct existing stops.');
      return {id:integer(r.id,'Route ID',1,2147483647),stops:r.stops as number[],buses:integer(r.buses,'Buses per route',1,20)};
    }).sort((a,b)=>a.id-b.id);
    if (new Set(map.busRoutes.map(r=>r.id)).size !== map.busRoutes.length) throw new Error('Duplicate bus route ID.');
  }
  return map;
}

// Freeze historical preset and file crossings once when entering the
// editor. Subsequent edits never add, move, hide or restore a stripe.
export function editableMap(map: IslandMap): IslandMap {
  const network = compileNetwork(map.roads);
  const roads = network.passages.map(({ road, offsets }) =>
    road.crossings ? road : { ...road, crossing: 0, crossings: [...offsets] });
  return { ...map, roads };
}

// Deliberately acyclic. A trip to another arm must be able to come back.
export function deadEndMap(): IslandMap {
  const roads: Road[] = [
    { id: 1, axis: 'x', x: 0, z: 0, length: 600, crossing: 0, crossings: [-162, -19, 19, 162] },
    { id: 2, axis: 'z', x: 0, z: 0, length: 480, crossing: 0, crossings: [-125, -19, 19, 125] },
  ];
  const lots: Lot[] = [];
  for (const road of roads) for (const sign of [-1, 1]) for (const side of [-1, 1] as const) {
    for (const at of road.id === 1 ? [68, 121, 202, 252] : [69, 165, 199]) {
      lots.push({ id: lots.length + 1, road: road.id, side, offset: sign * at, width: 30, depth: 28 });
    }
  }
  return { version: 1, roads, lots };
}

// A 5 × 4 grid of blocks. Leave 20 m at each end of a frontage for
// junctions and place one marked crossing per block on each axis.
export function district500(): IslandMap {
  const roads: Road[] = [], lots: Lot[] = [];
  for (let z = -360; z <= 360; z += 180) {
    const road = roads.length + 1;
    roads.push({ id: road, axis: 'x', x: 0, z, length: 800, crossing: 0, crossings: [-380, -220, -60, 100, 260] });
    for (let left = -380; left < 400; left += 160) {
      for (const side of [-1, 1] as const) for (let n = 0; n < 10; n++) {
        lots.push({ id: lots.length + 1, road, side, offset: left + 6 + 12 * n, width: 10, depth: 22 });
      }
    }
  }
  for (let x = -400; x <= 400; x += 160) {
    roads.push({ id: roads.length + 1, axis: 'z', x, z: 0, length: 720, crossing: 0, crossings: [-340, -160, 20, 200] });
  }
  return { version: 1, roads, lots };
}
