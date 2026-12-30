import { corners, overlaps, polygon } from './geometry.js';
import { lotGeometry, type Lot } from './lots.js';
import type { IslandMap } from './map.js';
import { compileNetwork, halfStreet, laneWidth, roadAsphalt, roadStation, streetPoint, type Road } from './network.js';
import type { Point, Rect } from './world.js';

export type ParkingKind = 'single' | 'double' | 'angled' | 'parallel';
export const parkingSize = {
  single: [10, 20], double: [18, 20], angled: [46, 38], parallel: [68, 38],
} as const;

export interface Bay extends Point {
  id: number;
  heading: number;
  area: Rect;
}
export interface ParkingLayout {
  lot: number;
  kind: ParkingKind;
  frontage: ReturnType<typeof lotGeometry>;
  pavement: Rect[];
  bays: Bay[];
  origin: Point;
  heading: number;
  throat: number;
  front: number;
  aisle: number;
  sign: number;
  road: number;
}

// Local X follows traffic on this side. Local Z points into the parcel.
// Rectangles on the original bowed streets retain their axis-aligned pads.
export function parkingFrame({ origin, heading }: Pick<ParkingLayout, 'origin' | 'heading'>) {
  const c = Math.cos(heading), s = Math.sin(heading);
  return {
    world: (x: number, z: number) => ({ x: origin.x + x * c - z * s, z: origin.z + x * s + z * c }),
    local: (p: Point) => ({ x: (p.x - origin.x) * c + (p.z - origin.z) * s,
      z: (p.z - origin.z) * c - (p.x - origin.x) * s }),
  };
}

const rightAngle = Math.PI / 2;
export const turnRadius = 7.6;

function layout(road: Road, lot: Lot): ParkingLayout | undefined {
  const { width, depth, side, offset } = lot;
  if (lot.parking === 'none') return;
  const kind = lot.parking ?? (['parallel', 'angled', 'double', 'single'] as const)
    .find(k => width >= parkingSize[k][0] && depth >= parkingSize[k][1]);
  if (!kind || width < parkingSize[kind][0] || depth < parkingSize[kind][1]) return;
  const sign = road.axis === 'x' ? side : -side;
  const centre = streetPoint(road, offset, 0);
  const extra = roadAsphalt(road)-4;
  const origin = streetPoint(road, offset, side*extra);
  const normal = streetPoint(road, offset, side);
  const heading = road.path ? Math.atan2(centre.x - normal.x, normal.z - centre.z) :
    road.axis === 'x' ? (sign === 1 ? 0 : Math.PI) : sign * rightAngle;
  const { local, world } = parkingFrame({ origin, heading });
  const { footprint } = lotGeometry(road, lot);
  const front = Math.min(...corners(footprint).map(p => local(p).z));
  const half = width / 2;
  function box(a: number, b: number, c: number, d: number) {
    return polygon([world(a, b), world(c, b), world(c, d), world(a, d)]);
  }
  const shared = kind === 'angled' || kind === 'parallel';
  const throat = shared ? -half + 6 : kind === 'double' ? -4.3 : -.85;
  const aisle = front + 12;
  const entrance = half - 1.9, door = front + (shared ? 29 : 13);
  const back = front + depth - 1;
  const left = -half + .8, right = half - .65;
  // Put the placeholder building behind the parking. Its separate pedestrian
  // path, threshold and real open doorway move together in the same frame.
  const foot = (along: number, across: number) => {
    const station = roadStation(road, world(along, -extra));
    return streetPoint(road, station, side * (across+extra));
  };
  const walk = polygon([world(entrance - 1, door), foot(entrance - 1, halfStreet),
    foot(entrance + 1, halfStreet), world(entrance + 1, door)]);
  const walls = [box(left, door, left + .04, back), box(right - .04, door, right, back),
    box(left, back - .04, right, back), box(left, door, entrance - 1, door + .04),
    box(entrance + 1, door, right, door + .04)];
  const last = throat + (kind === 'double' ? 6.5 : 0);
  const drive = polygon([world(throat - 4.14, front + 4), foot(throat - 4.14, laneWidth),
    foot(last + 4.13, laneWidth), world(last + 4.13, front + 4)]);
  const frontage = { footprint, walls, walk, drive, pad: box(left, door, right, back),
    threshold: box(entrance - 1, door - .18, entrance + 1, door + .18),
    access: world(entrance, front + 2), door: world(entrance, door) };
  const pavement = [drive, shared ? box(-half + .25, front, entrance - 1, door - .5) :
    box(throat - 4.14, front, last + 4.13, door - .5)];
  const bays: Bay[] = [];
  function bay(x: number, z: number, angle: number) {
    const sin = Math.sin(angle), cos = Math.cos(angle);
    const corner = (u: number, v: number) => world(x + u * cos - v * sin, z + u * sin + v * cos);
    const area = polygon([corner(-5.6, -1.65), corner(5.6, -1.65), corner(5.6, 1.65), corner(-5.6, 1.65)]);
    bays.push({ id: bays.length + 1, x, z, heading: angle, area });
  }
  if (!shared) {
    bay(throat, front + 6.5, rightAngle);
    if (kind === 'double') bay(last, front + 6.5, rightAngle);
  } else if (kind === 'angled') {
    for (let x = throat + 19; x <= entrance - 6; x += 7) bay(x, aisle + 9, Math.PI / 3);
  } else {
    for (let x = throat + 24; x < entrance - 7; x += 19) bay(x, aisle + 5, 0);
  }
  return { lot: lot.id, kind, frontage, pavement, bays, origin, heading, throat, front, aisle, sign, road: road.id };
}

// Compute the same geometry in the browser and both simulation compilers.
// The opt-in test leaves the authored map and older replay geometry intact.
export function parkingLayouts(map: IslandMap, network = compileNetwork(map.roads)) {
  const roads = new Map(map.roads.map(r => [r.id, r]));
  const footprints = map.lots.map(l => lotGeometry(roads.get(l.road)!, l).footprint);
  const layouts = new Map<number, ParkingLayout>();
  const access: Rect[] = [];
  for (const [i, lot] of map.lots.entries()) {
    const road = roads.get(lot.road)!;
    const site = layout(road, lot);
    if (!site) continue;
    const { drive, walk } = site.frontage;
    if (!drive || network.crossings.some(c => overlaps(c.area, drive, .1)) ||
        network.junctions.some(j => overlaps(j.footprint, drive)) ||
        network.cornerTiles.some(c => overlaps(c, drive)) ||
        [drive, walk].some(p => footprints.some((other, j) => i !== j && overlaps(p, other)) ||
          access.some(other => overlaps(p, other)))) continue;
    layouts.set(lot.id, site);
    access.push(drive, walk);
  }
  return layouts;
}

export function parkingLabMap(): IslandMap {
  const lots: Lot[] = [];
  const roads: Road[] = [{ id: 1, axis: 'x', x: 0, z: 0, length: 700, crossing: 0,
    crossings: [-275, -137, 0, 137, 275] }];
  for (const side of [1, -1] as const) {
    for (const [offset, width, depth] of [[-305, 14, 23], [-216, 82, 42], [-166, 12, 24],
      [-84, 56, 40], [-29, 24, 24], [30, 14, 23], [84, 58, 42], [167, 18, 26],
      [222, 76, 42], [305, 24, 28]]) {
      lots.push({ id: lots.length + 1, road: 1, side, offset: side * offset, width, depth, driveway: true });
    }
  }
  return { version: 1, roads, lots };
}
