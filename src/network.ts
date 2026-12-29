import type { Point, Rect } from './world.js';
import { corners, extent, overlaps, polygon } from './geometry.js';
export { corners, overlaps } from './geometry.js';

// Map files contain placements in metres. Both the browser and the server
// derive all surfaces from these definitions, including after a rotation.
export interface Road {
  id: number;
  x: number;
  z: number;
  axis: 'x' | 'z';
  length: number;
  bend?: number; // signed displacement at midspan, in metres
  crossing: number; // signed distance from the centre along the street
}

// Widths are simulation design values. Only the two-lane profile is in
// service until multi-lane movements have their own clearance tests.
export const streetProfiles = [
  { lanes: 2, laneWidth: 4, sidewalk: 3, enabled: true },
  { lanes: 4, laneWidth: 4, sidewalk: 3, enabled: false },
] as const;
export const laneWidth = streetProfiles[0].laneWidth;
export const sidewalkWidth = streetProfiles[0].sidewalk;
export const crossingWidth = 12;
export const halfStreet = laneWidth + sidewalkWidth;

// The turning kerb has its own radius. Pavement follows the same bend
// with a constant width, independent of how much room a turn needs.
export const cornerRadius = 9;
export const junctionReach = laneWidth + cornerRadius;
const straightEnd = 32;
const minRadius = 30;

export function maxBend(length: number, radius = minRadius) {
  const run = Math.max(0, length - 2 * straightEnd);
  return Math.floor(Math.min(80, run / 4, run * run / (2 * Math.PI ** 2 * Math.max(radius, minRadius))));
}

// The control value is the lateral rise of a cosine arch. A flat tangent
// at each end leaves room for a perpendicular junction and stop line.
// Along is a station on the chord. Across is measured along its local normal.
export function streetPoint(road: Road, along: number, across: number): Point {
  const run = road.length - 2 * straightEnd;
  if (road.bend && Math.abs(along) < run / 2) {
    const angle = 2 * Math.PI * along / run;
    const slope = -road.bend * Math.PI / run * Math.sin(angle);
    const normal = across / Math.hypot(1, slope);
    along -= slope * normal;
    across = road.bend * (1 + Math.cos(angle)) / 2 + normal;
  }
  return road.axis === 'x' ? { x: road.x + along, z: road.z + across }
    : { x: road.x + across, z: road.z + along };
}

// Fixed stations keep the kerb and every attached lot still when a
// crossing moves. Clip intermediate stripe ends against those same edges.
const spacing = 3;
export function pavementPoint(road: Road, station: number, across: number): Point {
  const limit = road.length / 2 - straightEnd;
  if (!road.bend || Math.abs(station) >= limit || station % spacing === 0) return streetPoint(road, station, across);
  const low = Math.max(-limit, Math.floor(station / spacing) * spacing);
  const high = Math.min(limit, Math.ceil(station / spacing) * spacing);
  const a = streetPoint(road, low, across), b = streetPoint(road, high, across);
  const t = (station - low) / (high - low);
  return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
}

export function strip(road: Road, start: number, end: number, near: number, far: number): Rect {
  const a = pavementPoint(road, start, near), b = pavementPoint(road, end, far);
  if (road.bend && start < road.length / 2 - straightEnd && end > straightEnd - road.length / 2) {
    return polygon([a, pavementPoint(road, end, near), b, pavementPoint(road, start, far)]);
  }
  return { minX: Math.min(a.x, b.x), minZ: Math.min(a.z, b.z),
    maxX: Math.max(a.x, b.x), maxZ: Math.max(a.z, b.z) };
}

export function roadSections(road: Road, near: number, far: number,
                             start = -road.length / 2, end = road.length / 2) {
  if (!road.bend) return [strip(road, start, end, near, far)];
  const limit = road.length / 2 - straightEnd;
  const cuts = [start];
  if (start < -limit && end > -limit) cuts.push(-limit);
  const first = Math.floor(Math.max(start, -limit) / spacing) + 1;
  for (let u = first * spacing; u < Math.min(limit, end); u += spacing) cuts.push(u);
  if (start < limit && end > limit) cuts.push(limit);
  cuts.push(end);
  return cuts.slice(1).map((at, i) => strip(road, cuts[i], at, near, far));
}

function marking(road: Road, offset: number) {
  const start = offset - crossingWidth / 2, end = offset + crossingWidth / 2;
  const w = laneWidth;
  return {
    area: extent(roadSections(road, -w, w, start, end).flatMap(corners)),
    stripes: Array.from({ length: w }, (_, i) => roadSections(road, 2 * i - w + .45, 2 * i - w + 1.55, start, end)).flat(),
  };
}

// Standalone placement geometry, including the requested mid-block crossing.
// A connected map uses compileNetwork to resolve crossings at junctions.
export function roadGeometry(road: Road) {
  const w = laneWidth;
  const half = crossingWidth / 2;
  return {
    surface: extent(roadSections(road, -w, w).flatMap(corners)),
    footprint: extent(roadSections(road, -halfStreet, halfStreet).flatMap(corners)),
    crossing: extent(roadSections(road, -w, w, road.crossing - half, road.crossing + half).flatMap(corners)),
  };
}

