import { extent, overlaps, polygon } from './geometry.js';
import { crossingWidth, roadHalf, roadAsphalt, roadSections, pavementPoint, streetPoint, type compileNetwork, type Road } from './network.js';
import type { ParkingKind } from './parkingLayout.js';
import type { Point, Rect } from './world.js';

export interface Lot {
  id: number;
  road: number;
  side: 1 | -1;
  offset: number;
  width: number;
  depth: number;
  setback?: number; // additional clearance beyond the nearest flush placement
  driveway?: boolean;
  parking?: ParkingKind | 'none'; // Omitted lots use the size-based layout in parking mode.
}

// Use the road tangent at the entrance as the lot's local X axis.
// Original maps have axis-aligned lots even along a bowed street.
function frontage(road: Road, offset: number) {
  if (!road.path) {
    const horizontal = road.axis === 'x';
    return {
      centre: road[road.axis] + offset,
      local: (p: Point) => horizontal ? p : { x: p.z, z: p.x },
      world: (x: number, z: number) => horizontal ? { x, z } : { x: z, z: x },
    };
  }
  const origin = streetPoint(road, offset, 0), right = streetPoint(road, offset, 1);
  const nx = right.x - origin.x, nz = right.z - origin.z;
  return {
    centre: 0,
    local(p: Point) {
      const x = p.x - origin.x, z = p.z - origin.z;
      return { x: x * nz - z * nx, z: x * nx + z * nz };
    },
    world: (x: number, z: number) => ({ x: origin.x + x * nz + z * nx, z: origin.z - x * nx + z * nz }),
  };
}

// Project the actual pavement edge into frontage coordinates. Keep each
// intermediate vertex so a connector meets the drawn tiles exactly.
function edge(road: Road, side: Lot['side'], radius: number, local: (p: Point) => Point) {
  const points = [local(pavementPoint(road, -road.length / 2, side * radius))];
  for (const section of roadSections(road, -radius, radius)) {
    // strip() orders the ends of the negative and positive edges at 1 and 2.
    const end = (road.axis === 'x' ? section.maxX : section.maxZ) - road[road.axis];
    points.push(local(section.outline?.[side === 1 ? 2 : 1] ?? pavementPoint(road, end, side * radius)));
  }
  // The far end of an arc over 90° can fold back behind the near kerb.
  // Only the side facing this entrance is eligible to receive a connector.
  let first = 0, last = points.length - 1;
  while (first < last && points[first + 1].x <= points[first].x) first++;
  while (last > first && points[last - 1].x >= points[last].x) last--;
  const rim = points.slice(first, last + 1);
  function at(x: number) {
    const i = rim.findIndex(p => p.x >= x);
    if (i < 1) return { x, z: (i === 0 ? points[first] : points[last]).z };
    const a = rim[i - 1], b = rim[i];
    const t = (x - a.x) / (b.x - a.x);
    return { x, z: a.z + t * (b.z - a.z) };
  }
  return (a: number, b: number, entrance = false) => {
    if (entrance && (a < points[first].x - 1e-8 || b > points[last].x + 1e-8)) {
      throw new Error('Keep the walkway and driveway on the road frontage.');
    }
    return [at(a), ...rim.filter(p => p.x > a && p.x < b), at(b)];
  };
}

export function lotGeometry(road: Road, lot: Lot) {
  const { side, width, depth } = lot;
  const { centre, local, world } = frontage(road, lot.offset);
  const a = centre - width / 2, b = centre + width / 2;
  const sidewalk = edge(road, side, roadHalf(road), local);
  const front = Math.max(...sidewalk(a, b).map(p => side * p.z)) + (lot.setback ?? 0);
  const door = front + Math.min(5, depth * .4);
  const point = (along: number, out: number) => world(along, side * out);
  function box(left: number, near: number, right: number, far: number) {
    if (!road.path) return extent([point(left, near), point(right, far)]);
    return polygon([point(left, near), point(right, near), point(right, far), point(left, far)]);
  }

  // Only the road ends of the connectors follow the bend. Their opposite
  // ends meet the front of the building pad.
  function connector(left: number, right: number, boundary: typeof sidewalk) {
    const rim = boundary(left, right, !!road.path);
    const ends = [point(left, door), point(right, door)];
    const path = [ends[0], ...rim.map(p => world(p.x, p.z)), ends[1]];
    if (!road.path && rim.every(p => p.z === rim[0].z)) return extent(path);
    return polygon(path);
  }

  // Share narrow frontages while keeping the pedestrian entrance separate.
  const driveWidth = Math.min(3.5, width - 3);
  const pathWidth = lot.driveway ? Math.min(3, width - driveWidth - 1.5) : 3;
  const margin = Math.min(4, width / 4);
  const inset = lot.driveway ? Math.min(margin, (width - driveWidth - pathWidth - .5) / 2) : margin;
  const right = b - inset;
  const left = right - driveWidth;
  const entrance = lot.driveway ? Math.min(centre, left - .25 - pathWidth / 2) : centre;
  const back = front + depth - Math.min(4, depth / 4);
  const west = a + inset, east = b - inset;
  // Only the building perimeter is solid. Leave an actual opening across
  // the threshold, with no collision edges along the outside walkway.
  const walls = [
    box(west, door, west + .04, back), box(east - .04, door, east, back),
    box(west, back - .04, east, back),
  ];
  if (entrance - pathWidth / 2 > west + 1e-8) walls.push(box(west, door, entrance - pathWidth / 2, door + .04));
  if (entrance + pathWidth / 2 < east - 1e-8) walls.push(box(entrance + pathWidth / 2, door, east, door + .04));
  return {
    walls,
    footprint: box(a, front, b, front + depth),
    pad: box(west, door, east, back),
    door: point(entrance, door),
    threshold: box(entrance - pathWidth / 2, door - .18, entrance + pathWidth / 2, door + .18),
    access: point(entrance, Math.min(front + 3, door - .8)),
    walk: connector(entrance - pathWidth / 2, entrance + pathWidth / 2, sidewalk),
    drive: lot.driveway ? connector(left, right, edge(road, side, roadAsphalt(road), local)) : undefined,
  };
}

