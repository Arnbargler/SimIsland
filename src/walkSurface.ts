import { corners, planes } from './geometry.js';
import type { Point, Rect } from './world.js';

interface Edge extends Rect { x: number; z: number; dx: number; dz: number }
interface Bin { tiles: Rect[]; edges: Edge[] }
export interface WalkSurface { bins: Map<number, Bin> }

const epsilon = 1e-8;
const cell = (v: number) => Math.floor(v / 8);
const key = (x: number, z: number) => x + 65536 * z;

function insert(surface: WalkSurface, box: Rect | Edge) {
  for (let iz = cell(box.minZ); iz <= cell(box.maxZ); iz++) {
    for (let ix = cell(box.minX); ix <= cell(box.maxX); ix++) {
      const id = key(ix, iz);
      let bin = surface.bins.get(id);
      if (!bin) surface.bins.set(id, bin = { tiles: [], edges: [] });
      if ('dx' in box) bin.edges.push(box);
      else bin.tiles.push(box);
    }
  }
}

// Clip a tile edge against its neighbours. On a shared line only the
// opposite-facing neighbour covers the exterior. Same-facing overlaps
// are still a boundary. Work in metres along the edge to tolerate seams
// between a long straight and several short, independently cut tiles.
function exposed(surface: WalkSurface, a: Point, b: Point, normal: Point, nearby: Set<Rect>) {
  const length = Math.hypot(b.x - a.x, b.z - a.z);
  if (length < epsilon) return;
  const ux = (b.x - a.x) / length, uz = (b.z - a.z) / length;
  const intervals: [number, number][] = [];
  next: for (const tile of nearby) {
    let lo = 0, hi = length;
    for (const p of planes(tile)) {
      if (!Number.isFinite(p.d)) continue; // Repeated vertex.
      const gap = p.d - p.x * a.x - p.z * a.z;
      const rate = p.x * ux + p.z * uz;
      if (Math.abs(rate * length) < epsilon) {
        if (gap < -epsilon || (gap <= epsilon && p.x * normal.x + p.z * normal.z > 0)) continue next;
      } else if (rate > 0) hi = Math.min(hi, gap / rate);
      else lo = Math.max(lo, gap / rate);
      if (hi <= lo) continue next;
    }
    intervals.push([lo, hi]);
  }
  function keep(start: number, end: number) {
    if (end - start <= epsilon) return;
    const x = a.x + start * ux, z = a.z + start * uz;
    const tx = a.x + end * ux, tz = a.z + end * uz;
    const edge = { x, z, dx: tx - x, dz: tz - z,
      minX: Math.min(x, tx), maxX: Math.max(x, tx), minZ: Math.min(z, tz), maxZ: Math.max(z, tz) };
    insert(surface, edge);
  }
  let cursor = 0;
  for (const [lo, hi] of intervals.sort((a, b) => a[0] - b[0])) {
    keep(cursor, lo);
    cursor = Math.max(cursor, hi);
  }
  keep(cursor, length);
}

// Keep only plain data so navigation and simulation workers can share the
// same compiled surface. Insetting each tile independently would leave a
// gap at every joint, including the entrances to lots and crossings.
export function indexSurface(tiles: Rect[]): WalkSurface {
  const surface: WalkSurface = { bins: new Map() };
  for (const tile of tiles) insert(surface, tile);
  return surface;
}

export function buildSurface(tiles: Rect[]): WalkSurface {
  const surface = indexSurface(tiles);
  for (const tile of tiles) {
    const nearby = new Set<Rect>();
    for (let iz = cell(tile.minZ - epsilon); iz <= cell(tile.maxZ + epsilon); iz++) {
      for (let ix = cell(tile.minX - epsilon); ix <= cell(tile.maxX + epsilon); ix++) {
        const bin = surface.bins.get(key(ix, iz));
        if (bin) for (const other of bin.tiles) if (other !== tile) nearby.add(other);
      }
    }
    const points = corners(tile), normals = planes(tile);
    for (let i = 0; i < points.length; i++) {
      exposed(surface, points[i], points[(i + 1) % points.length], normals[i], nearby);
    }
  }
  return surface;
}

export function inside(surface: WalkSurface, x: number, z: number) {
  const bin = surface.bins.get(key(cell(x), cell(z)));
  if (!bin) return false;
  next: for (const tile of bin.tiles) {
    if (x < tile.minX || x > tile.maxX || z < tile.minZ || z > tile.maxZ) continue;
    if (tile.outline) for (const p of planes(tile)) if (p.x * x + p.z * z > p.d + epsilon) continue next;
    return true;
  }
  return false;
}

// Squared distance from a point relative to a segment origin.
function distanceSq(x: number, z: number, dx: number, dz: number) {
  const projection = x * dx + z * dz;
  if (projection > 0) {
    const t = Math.min(1, projection / (dx * dx + dz * dz));
    x -= t * dx;
    z -= t * dz;
  }
  return x * x + z * z;
}

// Once the centre starts inside, a positive-radius disc stays inside iff
// its swept segment clears every exposed edge, including concave corners.
export function onSurface(surface: WalkSurface, x: number, z: number, tx: number, tz: number, radius: number) {
  if (!(radius > 0) || !Number.isFinite(tx + tz + radius) || !inside(surface, x, z)) return false;
  const x0 = Math.min(x, tx) - radius, x1 = Math.max(x, tx) + radius;
  const z0 = Math.min(z, tz) - radius, z1 = Math.max(z, tz) + radius;
  const dx = tx - x, dz = tz - z, rr = Math.max(0, radius - epsilon) ** 2;
  for (let iz = cell(z0); iz <= cell(z1); iz++) {
    for (let ix = cell(x0); ix <= cell(x1); ix++) {
      const bin = surface.bins.get(key(ix, iz));
      if (!bin) continue;
      for (const e of bin.edges) {
        if (e.minX >= x1 || e.maxX <= x0 || e.minZ >= z1 || e.maxZ <= z0) continue;
        const ax = e.x - x, az = e.z - z;
        const det = dx * e.dz - dz * e.dx;
        if (det) {
          const u = (ax * dz - az * dx) / det;
          const t = (ax * e.dz - az * e.dx) / det;
          if (u >= 0 && u <= 1 && t >= 0 && t <= 1) return false;
        }
        // For disjoint segments at least one closest point is an endpoint.
        if (distanceSq(ax, az, dx, dz) < rr || distanceSq(ax + e.dx, az + e.dz, dx, dz) < rr ||
            distanceSq(-ax, -az, e.dx, e.dz) < rr || distanceSq(dx - ax, dz - az, e.dx, e.dz) < rr) return false;
      }
    }
  }
  return true;
}
