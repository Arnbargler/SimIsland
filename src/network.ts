import { pathConnection, pathJunction, pavePathJoin, type PathJoin } from './pathJoins.js';
import { pathMetrics, pathPoint, pathStation, type RoadPath } from './roadPath.js';
import type { Point, Rect } from './world.js';
import { corners, extent, overlaps, polygon } from './geometry.js';
export { corners, overlaps } from './geometry.js';

// Map files contain placements in metres. Both the browser and the server
// derive all surfaces from these definitions, including after a rotation.
export interface Road {
  id: number;
  lanes?: 2 | 4; // omitted = original two-lane profile
  x: number;
  z: number;
  axis: 'x' | 'z';
  length: number;
  bend?: number; // signed displacement at midspan, in metres
  crossing: number; // legacy single offset for old maps and recordings
  crossings?: number[]; // explicit stations, including an empty list for new roads
  path?: RoadPath;
}

// Widths are simulation design values. Both profiles retain 4 m lanes.
export const streetProfiles = [
  { lanes: 2, laneWidth: 4, sidewalk: 3, enabled: true },
  { lanes: 4, laneWidth: 4, sidewalk: 3, enabled: true },
] as const;
export const laneWidth = streetProfiles[0].laneWidth;
export const sidewalkWidth = streetProfiles[0].sidewalk;
export const crossingWidth = 12;
export const halfStreet = laneWidth + sidewalkWidth;
export const roadAsphalt = (road: Road) => (road.lanes ?? 2) * laneWidth / 2;
export const roadHalf = (road: Road) => roadAsphalt(road) + sidewalkWidth;
export const outerLane = (road: Road) => roadAsphalt(road) - laneWidth / 2;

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
  if (road.path) return pathPoint(road.path, along, across);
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
export function pathRoad(id: number, path: RoadPath): Road {
  const { length } = pathMetrics(path);
  if (length < 12) throw new Error('Choose road ends at least 12 m apart.');
  const centre = pathPoint(path, 0, 0);
  return { id, axis: 'x', ...centre, length, crossing: 0, crossings: [], path };
}

export function roadStation(road: Road, p: Point) {
  if (road.path) return pathStation(road.path, p);
  const l = road.length / 2;
  const at = Math.min(l, Math.max(-l, p[road.axis] - road[road.axis]));
  if (!road.bend) return at;
  // Project onto the actual chord segments, including the two straight ends.
  let station = at, best = Infinity;
  for (const tile of roadSections(road, -1, 1)) {
    const points = corners(tile);
    const a = (tile.outline ? points[0][road.axis] + points[3][road.axis] :
      2 * (road.axis === 'x' ? tile.minX : tile.minZ)) / 2 - road[road.axis];
    const b = (tile.outline ? points[1][road.axis] + points[2][road.axis] :
      2 * (road.axis === 'x' ? tile.maxX : tile.maxZ)) / 2 - road[road.axis];
    const start = streetPoint(road, a, 0), end = streetPoint(road, b, 0);
    const dx = end.x - start.x, dz = end.z - start.z;
    const t = Math.max(0, Math.min(1, ((p.x - start.x) * dx + (p.z - start.z) * dz) / (dx * dx + dz * dz)));
    const d = Math.hypot(p.x - start.x - dx * t, p.z - start.z - dz * t);
    if (d < best) { best = d; station = a + t * (b - a); }
  }
  return station;
}

const spacing = 3;
export function divisions(road: Road) {
  return road.path?.kind === 'line' ? 1 : Math.ceil(road.length / 2);
}
export function pavementPoint(road: Road, station: number, across: number): Point {
  if (road.path) {
    const half = road.length / 2;
    if (road.path.kind === 'line' || Math.abs(station) >= half) return streetPoint(road, station, across);
    const step = road.length / divisions(road), n = (station + half) / step;
    const low = Math.floor(n) * step - half;
    const a = streetPoint(road, low, across), b = streetPoint(road, low + step, across);
    const t = n - Math.floor(n);
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
  }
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
  if (road.path || road.bend && start < road.length / 2 - straightEnd && end > straightEnd - road.length / 2) {
    return polygon([a, pavementPoint(road, end, near), b, pavementPoint(road, start, far)]);
  }
  return { minX: Math.min(a.x, b.x), minZ: Math.min(a.z, b.z),
    maxX: Math.max(a.x, b.x), maxZ: Math.max(a.z, b.z) };
}

