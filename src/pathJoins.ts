import { overlaps, polygon } from './geometry.js';
import { halfStreet, laneWidth, pavementPoint, roadSections, roadStation, streetPoint, type Road } from './network.js';
import type { Point, Rect } from './world.js';

type Leg = { road: Road; at: number; sign: number; angle: number };
export interface PathJoin extends Point {
  id: string;
  kind: 'continuation' | 'corner' | 'T' | 'four-way';
  legs: Leg[];
  reach: number;
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
const ends = (r: Road) => [-r.length / 2, r.length / 2];
const line = (r: Road) => !r.bend && (!r.path || r.path.kind === 'line');
const tau = 2 * Math.PI;
const turn = (a: Leg, b: Leg) => (b.angle - a.angle + tau) % tau;

// Free pieces meet at their tips. A straight run can also take a side
// connection or intersect another straight at an arbitrary bearing.
export function pathConnection(a: Road, b: Road): PathJoin | undefined {
  for (const [tip, base] of [[a, b], [b, a]]) {
    for (const end of ends(tip)) {
      const p = streetPoint(tip, end, 0);
      const at = roadStation(base, p);
      if (distance(p, streetPoint(base, at, 0)) > 1e-6) continue;
      if (!line(base) && Math.abs(Math.abs(at) - base.length / 2) > 1e-6) {
        throw new Error('Connect to an end of the curve.');
      }
      return join(p, tip, end, base, at);
    }
  }
  if (!line(a) || !line(b)) return;
  const [p, q] = ends(a).map(t => streetPoint(a, t, 0));
  const [r, s] = ends(b).map(t => streetPoint(b, t, 0));
  const det = (q.x - p.x) * (s.z - r.z) - (q.z - p.z) * (s.x - r.x);
  if (Math.abs(det) < 1e-8) return;
  const u = ((r.x - p.x) * (s.z - r.z) - (r.z - p.z) * (s.x - r.x)) / det;
  const v = ((r.x - p.x) * (q.z - p.z) - (r.z - p.z) * (q.x - p.x)) / det;
  if (u <= 0 || v <= 0 || u >= 1 || v >= 1) return;
  const at = (u - .5) * a.length;
  return join(streetPoint(a, at, 0), a, at, b, (v - .5) * b.length);
}

function join(p: Point, a: Road, sa: number, b: Road, sb: number): PathJoin {
  const legs: Leg[] = [];
  function add(road: Road, at: number) {
    const half = road.length / 2;
    if (Math.abs(Math.abs(at) - half) < 1e-6) at = Math.sign(at) * half;
    for (const sign of [-1, 1]) {
      if (at * sign === half) continue;
      const next = streetPoint(road, at + .01 * sign, 0);
      legs.push({ road, at, sign, angle: Math.atan2(next.z - p.z, next.x - p.x) });
    }
  }
  add(a, sa);
  add(b, sb);
  legs.sort((a, b) => a.angle - b.angle);
  const gap = Math.min(...legs.map((leg, i) => turn(leg, legs[(i + 1) % legs.length])));
  if (gap < Math.PI / 6 - 1e-6) throw new Error('Open the angle between roads to at least 30°.');
  const continuous = legs.length === 2 && Math.PI - gap < .001;
  const kind = continuous ? 'continuation' : legs.length === 2 ? 'corner' : legs.length === 3 ? 'T' : 'four-way';
  const reach = continuous ? 0 : Math.max(6, halfStreet / Math.tan(gap / 2) + 3);
  for (const l of legs) {
    if (l.road.length / 2 - l.sign * l.at < reach + 2) throw new Error('Leave more room for the angled join.');
  }
  // A long arc can come back and intersect its neighbour away from the
  // connected end. Test the remaining ribbons past the shared corner.
  if (!line(a) || !line(b)) {
    const outside = (r: Road) => legs.filter(l => l.road === r).flatMap(l => {
      const from = l.at + l.sign * reach, to = l.sign * r.length / 2;
      return roadSections(r, -halfStreet, halfStreet, Math.min(from, to), Math.max(from, to));
    });
    const left = outside(a), right = outside(b);
    if (left.some(t => right.some(r => overlaps(t, r)))) throw new Error('These curves overlap beyond the join.');
  }
  return { ...p, id: 'path-' + a.id + '-' + b.id, kind, legs, reach };
}

// Fill the clipped arm faces and the spaces between them using the same
// triangles for the renderer and pedestrian walls. Keep the outer edge
// of each sidewalk tied to the exact tile at the end of its approach.
export function pavePathJoin(j: PathJoin, surfaces: Rect[], barriers: Rect[], sidewalks: Rect[],
                             kerbs: Rect[], cornerTiles: Rect[], guides: Point[]) {
  const { legs, reach } = j;
  if (!reach) return;
  const origin = { x: j.x, z: j.z };
  function edge(l: Leg, across: number) {
    return pavementPoint(l.road, l.at + l.sign * reach, (l.road.axis === 'x' ? 1 : -1) * l.sign * across);
  }
  function pave(a: Point, b: Point) {
    const area = (a.x - j.x) * (b.z - j.z) - (a.z - j.z) * (b.x - j.x);
    if (area < -1e-6) throw new Error('Make a wider angle or a gentler curve at this join.');
    if (area < 1e-8) return;
    const tile = polygon([origin, a, b]);
    surfaces.push(tile);
    barriers.push(tile);
    cornerTiles.push(tile);
  }
  for (let i = 0; i < legs.length; i++) {
    const a = legs[i], b = legs[(i + 1) % legs.length];
    pave(edge(a, -laneWidth), edge(a, laneWidth));
    const gap = turn(a, b), angle = a.angle + gap / 2;
    function point(t: number, width: number) {
      const from = edge(a, width), to = edge(b, -width);
      const k = 2 * t * (1 - t) * width / Math.sin(gap / 2);
      return { x: j.x + (from.x - j.x) * (1 - t) ** 2 + (to.x - j.x) * t ** 2 + k * Math.cos(angle),
        z: j.z + (from.z - j.z) * (1 - t) ** 2 + (to.z - j.z) * t ** 2 + k * Math.sin(angle) };
    }
    for (let n = 0; n < 10; n++) {
      const l = n / 10, r = (n + 1) / 10;
      const x = point(l, laneWidth), y = point(r, laneWidth);
      pave(x, y);
      const path = polygon([x, point(l, halfStreet), point(r, halfStreet), y]);
      sidewalks.push(path);
      cornerTiles.push(path);
      kerbs.push(polygon([x, y, point(r, laneWidth - .16), point(l, laneWidth - .16)]));
    }
    for (const t of [0, .5, 1]) guides.push(point(t, (laneWidth + halfStreet) / 2));
  }
}
