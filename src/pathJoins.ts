import { overlaps, polygon } from './geometry.js';
import { roadAsphalt, roadHalf, pavementPoint, roadSections, roadStation, streetPoint, type Road } from './network.js';
import type { Point, Rect } from './world.js';

type Leg = { road: Road; at: number; sign: number; angle: number };
export interface PathJoin extends Point {
  id: string;
  kind: 'continuation' | 'corner' | 'T' | 'four-way' | 'multi-way';
  legs: Leg[];
  reach: number;
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
const ends = (r: Road) => [-r.length / 2, r.length / 2];
const line = (r: Road) => !r.bend && (!r.path || r.path.kind === 'line');
const tau = 2 * Math.PI;
const turn = (a: Leg, b: Leg) => (b.angle - a.angle + tau) % tau;

// A branch can meet the side of an arc at an explicit endpoint.
// Only straight runs form through intersections automatically.
export function pathConnection(a: Road, b: Road) {
  for (const [tip, base] of [[a, b], [b, a]]) {
    for (const end of ends(tip)) {
      const p = streetPoint(tip, end, 0);
      const at = roadStation(base, p);
      if (distance(p, streetPoint(base, at, 0)) > 1e-6) continue;
      if (base.bend && Math.abs(Math.abs(at) - base.length / 2) > 1e-6) {
        throw new Error('Connect to an end of the curve.');
      }
      return { point: p, sa: tip === a ? end : at, sb: tip === a ? at : end };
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
  return { point: streetPoint(a, at, 0), sa: at, sb: (v - .5) * b.length };
}

// Build an approach once per direction of travel away from the node.
// An interior station contributes two arms, an endpoint only one.
export function pathJunction(p: Point, stations: Map<Road, number>): PathJoin {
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
  const roads = [...stations.keys()].sort((a, b) => a.id - b.id);
  for (const road of roads) add(road, stations.get(road)!);
  legs.sort((a, b) => a.angle - b.angle);
  const gap = Math.min(...legs.map((leg, i) => turn(leg, legs[(i + 1) % legs.length])));
  if (gap < 1e-6) throw new Error('Two roads leave this junction in the same direction. Choose another angle.');
  const continuous = legs.length === 2 && Math.PI - gap < .001;
  const kind = continuous ? 'continuation' : legs.length === 2 ? 'corner' :
    legs.length === 3 ? 'T' : legs.length === 4 ? 'four-way' : 'multi-way';
  // The two outer sidewalks must separate before either approach ends.
  // A shallow fork works when its arms are long enough for that setback.
  const wide = roads.some(r => r.lanes === 4);
  const transition = continuous && roadAsphalt(roads[0]) !== roadAsphalt(roads[1]);
  const reach = continuous ? (transition ? 28 : 0) :
    Math.max(wide ? 24 : 6, Math.max(...roads.map(roadHalf)) / Math.tan(gap / 2) + 3);
  for (const l of legs) {
    if (l.road.length / 2 - l.sign * l.at < reach + 2) {
      throw new Error(`Widen the angle or give road ${l.road.id} at least ${Math.ceil(reach + 2)} m beyond this junction.`);
    }
  }
  // A long arc can come back and intersect its neighbour away from the
  // connected end. Test the remaining ribbons past the shared corner.
  if (roads.some(r => !line(r))) {
    const outside = (r: Road) => legs.filter(l => l.road === r).flatMap(l => {
      const from = l.at + l.sign * reach, to = l.sign * r.length / 2;
      return roadSections(r, -roadHalf(r), roadHalf(r), Math.min(from, to), Math.max(from, to));
    });
    const ribbons = roads.map(outside);
    for (let i = 0; i < roads.length; i++) for (let k = 0; k < i; k++) {
      if (line(roads[i]) && line(roads[k])) continue;
      if (ribbons[i].some(t => ribbons[k].some(r => overlaps(t, r)))) {
        throw new Error('These roads overlap beyond the junction.');
      }
    }
  }
  return { x: p.x, z: p.z, id: 'path-' + roads.map(r => r.id).join('-'), kind, legs, reach };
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
  // A straight width transition is a tapered road ribbon, not a
  // junction with sidewalks protruding into the through lanes.
  if (j.kind === 'continuation') {
    const [a,b] = legs;
    const wa=roadAsphalt(a.road), wb=roadAsphalt(b.road);
    const core=polygon([edge(a,-wa),edge(a,wa),edge(b,-wb),edge(b,wb)]);
    surfaces.push(core); barriers.push(core); cornerTiles.push(core);
    for (const sign of [-1,1]) {
      const strip=polygon([edge(a,sign*wa),edge(a,sign*roadHalf(a.road)),
        edge(b,-sign*roadHalf(b.road)),edge(b,-sign*wb)]);
      sidewalks.push(strip);cornerTiles.push(strip);
      kerbs.push(polygon([edge(a,sign*wa),edge(a,sign*(wa-.16)),edge(b,-sign*(wb-.16)),edge(b,-sign*wb)]));
      guides.push(edge(a,sign*(wa+1.5)),edge(b,-sign*(wb+1.5)));
    }
    return;
  }
  function signedArea(a: Point, b: Point) {
    return (a.x - j.x) * (b.z - j.z) - (a.z - j.z) * (b.x - j.x);
  }
  function pave(a: Point, b: Point) {
    const area = signedArea(a, b);
    if (area < -1e-6) throw new Error('Make a wider angle or a gentler curve at this join.');
    if (area < 1e-8) return;
    const tile = polygon([origin, a, b]);
    surfaces.push(tile);
    barriers.push(tile);
    cornerTiles.push(tile);
  }
  for (let i = 0; i < legs.length; i++) {
    const a = legs[i], b = legs[(i + 1) % legs.length];
    const aw=roadAsphalt(a.road), bw=roadAsphalt(b.road);
    pave(edge(a, -aw), edge(a, aw));
    const gap = turn(a, b), angle = a.angle + gap / 2;
    // At a tight fork the outside angle can be almost a full turn.
    // A single quadratic can fold back through the junction. Run down
    // each approach and around the tip at constant pavement width.
    let wrap = false;
    function point(t: number, offset: number) {
      const width=aw===bw ? aw+offset : aw*(1-t)+bw*t+offset;
      if (wrap) {
        if (t === 0) return edge(a, aw+offset);
        if (t === 1) return edge(b, -bw-offset);
        const bearing = a.angle + Math.PI / 2 + (gap - Math.PI) * (t - .1) / .8;
        return { x: j.x + Math.cos(bearing) * width, z: j.z + Math.sin(bearing) * width };
      }
      const from = edge(a, aw+offset), to = edge(b, -bw-offset);
      const k = 2 * t * (1 - t) * width / Math.sin(gap / 2) * (Math.max(aw,bw)>4 && gap<Math.PI ? 1.65 : 1);
      return { x: j.x + (from.x - j.x) * (1 - t) ** 2 + (to.x - j.x) * t ** 2 + k * Math.cos(angle),
        z: j.z + (from.z - j.z) * (1 - t) ** 2 + (to.z - j.z) * t ** 2 + k * Math.sin(angle) };
    }
    if (gap > Math.PI) {
      for (let n = 0; n < 10; n++) {
        if (signedArea(point(n / 10, 0), point((n + 1) / 10, 0)) < -1e-6) {
          wrap = true;
          break;
        }
      }
    }
    for (let n = 0; n < 10; n++) {
      const l = n / 10, r = (n + 1) / 10;
      const x = point(l, 0), y = point(r, 0);
      pave(x, y);
      const path = polygon([x, point(l, 3), point(r, 3), y]);
      sidewalks.push(path);
      cornerTiles.push(path);
      kerbs.push(polygon([x, y, point(r, -.16), point(l, -.16)]));
    }
    const stops = wrap ? [0, .1, .3, .5, .7, .9, 1] : [0, .5, 1];
    for (const t of stops) guides.push(point(t, 1.5));
  }
}
