import type { Point } from './world.js';

export type RoadPath =
  | { kind: 'line'; start: Point; end: Point }
  | { kind: 'curve' | 'bend'; start: Point; apex: Point; end: Point };

interface Metrics {
  length: number;
  radius: number;
  sweep: number; // Signed radians, positive turning from +X toward +Z.
}

interface Frame {
  path: RoadPath;
  metrics: Readonly<Metrics>;
  mid: Point;
  tx: number;
  tz: number;
  curvature: number;
}

const frames = new WeakMap<RoadPath, Frame>();
const same = (a: Point, b: Point) => a.x === b.x && a.z === b.z;
const rightAngle = Math.PI / 2;

// Fit the actual arc through the three clicks. The change in direction
// between its two chords is half the central angle. Work relative to the
// midpoint so that even a shallow arc never needs a distant world origin.
function frame(path: RoadPath): Frame {
  const { kind, start, end } = path;
  const cached = frames.get(path);
  if (cached && cached.path.kind === kind && same(cached.path.start, start) && same(cached.path.end, end) &&
      (path.kind === 'line' || (cached.path.kind !== 'line' && same(cached.path.apex, path.apex)))) return cached;
  const dx = end.x - start.x, dz = end.z - start.z;
  const chord = Math.hypot(dx, dz);
  if (!(chord > 1e-7 && Number.isFinite(chord))) throw new Error('Choose two different road ends.');
  let sweep = 0, radius = Infinity, length = chord;
  if (path.kind !== 'line') {
    const ax = path.apex.x - start.x, az = path.apex.z - start.z;
    const bx = end.x - path.apex.x, bz = end.z - path.apex.z;
    const turn = ax * bz - az * bx;
    const dot = ax * bx + az * bz;
    if (Math.hypot(ax, az) < 1e-7 || Math.hypot(bx, bz) < 1e-7) {
      throw new Error('Choose an apex separate from both road ends.');
    }
    sweep = 2 * Math.atan2(turn, dot);
    if (!Number.isFinite(sweep) || Math.abs(sweep) < 1e-8) {
      throw new Error('Move the apex off the straight line to form a curve.');
    }
    if (Math.abs(sweep) > Math.PI + 1e-9) throw new Error('Keep the curve within a half circle (180°).');
    if (path.kind === 'bend') {
      if (Math.abs(Math.abs(sweep) - rightAngle) > 1e-9) throw new Error('A soft bend must turn 90°.');
      sweep = Math.sign(sweep) * rightAngle;
    }
    sweep = Math.sign(sweep) * Math.min(Math.abs(sweep), Math.PI);
    radius = chord / (2 * Math.abs(Math.sin(sweep / 2)));
    if (radius < 14 - 1e-9) throw new Error('Widen the curve to give it at least a 14 m radius.');
    length = radius * Math.abs(sweep);
  }
  const tx = dx / chord, tz = dz / chord, rise = Math.tan(sweep / 4) * chord / 2;
  const mid = { x: (start.x + end.x) / 2 + tz * rise, z: (start.z + end.z) / 2 - tx * rise };
  const points = { start: { ...start }, end: { ...end } };
  const data: Frame = {
    path: path.kind === 'line' ? { kind: path.kind, ...points } : { kind: path.kind, ...points, apex: { ...path.apex } },
    metrics: Object.freeze({ length, radius, sweep }), mid, tx, tz, curvature: sweep / length,
  };
  frames.set(path, data);
  return data;
}

export function pathMetrics(path: RoadPath) {
  return frame(path).metrics;
}

// Station zero is halfway along the centreline. Positive offsets are on
// the right facing the end. Extend the end tangents for approach guides.
export function pathPoint(path: RoadPath, along: number, across: number): Point {
  const { metrics, mid, tx, tz, curvature } = frame(path);
  const half = metrics.length / 2;
  const station = Math.max(-half, Math.min(half, along));
  const angle = station * curvature;
  const sin = Math.sin(angle), cos = Math.cos(angle);
  let x: number, z: number;
  if (Math.abs(station) === half) {
    ({ x, z } = station < 0 ? path.start : path.end);
  } else {
    const advance = curvature ? sin / curvature : station;
    const lateral = curvature ? 2 * Math.sin(angle / 2) ** 2 / curvature : 0;
    x = mid.x + tx * advance - tz * lateral;
    z = mid.z + tz * advance + tx * lateral;
  }
  const ux = tx * cos - tz * sin, uz = tz * cos + tx * sin;
  const extra = along - station;
  return { x: x + extra * ux - across * uz, z: z + extra * uz + across * ux };
}

// Project onto the circle in the midpoint frame. The closest direction
// outside a sweep of at most 180 degrees clamps to one of its endpoints.
export function pathStation(path: RoadPath, p: Point): number {
  const { metrics, mid, tx, tz, curvature } = frame(path);
  const x = p.x - mid.x, z = p.z - mid.z;
  const u = x * tx + z * tz, v = z * tx - x * tz;
  const along = curvature ? Math.atan2(u * curvature, 1 - v * curvature) / curvature : u;
  return Math.max(-metrics.length / 2, Math.min(metrics.length / 2, along));
}

export function quarterPath(start: Point, end: Point, flip: boolean): RoadPath {
  const k = (flip ? -1 : 1) * Math.tan(Math.PI / 8) / 2;
  const apex = {
    x: (start.x + end.x) / 2 + (end.z - start.z) * k,
    z: (start.z + end.z) / 2 - (end.x - start.x) * k,
  };
  return { kind: 'bend', start, apex, end };
}

function point(input: unknown): Point {
  const p = input as Partial<Point> | null;
  if (typeof p?.x !== 'number' || typeof p.z !== 'number' ||
      !(Math.abs(p.x) <= 500 && Math.abs(p.z) <= 500)) {
    throw new Error('Keep road ends and apex inside the island.');
  }
  return { x: p.x || 0, z: p.z || 0 };
}

export function readPath(input: unknown): RoadPath {
  const raw = input as Record<string, unknown> | null;
  const kind = raw?.kind;
  if (!raw || (kind !== 'line' && kind !== 'curve' && kind !== 'bend')) {
    throw new Error('Choose an angled road, curve or 90° bend.');
  }
  const start = point(raw.start), end = point(raw.end);
  const path: RoadPath = kind === 'line' ? { kind, start, end } : { kind, start, apex: point(raw.apex), end };
  pathMetrics(path);
  return path;
}
