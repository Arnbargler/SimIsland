import type { Point, Rect } from './world.js';

export function corners(r: Rect): Point[] {
  return r.outline ?? [
    { x: r.minX, z: r.minZ }, { x: r.maxX, z: r.minZ },
    { x: r.maxX, z: r.maxZ }, { x: r.minX, z: r.maxZ },
  ];
}

export function extent(points: Point[]): Rect {
  const xs = points.map(p => p.x), zs = points.map(p => p.z);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
}

// Polygon tiles are convex and ordered around their perimeter. Bounds are
// for spatial queries only. Always use the edges for the final fit test.
export function polygon(outline: Point[]): Rect {
  return { ...extent(outline), outline };
}

function separates(points: Point[], other: Point[], gap: number) {
  for (let i = 0; i < points.length; i++) {
    const p = points[i], q = points[(i + 1) % points.length];
    const x = p.z - q.z, z = q.x - p.x;
    if (!x && !z) continue;
    const projection = (v: Point) => v.x * x + v.z * z;
    const a = points.map(projection), b = other.map(projection);
    const spacing = (gap - 1e-8) * Math.hypot(x, z);
    if (Math.max(...a) + spacing <= Math.min(...b) || Math.max(...b) + spacing <= Math.min(...a)) return true;
  }
  return false;
}

export function overlaps(a: Rect, b: Rect, gap = 0) {
  if (a.minX >= b.maxX + gap || b.minX >= a.maxX + gap ||
      a.minZ >= b.maxZ + gap || b.minZ >= a.maxZ + gap) return false;
  if (!a.outline && !b.outline) return true;
  const left = corners(a), right = corners(b);
  return !separates(left, right, gap) && !separates(right, left, gap);
}

// For convex collision tiles, positive signed distance is outside the edge.
// Cache by tile so the geometry also works after worker structured cloning.
interface Plane extends Point { d: number }
const cache = new WeakMap<Rect, Plane[]>();
export function planes(tile: Rect) {
  const found = cache.get(tile);
  if (found) return found;
  const edge = corners(tile);
  const centre = { x: 0, z: 0 };
  for (const p of edge) { centre.x += p.x / edge.length; centre.z += p.z / edge.length; }
  const result = edge.map((a, i) => {
    const b = edge[(i + 1) % edge.length];
    let x = b.z - a.z, z = a.x - b.x;
    const sign = (centre.x - a.x) * x + (centre.z - a.z) * z > 0 ? -1 : 1;
    const scale = sign / Math.hypot(x, z);
    x *= scale; z *= scale;
    return { x, z, d: x * a.x + z * a.z };
  });
  cache.set(tile, result);
  return result;
}

// The diagnostic overlay uses exactly the same expanded bounds and edge
// planes as a pedestrian sweep. Clip off the excess at angled corners.
export function expanded(tile: Rect, radius: number) {
  let path = corners({ minX: tile.minX - radius, minZ: tile.minZ - radius,
    maxX: tile.maxX + radius, maxZ: tile.maxZ + radius });
  if (!tile.outline) return path;
  for (const plane of planes(tile)) {
    const next: Point[] = [];
    const distance = (p: Point) => p.x * plane.x + p.z * plane.z - plane.d - radius;
    for (let i = 0; i < path.length; i++) {
      const a = path[i], b = path[(i + 1) % path.length];
      const da = distance(a), db = distance(b);
      if (da <= 0) next.push(a);
      if (da * db < 0) {
        const t = da / (da - db);
        next.push({ x: a.x + t * (b.x - a.x), z: a.z + t * (b.z - a.z) });
      }
    }
    path = next;
  }
  return path;
}