export function roadSections(road: Road, near: number, far: number,
                             start = -road.length / 2, end = road.length / 2) {
  if (road.path) {
    const step = road.length / divisions(road);
    const tiles: Rect[] = [];
    let from = start;
    for (let i = 1; i < divisions(road); i++) {
      const at = i * step - road.length / 2;
      if (at <= start + 1e-8) continue;
      if (at >= end - 1e-8) break;
      tiles.push(strip(road, from, at, near, far));
      from = at;
    }
    tiles.push(strip(road, from, end, near, far));
    return tiles;
  }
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
  const w = roadAsphalt(road);
  const tiles = roadSections(road, -w, w, start, end);
  return {
    tiles, area: extent(tiles.flatMap(corners)),
    stripes: Array.from({ length: w }, (_, i) => roadSections(road, 2 * i - w + .45, 2 * i - w + 1.55, start, end)).flat(),
  };
}

// Standalone placement geometry, including the requested mid-block crossing.
// A connected map uses compileNetwork to resolve crossings at junctions.
export function roadGeometry(road: Road) {
  const w = roadAsphalt(road);
  const half = crossingWidth / 2;
  return {
    surface: extent(roadSections(road, -w, w).flatMap(corners)),
    footprint: extent(roadSections(road, -roadHalf(road), roadHalf(road)).flatMap(corners)),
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

// Collect coincident contacts before sizing or cutting any approaches.
// Roads A, B and C meeting at one corner give three pairs but only one
// junction. Match along a shared road, never merge nearby draft points.
interface Meeting { point: Point; stations: Map<Road, number> }

function connectionsFor(roads: Road[]) {
  const junctions: Junction[] = [];
  const continuations: Continuation[] = [];
  const pathJoins: PathJoin[] = [];
  const meetings: Meeting[] = [];
  const byRoad = new Map<Road, Meeting[]>(roads.map(r => [r, []]));
  function meet(point: Point, a: Road, sa: number, b: Road, sb: number) {
    const here = (m: Meeting) => Math.hypot(m.point.x - point.x, m.point.z - point.z) <= 1e-6;
    let node = byRoad.get(a)!.find(here) ?? byRoad.get(b)!.find(here);
    if (!node) {
      node = { point, stations: new Map() };
      meetings.push(node);
    }
    for (const [road, at] of [[a, sa], [b, sb]] as const) {
      if (node.stations.has(road)) continue;
      node.stations.set(road, at);
      byRoad.get(road)!.push(node);
    }
  }

  const footprints = roads.map(road => roadSections(road, -roadHalf(road), roadHalf(road)));
  const boxes = footprints.map(tiles => extent(tiles.flatMap(corners)));
  for (let i = 0; i < roads.length; i++) {
    const a = roads[i];
    for (let k = i + 1; k < roads.length; k++) {
      const b = roads[k];
      if (!overlaps(boxes[i], boxes[k], streetClearance)) continue;
      if (a.path || b.path || a.lanes === 4 || b.lanes === 4) {
        const join = pathConnection(a, b);
        if (join) meet(join.point, a, join.sa, b, join.sb);
        else if (footprints[i].some(left => footprints[k].some(right => overlaps(left, right, streetClearance)))) {
          throw new Error('Snap a road end to the other road or leave 12 m between road edges.');
        }
        continue;
      }
      if (a.axis === b.axis) {
        const axis = a.axis, across = axis === 'x' ? 'z' : 'x';
        const [before, after] = a[axis] < b[axis] ? [a, b] : [b, a];
        // Ends are straight for 32 m even on a curve. Only an exact shared
        // end face can carry the lanes and both sidewalks across unchanged.
        if (a[across] === b[across] && before[axis] + before.length / 2 === after[axis] - after.length / 2) {
          meet(streetPoint(before, before.length / 2, 0), before, before.length / 2, after, -after.length / 2);
          continue;
        }
      }
      const [h, v] = a.axis === 'x' ? [a, b] : [b, a];
      const dx = h.length / 2 - Math.abs(v.x - h.x);
      const dz = v.length / 2 - Math.abs(h.z - v.z);
      if (a.axis === b.axis || dx < 0 || dz < 0) {
        if (footprints[i].some(left => footprints[k].some(right => overlaps(left, right, streetClearance)))) {
          throw new Error(`Snap the roads together or leave ${streetClearance} m between their edges.`);
        }
        continue;
      }
      if ((h.bend && dx !== 0) || (v.bend && dz !== 0)) {
        throw new Error('Join a curved road at its end. Through junctions require a straight road.');
      }
      if ((dx > 0 && dx < minimumArm) || (dz > 0 && dz < minimumArm)) {
        throw new Error('Snap to the junction or extend the road at least ' + minimumArm + ' m beyond it.');
      }
      meet({ x: v.x, z: h.z }, h, v.x - h.x, v, h.z - v.z);
    }
  }

  for (const { point, stations } of meetings) {
    const [a, b] = stations.keys();
    if (stations.size > 2 || [...stations.keys()].some(r => r.path || r.lanes === 4)) {
      pathJoins.push(pathJunction(point, stations));
    } else if (a.axis === b.axis) {
      // Collinear meetings were recorded in increasing station order.
      continuations.push({ ...point, id: 'continue-' + a.id + '-' + b.id, before: a.id, after: b.id });
    } else {
      const h = a, v = b;
      if (junctions.some(j => (j.horizontal === h.id && Math.abs(j.x - point.x) < minimumJunctionSpacing) ||
                              (j.vertical === v.id && Math.abs(j.z - point.z) < minimumJunctionSpacing))) {
        throw new Error('Leave at least ' + minimumJunctionSpacing + ' m between junction centres for the approaches.');
      }
      const throughX = Math.abs(stations.get(h)!) < h.length / 2;
      const throughZ = Math.abs(stations.get(v)!) < v.length / 2;
      junctions.push({ ...point, id: 'join-' + h.id + '-' + v.id, horizontal: h.id, vertical: v.id,
        kind: throughX && throughZ ? 'four-way' : throughX || throughZ ? 'T' : 'corner', footprint: square(point, halfStreet) });
    }
  }
  // Expose each occupied point once, including seams between pieces.
  // Snapping uses these exact centres even on a rotated or curved road.
  const nodes = [
    ...junctions.map(({ x, z, kind }) => ({ x, z, kind, arms: kind === 'corner' ? 2 : kind === 'T' ? 3 : 4 })),
    ...continuations.map(({ x, z }) => ({ x, z, kind: 'continuation' as const, arms: 2 })),
    ...pathJoins.map(({ x, z, kind, legs }) => ({ x, z, kind, arms: legs.length })),
  ];
  return { junctions, continuations, pathJoins, nodes };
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
  tiles: Rect[]; // Continuous kerb-to-kerb surface including gaps between paint bands.
  stripes: Rect[];
}

// Keep placement files small. Rebuild the links, pavements, markings and
// swept collision tiles together, in the same order on server and client.
export function compileNetwork(input: Road[]) {
  const roads = [...input].sort((a, b) => a.id - b.id);
  const { junctions, continuations, pathJoins, nodes } = connectionsFor(roads);
  const links: StreetLink[] = [], passages: StreetPassages[] = [], crossings: Crossing[] = [];
  const surfaces: Rect[] = [], sidewalks: Rect[] = [], barriers: Rect[] = [], kerbs: Rect[] = [], dashes: Rect[] = [];
  const stopLines: Rect[] = [], cornerTiles: Rect[] = [], laneDashes: Rect[] = [];
  const guides: Point[] = [];
  const w = laneWidth, h = halfStreet, k = junctionReach;

  for (const road of roads) {
    const w = roadAsphalt(road), h = roadHalf(road);
    const l = road.length / 2;
    const cuts = junctions.filter(j => (road.axis === 'x' ? j.horizontal : j.vertical) === road.id)
      .map(j => ({ at: j[road.axis] - road[road.axis], id: j.id, joined: true, trim: k }));
    for (const j of pathJoins) {
      const leg = j.legs.find(l => l.road === road);
      if (leg) cuts.push({ at: leg.at, id: j.id, joined: false, trim: j.reach });
    }
    cuts.sort((a, b) => a.at - b.at);
    for (let i = 1; i < cuts.length; i++) {
      const left = cuts[i - 1], right = cuts[i];
      const margin = (l: typeof left) => l.joined ? stopDistance + 1 : l.trim;
      if (right.at - left.at < margin(left) + margin(right) + 2) {
        const needed = Math.ceil(margin(left) + margin(right) + 2);
        throw new Error(`Snap to the existing junction or leave ${needed} m between connections on road ${road.id}.`);
      }
    }
    // A continuation shares a lane node, with no junction furniture or
    // pedestrian route around the end of either segment.
    const previous = continuations.find(c => c.after === road.id);
    const following = continuations.find(c => c.before === road.id);
    if ((previous && cuts[0]?.at === -l) || (following && cuts.at(-1)?.at === l)) {
      throw new Error('Move the junction away from the joint between pieces.');
    }
    const start = cuts[0]?.at !== -l, end = cuts.at(-1)?.at !== l;
    if (start) cuts.unshift({ at: -l, id: previous?.id ?? 'start-' + road.id, joined: false, trim: 0 });
    if (end) cuts.push({ at: l, id: following?.id ?? 'end-' + road.id, joined: false, trim: 0 });
    const offsets: number[] = [];
    passages.push({ road, offsets, openStart: start && !previous, openEnd: end && !following });

    function solid(a: number, b: number, insideJoin: boolean) {
      if (b <= a + 1e-8) return;
      barriers.push(...roadSections(road, -w, w, a, b));
      if (!insideJoin) {
        kerbs.push(...roadSections(road, -w, -w + .2, a, b), ...roadSections(road, w - .2, w, a, b));
        for (let u = a + 1; u + 3 <= b; u += 6) dashes.push(strip(road, u, u + 3, -.13, .13));
        if (road.lanes === 4) for (const side of [-1, 1]) {
          for (let u = a + 1; u + 3 <= b; u += 6) laneDashes.push(strip(road, u, u + 3, side * laneWidth - .10, side * laneWidth + .10));
        }
      }
      if ((road.path || road.lanes === 4) && !insideJoin) {
        // Rotated tiles have no axis-aligned corners in the visibility graph.
        // Keep both sidewalks navigable along the inside of a tight arc.
        const count = !road.path || road.path.kind === 'line' ? 1 : Math.ceil((b - a) / 7);
        for (let i = 0; i <= count; i++) for (const sign of [-1, 1]) {
          guides.push(streetPoint(road, a + (b - a) * i / count, sign * (w + sidewalkWidth / 2)));
        }
        for (const at of [a - 2.5, b + 2.5]) for (const sign of [-1, 1]) {
          guides.push(streetPoint(road, at, sign * (w + sidewalkWidth / 2)));
        }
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
      const a = left.at + left.trim, b = right.at - right.trim;
      sidewalks.push(...roadSections(road, -h, -w, a, b), ...roadSections(road, w, h, a, b));
      // Only the inbound lane has a stop bar. It leaves a metre to the stripes.
      const laneSign = road.axis === 'x' ? 1 : -1;
      const startStop = left.at + stopDistance, endStop = right.at - stopDistance;
      if (left.joined) stopLines.push(strip(road, startStop, startStop + .4,
        -laneSign * (w - .25), -laneSign * .25));
      if (right.joined) stopLines.push(strip(road, endStop - .4, endStop,
        laneSign * .25, laneSign * (w - .25)));
      let cursor = left.joined ? left.at + w : a;
      const finish = right.joined ? right.at - w : b;
      surfaces.push(...roadSections(road, -w, w, cursor, finish));
      function mark(offset: number, automatic: boolean) {
        solid(cursor, offset - crossingWidth / 2, left.joined && cursor < a);
        offsets.push(offset);
        crossings.push({ road: road.id, offset, automatic, ...marking(road, offset) });
        cursor = offset + crossingWidth / 2;
      }
      if (road.crossings !== undefined) {
        // Split the solid road at authored stripes only. Terminate kerbs
        // at rounded junctions even on approaches with no crosswalk.
        if (left.joined) { solid(cursor, a, true); cursor = a; }
        const margin = crossingWidth / 2;
        for (const offset of road.crossings) {
          if (offset < left.at || offset >= right.at) continue;
          const lo = offset - margin, hi = offset + margin;
          if (lo < a + (left.joined ? 0 : clearance) - 1e-7 ||
              hi > b - (right.joined ? 0 : clearance) + 1e-7 ||
              (left.joined && hi > startStop && lo < startStop + .4) ||
              (right.joined && lo < endStop && hi > endStop - .4)) {
            throw new Error('Move the crosswalk clear of the road end, corner or stop line.');
          }
          if (offsets.length && offset - offsets[offsets.length - 1] < crossingWidth + clearance - 1e-7) {
            throw new Error('Leave 10 m between crosswalk edges.');
          }
          mark(offset, false);
        }
        solid(cursor, b, false);
        if (right.joined) solid(b, finish, true);
        continue;
      }
      // Reconstruct the historical stripes for version 1 recordings
      // created before the editor stored an explicit list on every road.
      if (left.joined) mark(a + crossingWidth / 2, true);
      // Retain the authored offset in the file. When a junction consumes its
      // space, removing that junction restores the original crossing.
      const margin = clearance + crossingWidth / 2;
      if (road.crossing >= cursor + margin &&
          road.crossing <= b - (right.joined ? crossingWidth : 0) - margin) mark(road.crossing, false);
      if (right.joined) mark(b - crossingWidth / 2, true);
      solid(cursor, finish, right.joined);
    }
    if (road.crossings && road.crossings.length !== offsets.length) {
      throw new Error('Keep every crosswalk on its road.');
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
  for (const join of pathJoins) pavePathJoin(join, surfaces, barriers, sidewalks, kerbs, cornerTiles, guides);
  return { junctions, continuations, pathJoins, nodes, links, passages, surfaces, sidewalks, barriers, crossings, kerbs, dashes, laneDashes, stopLines, guides, cornerTiles };
}

// A seam needs no trim. Forks share a stop line even when going straight.
export function laneTrim(network: ReturnType<typeof compileNetwork>, node: string) {
  if (node.startsWith('weave-')) return 18;
  if (network.junctions.some(j => j.id === node)) return stopDistance;
  const join = network.pathJoins.find(j => j.id === node);
  return join && join.reach ? Math.max(22, join.reach) : 0;
}
