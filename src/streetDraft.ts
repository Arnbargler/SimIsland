import type { IslandMap, Road } from './map.js';
import { pathRoad, roadStation, streetPoint, halfStreet, maxBend, minimumArm, minimumJunctionSpacing, streetClearance, type compileNetwork } from './network.js';
import type { Point } from './world.js';

type Axis = Road['axis'];
type Network = ReturnType<typeof compileNetwork>;
export interface Target {
  point: Point;
  road?: Road;
  end?: boolean;
}
export interface Span {
  start: Target;
  finish: Target;
  axis: Axis;
  length: number;
  limit: number;
  extension?: { road: Road; delta: number };
  warning?: string;
}
const crossAxis = (axis: Axis) => axis === 'x' ? 'z' : 'x';
const grid = (n: number) => Math.round(n / 2) * 2;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

// At island scale keep the magnet easy to find. Close up, leave room
// to place a new piece precisely. A bypass never relaxes validation.
export function snapRadius(zoom: number) {
  return clamp(20 / zoom, 12, halfStreet + streetClearance);
}

// A T must fit on both sides of the new leg. Project onto the nearest
// legal part of the street, including the edges of junction exclusion zones.
function onStreet(road: Road, at: number, network: Network, radius: number) {
  const axis = road.axis;
  const lo = road[axis] - road.length / 2, hi = road[axis] + road.length / 2;
  const tip = at < road[axis] ? lo : hi;
  if (Math.abs(at - tip) <= Math.max(radius, minimumArm / 2)) {
    if (network.continuations.some(j => j[axis] === tip && (j.before === road.id || j.after === road.id))) return;
    return { at: tip, end: true };
  }
  if (road.bend || hi - lo < 2 * minimumArm) return;
  const min = lo + minimumArm, max = hi - minimumArm;
  const joins = network.junctions.filter(j => j.horizontal === road.id || j.vertical === road.id);
  const candidates = [clamp(grid(at), min, max)];
  for (const j of joins) candidates.push(j[axis] - minimumJunctionSpacing, j[axis] + minimumJunctionSpacing);
  const best = candidates.filter(n => n >= min && n <= max &&
    joins.every(j => Math.abs(n - j[axis]) >= minimumJunctionSpacing))
    .sort((a, b) => Math.abs(a - at) - Math.abs(b - at))[0];
  if (best !== undefined && Math.abs(best - at) <= halfStreet + streetClearance) return { at: best, end: false };
}

// Resolve the first click and its hover marker with the same function.
// Once an axis is known, a parallel road is only a target at its facing end.
export function streetTarget(network: Network, p: Point, radius: number, axis?: Axis, direction = 0): Target {
  let best: Target | undefined, score = Infinity;
  if (radius) for (const { road } of network.passages) {
    if (road.path) {
      const half = road.length / 2;
      const station = roadStation(road, p);
      const tip = station < 0 ? -half : half;
      const end = Math.abs(station - tip) < radius;
      if (!end && road.path.kind !== 'line') continue;
      let point = streetPoint(road, end ? tip : station, 0);
      if (axis && !end) {
        // Intersect the constrained stroke with the actual diagonal. A
        // perpendicular projection would move it off the selected axis.
        const across = crossAxis(axis), { start, end } = road.path;
        const u = (p[across] - start[across]) / (end[across] - start[across]);
        if (!(u > 0 && u < 1)) continue;
        point = { ...p, [axis]: start[axis] + u * (end[axis] - start[axis]) };
      }
      const distance = Math.hypot(point.x - p.x, point.z - p.z);
      if (distance <= radius && distance < score) {
        best = { point, road, end };
        score = distance;
      }
      continue;
    }
    const along = road.axis, across = crossAxis(along);
    const d = Math.abs(p[across] - road[across]);
    if (d > radius && (axis === along || d >= halfStreet + streetClearance)) continue;
    const hit = onStreet(road, p[along], network, radius);
    if (!hit) continue;
    if (axis === along && (!hit.end || direction * (hit.at - road[along]) >= 0)) continue;
    const distance = Math.hypot(hit.at - p[along], d);
    if (distance > score || (distance === score && (!hit.end || best?.end))) continue;
    best = { point: { x: road.x, z: road.z, [along]: hit.at }, road, end: hit.end };
    score = distance;
  }
  return best ?? { point: { x: grid(p.x), z: grid(p.z) } };
}