// A connector can span several tiles and its kerb edge can be concave.
// Split it at those seams before applying the convex polygon fit test.
export function sections(path: Rect) {
  const rim = path.outline;
  if (!rim || rim.length === 4) return [path];
  const pieces: Rect[] = [];
  const a = rim[0], b = rim[rim.length - 1];
  const dx = b.x - a.x, dz = b.z - a.z;
  function end(p: Point) {
    const t = ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz);
    return { x: a.x + t * dx, z: a.z + t * dz };
  }
  for (let i = 2; i < rim.length - 1; i++) {
    pieces.push(polygon([end(rim[i - 1]), rim[i - 1], rim[i], end(rim[i])]));
  }
  return pieces;
}

export function validateLots(roads: Road[], lots: Lot[], bounds: Rect, network: ReturnType<typeof compileNetwork>) {
  if (!lots.length) return;
  const streets = roads.map(r => ({ id: r.id, tiles: roadSections(r, -roadHalf(r), roadHalf(r)) }));
  const occupied: Rect[] = [];
  for (const lot of lots) {
    const road = roads.find(r => r.id === lot.road);
    if (!road) throw new Error('Each lot needs a road.');
    const { footprint, walk, drive } = lotGeometry(road, lot);
    const pieces = [footprint];
    const own = streets.find(s => s.id === road.id)!;
    if (road.path && own.tiles.some(tile => overlaps(footprint, tile))) {
      throw new Error('Lot overlaps the bend. Reduce its size or move it along the road.');
    }
    // A parcel may extend past a dead end if its entrances still connect.
    const axis = road.axis;
    for (const path of drive ? [walk, drive] : [walk]) {
      const segments = sections(path);
      pieces.push(...segments);
      if (road.path) {
        // A deep setback on the inside of a curve may reach the far side
        // of the same road. A driveway can enter its sidewalk but no farther.
        const tiles = path === drive ? roadSections(road, -roadAsphalt(road), roadAsphalt(road)) : own.tiles;
        if (tiles.some(tile => segments.some(s => overlaps(s, tile)))) {
          throw new Error('The access path cuts across the bend.');
        }
        if (path === drive) for (const c of network.crossings) {
          if (c.road !== road.id) continue;
          const crossing = roadSections(road, -roadAsphalt(road), roadAsphalt(road),
            c.offset - crossingWidth / 2, c.offset + crossingWidth / 2);
          if (crossing.some(tile => segments.some(s => overlaps(s, tile, 1e-7)))) {
            throw new Error('Keep driveways clear of crossings.');
          }
        }
        continue;
      }
      const lo = axis === 'x' ? path.minX : path.minZ, hi = axis === 'x' ? path.maxX : path.maxZ;
      if (lo < road[axis] - road.length / 2 || hi > road[axis] + road.length / 2) {
        throw new Error('Keep the walkway and driveway on the road frontage.');
      }
      if (path !== drive) continue;
      // Sharing the kerb line with a crossing is a conflict even when
      // the driveway and asphalt have no overlapping area.
      const kerb = (u: number) => pavementPoint(road, u, lot.side * roadAsphalt(road))[axis];
      for (const c of network.crossings) {
        if (c.road !== road.id) continue;
        if (lo < kerb(c.offset + crossingWidth / 2) && hi > kerb(c.offset - crossingWidth / 2)) {
          throw new Error('Keep driveways clear of crossings.');
        }
      }
    }
    for (const p of pieces) {
      if (p.minX < bounds.minX || p.maxX > bounds.maxX || p.minZ < bounds.minZ || p.maxZ > bounds.maxZ) {
        throw new Error('Keep lots and their access paths inside the island.');
      }
      if (network.junctions.some(j => overlaps(p, j.footprint)) || network.cornerTiles.some(c => overlaps(p, c)) ||
          streets.some(s => s.id !== road.id && s.tiles.some(tile => overlaps(p, tile)))) {
        throw new Error('Lot or access path overlaps a road, sidewalk or junction.');
      }
      if (occupied.some(box => overlaps(p, box))) throw new Error('Lot or access path overlaps another lot or its access.');
    }
    occupied.push(...pieces);
  }
}

// True rectangular insets for the renderer. A negative amount gives
// pedestrian routing guides outside each corner of a rotated building.
export function insetLot(box: Rect, amount: number): Rect {
  const ring = box.outline;
  if (!ring) return { minX: box.minX + amount, maxX: box.maxX - amount,
    minZ: box.minZ + amount, maxZ: box.maxZ - amount };
  return polygon(ring.map((point, i) => {
    let { x, z } = point;
    for (const other of [ring[(i + 1) % 4], ring[(i + 3) % 4]]) {
      const dx = other.x - point.x, dz = other.z - point.z;
      const scale = amount / Math.hypot(dx, dz);
      x += dx * scale;
      z += dz * scale;
    }
    return { x, z };
  }));
}
