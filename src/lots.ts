import { extent, overlaps, polygon } from './geometry.js';
import { crossingWidth, halfStreet, laneWidth, roadSections, pavementPoint, type compileNetwork, type Road } from './network.js';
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
}

// Return the actual pavement edge along the frontage, including intermediate
// vertices. A normal offset along a bend changes both world coordinates, so
// sampling a road station directly at the lot's X or Z would leave gaps.
function edge(road: Road, side: Lot['side'], radius: number) {
  const axis = road.axis, cross = axis === 'x' ? 'z' : 'x';
  const points = [pavementPoint(road, -road.length / 2, side * radius)];
  for (const section of roadSections(road, -radius, radius)) {
    // strip() orders the far end of the negative and positive edges at 1 and 2.
    const end = (axis === 'x' ? section.maxX : section.maxZ) - road[axis];
    points.push(section.outline?.[side === 1 ? 2 : 1] ?? pavementPoint(road, end, side * radius));
  }

  function at(u: number) {
    const i = points.findIndex(p => p[axis] >= u);
    if (i < 1) return { ...points[i === 0 ? 0 : points.length - 1], [axis]: u };
    const a = points[i - 1], b = points[i];
    const t = (u - a[axis]) / (b[axis] - a[axis]);
    const v = a[cross] + t * (b[cross] - a[cross]);
    return axis === 'x' ? { x: u, z: v } : { x: v, z: u };
  }
  return (a: number, b: number) => [at(a), ...points.filter(p => p[axis] > a && p[axis] < b), at(b)];
}

export function lotGeometry(road: Road, lot: Lot) {
  const { side, width, depth } = lot;
  const centre = road[road.axis] + lot.offset, a = centre - width / 2, b = centre + width / 2;
  const cross = road.axis === 'x' ? 'z' : 'x';
  const sidewalk = edge(road, side, halfStreet);
  const front = Math.max(...sidewalk(a, b).map(p => side * p[cross])) + (lot.setback ?? 0);
  const door = front + Math.min(5, depth * .4);
  const point = (along: number, out: number): Point => road.axis === 'x'
    ? { x: along, z: side * out } : { x: side * out, z: along };

  // Keep the whole lot rectangular. Only the street ends of the connectors
  // follow the bend. Their opposite ends meet the front of the building pad.
  function connector(left: number, right: number, boundary: typeof sidewalk) {
    const rim = boundary(left, right);
    const ends = [point(left, door), point(right, door)];
    if (rim.every(p => p[cross] === rim[0][cross])) return extent([...ends, ...rim]);
    return polygon([ends[0], ...rim, ends[1]]);
  }

  // Share narrow frontages while keeping the pedestrian entrance separate.
  const driveWidth = Math.min(3.5, width - 3);
  const pathWidth = lot.driveway ? Math.min(3, width - driveWidth - 1.5) : 3;
  const margin = Math.min(4, width / 4);
  const inset = lot.driveway ? Math.min(margin, (width - driveWidth - pathWidth - .5) / 2) : margin;
  const right = b - inset;
  const left = right - driveWidth;
  const entrance = lot.driveway ? Math.min(centre, left - .25 - pathWidth / 2) : centre;
  return {
    footprint: extent([point(a, front), point(b, front + depth)]),
    pad: extent([point(a + inset, door), point(b - inset, front + depth - Math.min(4, depth / 4))]),
    access: point(entrance, Math.min(front + 3, door - .8)),
    walk: connector(entrance - pathWidth / 2, entrance + pathWidth / 2, sidewalk),
    drive: lot.driveway ? connector(left, right, edge(road, side, laneWidth)) : undefined,
  };
}

// A connector can span several tiles and its kerb edge can be concave.
// Split it at those seams before applying the convex polygon fit test.
function sections(path: Rect, axis: Road['axis']) {
  const rim = path.outline;
  if (!rim || rim.length === 4) return [path];
  const pieces: Rect[] = [];
  const end = (p: Point) => ({ ...rim[0], [axis]: p[axis] });
  for (let i = 2; i < rim.length - 1; i++) {
    pieces.push(polygon([end(rim[i - 1]), rim[i - 1], rim[i], end(rim[i])]));
  }
  return pieces;
}

export function validateLots(roads: Road[], lots: Lot[], bounds: Rect, network: ReturnType<typeof compileNetwork>) {
  const streets = roads.map(r => ({ id: r.id, tiles: roadSections(r, -halfStreet, halfStreet) }));
  const occupied: Rect[] = [];
  for (const lot of lots) {
    const road = roads.find(r => r.id === lot.road);
    if (!road) throw new Error('Each lot needs a street.');
    const { footprint, walk, drive } = lotGeometry(road, lot);
    const pieces = [footprint];
    // A parcel may extend past a dead end if its entrances still connect.
    const axis = road.axis;
    for (const path of drive ? [walk, drive] : [walk]) {
      const lo = axis === 'x' ? path.minX : path.minZ, hi = axis === 'x' ? path.maxX : path.maxZ;
      if (lo < road[axis] - road.length / 2 || hi > road[axis] + road.length / 2) {
        throw new Error('Keep the walkway and driveway on the street frontage.');
      }
      pieces.push(...sections(path, axis));
      if (path !== drive) continue;
      // Sharing the kerb line with a crossing is a conflict even when
      // the driveway and asphalt have no overlapping area.
      const kerb = (u: number) => pavementPoint(road, u, lot.side * laneWidth)[axis];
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
        throw new Error('Lot or access path overlaps a street, sidewalk or junction.');
      }
      if (occupied.some(box => overlaps(p, box))) throw new Error('Lot or access path overlaps another lot or its access.');
    }
    occupied.push(...pieces);
  }
}