export function streetSpan(network: Network, anchor: Target, p: Point, radius: number): Span {
  const a = { ...anchor.point };
  const axis = Math.abs(p.x - a.x) >= Math.abs(p.z - a.z) ? 'x' : 'z';
  const across = crossAxis(axis);
  const direction = Math.sign(p[axis] - a[axis]);
  const target = streetTarget(network, { ...a, [axis]: p[axis] }, radius, axis, direction);
  const b = { ...target.point };
  let warning: string | undefined;
  // A pair of nearly aligned tips can close a block by lengthening the
  // shorter straight. Never shorten an existing road or deform a bend.
  let extension: Span['extension'];
  function extendable(tip: Target, delta: number) {
    const road = tip.road;
    if (!road || road.path || road.axis !== across || road.bend || !Number.isInteger(delta) ||
        (tip.point[across] - road[across]) * delta <= 0) return;
    const ends = network.passages.find(t => t.road.id === road.id)!;
    if (delta < 0 ? ends.openStart : ends.openEnd) return { road, delta };
  }
  if (target.road && a[across] !== b[across]) {
    if (!anchor.end && anchor.road?.path) {
      // Keep a snapped start on its actual centreline.
      const { start, end } = anchor.road.path;
      const t = (b[across] - start[across]) / (end[across] - start[across]);
      if (!(t > 0 && t < 1)) warning = 'Choose another end or use Angled.';
      else {
        a[axis] = start[axis] + t * (end[axis] - start[axis]);
        a[across] = b[across];
      }
    } else if (!anchor.end) a[across] = b[across];
    else if (target.end) {
      const gap = b[across] - a[across];
      extension = extendable(anchor, gap) ?? extendable(target, -gap);
      if (!extension) warning = 'These ends are offset. Choose aligned ends or start on a straight section.';
      else if (extension.road === anchor.road) a[across] = b[across];
    }
  }
  b[across] = a[across];
  if (!target.road) {
    b[axis] = a[axis] + grid(p[axis] - a[axis]);
    // Just beyond the snap range, complete a short overshoot as the
    // smallest legal through arm instead of leaving a sliver of asphalt.
    if (radius) for (const { road } of network.passages) {
      if (road.path || road.axis === axis || road.bend || Math.abs(a[across] - road[across]) > road.length / 2) continue;
      const over = direction * (b[axis] - road[axis]);
      if (direction * (road[axis] - a[axis]) > 0 && over > 0 && over < minimumArm) {
        b[axis] = road[axis] + direction * minimumArm;
      }
    }
  } else if (!anchor.road) a[axis] = b[axis] + grid(anchor.point[axis] - b[axis]);
  const length = Math.abs(b[axis] - a[axis]);
  if (!Number.isInteger(length) && !anchor.road?.path && !target.road?.path) warning = 'These ends are half a metre out of alignment. Choose another endpoint.';
  return { start: { ...anchor, point: a }, finish: { ...target, point: b }, axis, length, limit: maxBend(length), extension, warning };
}

// Resolve the bend relative to the fixed chord in world space. Drawing
// the same arch in reverse gives the same signed displacement.
export function curveBend(span: Span, p: Point) {
  const side = crossAxis(span.axis);
  return clamp(Math.round(p[side] - span.start.point[side]), -span.limit, span.limit);
}

function extend(map: IslandMap, road: Road, delta: number) {
  const shift = delta / 2;
  const longer = { ...road, [road.axis]: road[road.axis] + shift,
    length: road.length + Math.abs(delta), crossing: road.crossings ? 0 : road.crossing - shift,
    ...(road.crossings ? { crossings: road.crossings.map(x => x - shift) } : {}) };
  const roads = map.roads.map(r => r.id === road.id ? longer : r);
  const lots = map.lots.map(l => l.road === road.id ? { ...l, offset: l.offset - shift } : l);
  return { map: { ...map, roads, lots }, road: longer };
}

export function streetPlacement(map: IslandMap, span: Span, bend?: number) {
  const { start, finish, axis, length, limit } = span;
  const from = start.point, to = finish.point;
  const delta = to[axis] - from[axis];
  let warning = span.warning;
  let adjustment = '';
  if (span.extension) {
    const { road, delta } = span.extension;
    map = extend(map, road, delta).map;
    adjustment = ` · Extend road ${road.id} by ${Math.abs(delta)} m`;
  }
  // Extend in either drawing direction. Do not merge two authored streets
  // into one record. Each carries its own crossing and attached lots.
  if (bend === undefined && length) {
    for (const [tip, sign] of [[start, 1], [finish, -1]] as const) {
      if (!tip.end) continue;
      // At a corner both roads share the clicked point. Extend the one
      // pointing the right way, regardless of which ID won the snap.
      const across = crossAxis(axis);
      const road = map.roads.find(r => r.axis === axis && !r.path && !r.bend && r[across] === tip.point[across] &&
        tip.point[axis] === r[axis] + Math.sign(delta) * sign * r.length / 2);
      if (!road) continue;
      const change = extend(map, road, sign * delta);
      if (change.road.length > 800) warning = 'Extending this road would exceed 800 m.';
      return { ...change, warning,
        label: `Extend road ${road.id} by ${length} m · ${change.road.length} m total` + adjustment };
    }
  }
  let id = 1;
  while (map.roads.some(r => r.id === id)) id++;
  // A rotated bend can end between grid points. Preserve that join
  // exactly using the same line representation as the angled tool.
  const x = (from.x + to.x) / 2, z = (from.z + to.z) / 2;
  const onGrid = Number.isInteger(x * 2) && Number.isInteger(z * 2) && Number.isInteger(length);
  const road: Road = !onGrid && length >= 40 && bend === undefined
    ? pathRoad(id, { kind: 'line', start: from, end: to })
    : { id, axis, length, crossing: 0, crossings: [], x, z };
  if (length < 40 || length > 800) warning = 'Choose endpoints 40–800 m apart.';
  else if (bend !== undefined) {
    if (!limit) warning = 'A curve needs at least 89 m between ends. Lengthen it or choose Straight.';
    else if (!bend || !Number.isInteger(bend) || Math.abs(bend) > limit) {
      warning = `Bend 1–${limit} m to either side, or choose Straight.`;
    } else road.bend = bend;
  }
  const targets = [start, finish].flatMap(t => t.road ? [t.road.id] : []);
  const label = Number(length.toFixed(1)) + ' m' + (targets.length ? ' · Snap to road ' + targets.join(' and ') : '') + adjustment;
  return { map: { ...map, roads: [...map.roads, road] }, road, warning, label };
}
