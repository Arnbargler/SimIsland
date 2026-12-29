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

export const laneWidth = 4;
export const sidewalkWidth = 6;
export const crossingWidth = 12;
export const halfStreet = laneWidth + sidewalkWidth;

export function streetPoint(road: Road, along: number, across: number): Point {
  return road.axis === 'x' ? { x: road.x + along, z: road.z + across }
    : { x: road.x + across, z: road.z + along };
}

export function strip(road: Road, start: number, end: number, near: number, far: number): Rect {
  const a = streetPoint(road, start, near), b = streetPoint(road, end, far);
  return { minX: Math.min(a.x, b.x), minZ: Math.min(a.z, b.z),
    maxX: Math.max(a.x, b.x), maxZ: Math.max(a.z, b.z) };
}

function marking(road: Road, offset: number) {
  const start = offset - crossingWidth / 2, end = offset + crossingWidth / 2;
  const w = laneWidth;
  return {
    area: strip(road, start, end, -w, w),
    stripes: Array.from({ length: w }, (_, i) => strip(road, start, end, 2 * i - w + .45, 2 * i - w + 1.55)),
  };
}

// Standalone placement geometry, including the requested mid-block crossing.
// A connected map uses compileNetwork to resolve crossings at junctions.
export function roadGeometry(road: Road) {
  const l = road.length / 2, w = laneWidth;
  const half = crossingWidth / 2;
  return {
    surface: strip(road, -l, l, -w, w),
    footprint: strip(road, -l, l, -halfStreet, halfStreet),
    crossing: strip(road, road.crossing - half, road.crossing + half, -w, w),
  };
}

export function overlaps(a: Rect, b: Rect, gap = 0) {
  return a.minX < b.maxX + gap && b.minX < a.maxX + gap &&
    a.minZ < b.maxZ + gap && b.minZ < a.maxZ + gap;
}

const clearance = 10;
const arm = halfStreet + crossingWidth;

interface Junction extends Point {
  id: string;
  kind: 'corner' | 'T' | 'four-way';
  horizontal: number;
  vertical: number;
  footprint: Rect;
}

function square(p: Point, r: number): Rect {
  return { minX: p.x - r, maxX: p.x + r, minZ: p.z - r, maxZ: p.z + r };
}

// Each pair of perpendicular centrelines can meet once. The sign and
// distance along each road determine which arms actually exist.
export function junctionsFor(roads: Road[]) {
  const junctions: Junction[] = [];
  for (let i = 0; i < roads.length; i++) {
    const a = roads[i];
    for (const b of roads.slice(i + 1)) {
      const [h, v] = a.axis === 'x' ? [a, b] : [b, a];
      const dx = h.length / 2 - Math.abs(v.x - h.x);
      const dz = v.length / 2 - Math.abs(h.z - v.z);
      if (a.axis === b.axis || dx < 0 || dz < 0) {
        if (overlaps(roadGeometry(a).footprint, roadGeometry(b).footprint, 12)) {
          throw new Error('Join perpendicular centrelines or leave 12 m between street footprints.');
        }
        continue;
      }
      if ((dx > 0 && dx < arm + clearance) || (dz > 0 && dz < arm + clearance)) {
        throw new Error('Snap to the junction or extend the street at least 32 m beyond it.');
      }
      const p = { x: v.x, z: h.z };
      if (junctions.some(j => (j.horizontal === h.id && Math.abs(j.x - p.x) < 2 * arm + clearance) ||
                              (j.vertical === v.id && Math.abs(j.z - p.z) < 2 * arm + clearance))) {
        throw new Error('Leave at least 54 m between junction centres for the crossings.');
      }
      junctions.push({ ...p, id: 'join-' + h.id + '-' + v.id, horizontal: h.id, vertical: v.id,
        kind: dx > 0 && dz > 0 ? 'four-way' : dx > 0 || dz > 0 ? 'T' : 'corner', footprint: square(p, halfStreet) });
    }
  }
  return junctions;
}

export interface StreetLink {
  road: number;
  from: string;
  to: string;
  start: number;
  end: number;
}

export interface StreetPassages {
  road: Road;
  offsets: number[];
  openStart: boolean;
  openEnd: boolean;
}