const clearance = 10;
const arm = junctionReach + crossingWidth;
export const stopDistance = arm + 1;
export const minimumArm = arm + clearance;
export const minimumJunctionSpacing = 2 * arm + clearance;
export const streetClearance = 12;

interface Junction extends Point {
  id: string;
  kind: 'corner' | 'T' | 'four-way';
  horizontal: number;
  vertical: number;
  footprint: Rect;
}

interface Continuation extends Point {
  id: string;
  before: number;
  after: number;
}

function square(p: Point, r: number): Rect {
  return { minX: p.x - r, maxX: p.x + r, minZ: p.z - r, maxZ: p.z + r };
}

// Each pair of perpendicular centrelines can meet once. The sign and
// distance along each road determine which arms actually exist.
function connectionsFor(roads: Road[]) {
  const junctions: Junction[] = [];
  const continuations: Continuation[] = [];
  const footprints = roads.map(road => roadSections(road, -halfStreet, halfStreet));
  for (let i = 0; i < roads.length; i++) {
    const a = roads[i];
    for (let k = i + 1; k < roads.length; k++) {
      const b = roads[k];
      if (a.axis === b.axis) {
        const axis = a.axis, across = axis === 'x' ? 'z' : 'x';
        const [before, after] = a[axis] < b[axis] ? [a, b] : [b, a];
        // Ends are straight for 32 m even on a curve. Only an exact shared
        // end face can carry the lanes and both sidewalks across unchanged.
        if (a[across] === b[across] && before[axis] + before.length / 2 === after[axis] - after.length / 2) {
          continuations.push({ ...streetPoint(before, before.length / 2, 0),
            id: 'continue-' + before.id + '-' + after.id, before: before.id, after: after.id });
          continue;
        }
      }
      const [h, v] = a.axis === 'x' ? [a, b] : [b, a];
      const dx = h.length / 2 - Math.abs(v.x - h.x);
      const dz = v.length / 2 - Math.abs(h.z - v.z);
      if (a.axis === b.axis || dx < 0 || dz < 0) {
        if (footprints[i].some(left => footprints[k].some(right => overlaps(left, right, streetClearance)))) {
          throw new Error(`Snap the streets together or leave ${streetClearance} m between their edges.`);
        }
        continue;
      }
      if ((h.bend && dx !== 0) || (v.bend && dz !== 0)) {
        throw new Error('Join a curved street at its end. Through junctions require a straight street.');
      }
      if ((dx > 0 && dx < minimumArm) || (dz > 0 && dz < minimumArm)) {
        throw new Error('Snap to the junction or extend the street at least ' + minimumArm + ' m beyond it.');
      }
      const p = { x: v.x, z: h.z };
      if (junctions.some(j => (j.horizontal === h.id && Math.abs(j.x - p.x) < minimumJunctionSpacing) ||
                              (j.vertical === v.id && Math.abs(j.z - p.z) < minimumJunctionSpacing))) {
        throw new Error('Leave at least ' + minimumJunctionSpacing + ' m between junction centres for the crossings.');
      }
      junctions.push({ ...p, id: 'join-' + h.id + '-' + v.id, horizontal: h.id, vertical: v.id,
        kind: dx > 0 && dz > 0 ? 'four-way' : dx > 0 || dz > 0 ? 'T' : 'corner', footprint: square(p, halfStreet) });
    }
  }
  return { junctions, continuations };
}