interface Crossing {
  road: number;
  offset: number;
  automatic: boolean;
  area: Rect;
  stripes: Rect[];
}

// Keep placement files small. Rebuild the links, pavements, markings and
// swept collision rectangles together, in the same order on server and client.
export function compileNetwork(input: Road[]) {
  const roads = [...input].sort((a, b) => a.id - b.id);
  const junctions = junctionsFor(roads);
  const links: StreetLink[] = [], passages: StreetPassages[] = [], crossings: Crossing[] = [];
  const surfaces: Rect[] = [], sidewalks: Rect[] = [], barriers: Rect[] = [], kerbs: Rect[] = [], dashes: Rect[] = [];
  const w = laneWidth, h = halfStreet;

  for (const road of roads) {
    const l = road.length / 2;
    const cuts = junctions.filter(j => (road.axis === 'x' ? j.horizontal : j.vertical) === road.id)
      .map(j => ({ at: j[road.axis] - road[road.axis], id: j.id, joined: true }))
      .sort((a, b) => a.at - b.at);
    const openStart = cuts[0]?.at !== -l, openEnd = cuts.at(-1)?.at !== l;
    if (openStart) cuts.unshift({ at: -l, id: 'start-' + road.id, joined: false });
    if (openEnd) cuts.push({ at: l, id: 'end-' + road.id, joined: false });
    const offsets: number[] = [];
    passages.push({ road, offsets, openStart, openEnd });

    function solid(a: number, b: number) {
      barriers.push(strip(road, a, b, -w, w));
      kerbs.push(strip(road, a, b, -w, -w + .2), strip(road, a, b, w - .2, w));
      for (let u = a + 1; u + 3 <= b; u += 6) dashes.push(strip(road, u, u + 3, -.13, .13));
    }

    for (let i = 1; i < cuts.length; i++) {
      const left = cuts[i - 1], right = cuts[i];
      links.push({ road: road.id, from: left.id, to: right.id, start: left.at, end: right.at });
      const a = left.at + (left.joined ? h : 0), b = right.at - (right.joined ? h : 0);
      sidewalks.push(strip(road, a, b, -h, -w), strip(road, a, b, w, h));
      let cursor = left.at + (left.joined ? w : 0);
      const finish = right.at - (right.joined ? w : 0);
      surfaces.push(strip(road, cursor, finish, -w, w));
      function mark(offset: number, automatic: boolean) {
        solid(cursor, offset - crossingWidth / 2);
        offsets.push(offset);
        crossings.push({ road: road.id, offset, automatic, ...marking(road, offset) });
        cursor = offset + crossingWidth / 2;
      }
      if (left.joined) mark(a + crossingWidth / 2, true);
      // Retain the authored offset in the file. When a junction consumes its
      // space, removing that junction restores the original crossing.
      const margin = clearance + crossingWidth / 2;
      if (road.crossing >= cursor + margin &&
          road.crossing <= b - (right.joined ? crossingWidth : 0) - margin) mark(road.crossing, false);
      if (right.joined) mark(b - crossingWidth / 2, true);
      solid(cursor, finish);
    }
  }

  for (const j of junctions) {
    const core = square(j, w);
    barriers.push(core);
    surfaces.push(core);
    // Four pavement corners plus a continuous sidewalk on every closed
    // side of a T or bend. No pavement or lane lines through the asphalt.
    for (const [minX, maxX] of [[j.x - h, j.x - w], [j.x + w, j.x + h]]) {
      for (const [minZ, maxZ] of [[j.z - h, j.z - w], [j.z + w, j.z + h]]) {
        sidewalks.push({ minX, maxX, minZ, maxZ });
      }
    }
    for (const road of roads) {
      if (road.id !== j.horizontal && road.id !== j.vertical) continue;
      const at = j[road.axis] - road[road.axis];
      if (at === -road.length / 2) sidewalks.push(strip(road, at - h, at - w, -w, w));
      if (at === road.length / 2) sidewalks.push(strip(road, at + w, at + h, -w, w));
    }
  }
  return { junctions, links, passages, surfaces, sidewalks, barriers, crossings, kerbs, dashes };
}