export function junctionsFor(roads: Road[]) {
  return connectionsFor(roads).junctions;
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
// swept collision tiles together, in the same order on server and client.
export function compileNetwork(input: Road[]) {
  const roads = [...input].sort((a, b) => a.id - b.id);
  const { junctions, continuations } = connectionsFor(roads);
  const links: StreetLink[] = [], passages: StreetPassages[] = [], crossings: Crossing[] = [];
  const surfaces: Rect[] = [], sidewalks: Rect[] = [], barriers: Rect[] = [], kerbs: Rect[] = [], dashes: Rect[] = [];
  const stopLines: Rect[] = [], cornerTiles: Rect[] = [];
  const guides: Point[] = [];
  const w = laneWidth, h = halfStreet, k = junctionReach;

  for (const road of roads) {
    const l = road.length / 2;
    const cuts = junctions.filter(j => (road.axis === 'x' ? j.horizontal : j.vertical) === road.id)
      .map(j => ({ at: j[road.axis] - road[road.axis], id: j.id, joined: true }))
      .sort((a, b) => a.at - b.at);
    // A continuation shares a lane node, with no junction furniture or
    // pedestrian route around the end of either segment.
    const previous = continuations.find(c => c.after === road.id);
    const following = continuations.find(c => c.before === road.id);
    const start = cuts[0]?.at !== -l, end = cuts.at(-1)?.at !== l;
    if (start) cuts.unshift({ at: -l, id: previous?.id ?? 'start-' + road.id, joined: false });
    if (end) cuts.push({ at: l, id: following?.id ?? 'end-' + road.id, joined: false });
    const offsets: number[] = [];
    passages.push({ road, offsets, openStart: start && !previous, openEnd: end && !following });

    function solid(a: number, b: number, insideJoin: boolean) {
      barriers.push(...roadSections(road, -w, w, a, b));
      if (!insideJoin) {
        kerbs.push(...roadSections(road, -w, -w + .2, a, b), ...roadSections(road, w - .2, w, a, b));
        for (let u = a + 1; u + 3 <= b; u += 6) dashes.push(strip(road, u, u + 3, -.13, .13));
      }
      if (road.bend && !insideJoin) {
        // Sparse sidewalk vertices support navigation around a long bow.
        // Collision uses the complete set of short, shared pavement tiles.
        const n = Math.ceil((b - a) / 14);
        for (let i = 0; i <= n; i++) {
          const station = a - 2.5 + (b - a + 5) * i / n;
          for (const sign of [-1, 1]) guides.push(streetPoint(road, station, sign * (w + sidewalkWidth / 2)));
        }
      }
    }

    for (let i = 1; i < cuts.length; i++) {
      const left = cuts[i - 1], right = cuts[i];
      links.push({ road: road.id, from: left.id, to: right.id, start: left.at, end: right.at });
      const a = left.at + (left.joined ? k : 0), b = right.at - (right.joined ? k : 0);
      sidewalks.push(...roadSections(road, -h, -w, a, b), ...roadSections(road, w, h, a, b));
      // Only the inbound lane has a stop bar. It leaves a metre to the stripes.
      const laneSign = road.axis === 'x' ? 1 : -1;
      const startStop = left.at + stopDistance, endStop = right.at - stopDistance;
      if (left.joined) stopLines.push(strip(road, startStop, startStop + .4,
        -laneSign * (w - .25), -laneSign * .25));
      if (right.joined) stopLines.push(strip(road, endStop - .4, endStop,
        laneSign * .25, laneSign * (w - .25)));
      let cursor = left.at + (left.joined ? w : 0);
      const finish = right.at - (right.joined ? w : 0);
      surfaces.push(...roadSections(road, -w, w, cursor, finish));
      function mark(offset: number, automatic: boolean) {
        solid(cursor, offset - crossingWidth / 2, left.joined && cursor < a);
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
      solid(cursor, finish, right.joined);
    }
  }

  for (const j of junctions) {
    const core = square(j, w);
    barriers.push(core);
    surfaces.push(core);
    const horizontal = roads.find(r => r.id === j.horizontal)!;
    const vertical = roads.find(r => r.id === j.vertical)!;
    // A missing arm needs a straight pavement. Between two real arms
    // the inner arc bounds asphalt and the second arc bounds the sidewalk.
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const point = (x: number, z: number): Point => ({ x: j.x + sx * x, z: j.z + sz * z });
      const inner = point(w, w);
      const hasX = sx * (j.x - horizontal.x) !== horizontal.length / 2;
      const hasZ = sz * (j.z - vertical.z) !== vertical.length / 2;
      if (!hasX || !hasZ) {
        sidewalks.push(extent([point(hasX ? k : h, hasZ ? k : h), inner]));
        continue;
      }
      const steps = 12;
      const arc = (i: number, r: number) => {
        const angle = i * Math.PI / (2 * steps);
        return point(k - r * Math.cos(angle), k - r * Math.sin(angle));
      };
      const outer = cornerRadius - sidewalkWidth;
      guides.push(arc(steps / 2, cornerRadius - sidewalkWidth / 2));
      for (let i = 0; i < steps; i++) {
        const a = arc(i, cornerRadius), b = arc(i + 1, cornerRadius);
        const apron = polygon([inner, a, b]);
        const path = polygon([a, b, arc(i + 1, outer), arc(i, outer)]);
        surfaces.push(apron);
        barriers.push(apron);
        sidewalks.push(path);
        cornerTiles.push(apron, path);
        kerbs.push(polygon([a, b, arc(i + 1, cornerRadius + .16), arc(i, cornerRadius + .16)]));
      }
    }
    for (const road of roads) {
      if (road.id !== j.horizontal && road.id !== j.vertical) continue;
      const at = j[road.axis] - road[road.axis];
      if (Math.abs(at) !== road.length / 2) continue;
      const side = Math.sign(at);
      sidewalks.push(strip(road, at + side * w, at + side * h, -w, w));
      const other = road === horizontal ? vertical : horizontal;
      const across = j[other.axis] - other[other.axis];
      kerbs.push(strip(road, at + side * (w - .2), at + side * w,
        across === -other.length / 2 ? -w : -k, across === other.length / 2 ? w : k));
    }
  }
  return { junctions, continuations, links, passages, surfaces, sidewalks, barriers, crossings, kerbs, dashes, stopLines, guides, cornerTiles };
}
