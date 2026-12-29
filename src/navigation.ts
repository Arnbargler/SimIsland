import type { Point, Rect } from './world.js';

// A guide may narrow the distance from which a walker can round a turn.
// Final destinations always require exact arrival.
export interface Waypoint extends Point { passRadius?: number }

const tile = 16;
export const turnMargin = 2.5;
interface Geometry { bounds: Rect; radius: number; walls: Rect[]; index?: ReturnType<typeof indexWalls> }

export function indexWalls(bounds: Rect, walls: Rect[], radius: number) {
  const stride = Math.ceil((bounds.maxX - bounds.minX) / tile);
  const rows = Math.ceil((bounds.maxZ - bounds.minZ) / tile);
  const bins = Array.from({ length: stride * rows }, (): Rect[] => []);
  const pad = radius + 3;
  for (const wall of walls) {
    const x0 = Math.max(0, Math.floor((wall.minX - pad - bounds.minX) / tile));
    const x1 = Math.min(stride - 1, Math.floor((wall.maxX + pad - bounds.minX) / tile));
    const z0 = Math.max(0, Math.floor((wall.minZ - pad - bounds.minZ) / tile));
    const z1 = Math.min(rows - 1, Math.floor((wall.maxZ + pad - bounds.minZ) / tile));
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) bins[x + z * stride].push(wall);
    }
  }
  return { bins, stride };
}

// Sweep a disc conservatively against each expanded rectangle. The bounds
// are convex so an in-bounds start and end imply a contained segment.
export function clearSegment(arena: Geometry, x: number, z: number, tx: number, tz: number) {
  const { bounds: b, radius: r, walls } = arena;
  if (tx < b.minX + r || tx > b.maxX - r || tz < b.minZ + r || tz > b.maxZ - r) return false;
  // Most checks span a single movement step. Each cell includes the
  // clearance of nearby solids. Long rays use the complete geometry.
  const candidates = arena.index && Math.abs(tx - x) <= 3 && Math.abs(tz - z) <= 3
    ? arena.index.bins[Math.floor((tx - b.minX) / tile) + arena.index.stride * Math.floor((tz - b.minZ) / tile)]
    : walls;
  for (let k = 0; k < candidates.length; k++) {
    const box = candidates[k];
    const x0 = box.minX - r, x1 = box.maxX + r;
    const z0 = box.minZ - r, z1 = box.maxZ + r;
    if ((x <= x0 && tx <= x0) || (x >= x1 && tx >= x1) ||
        (z <= z0 && tz <= z0) || (z >= z1 && tz >= z1)) continue;
    let enter = 0, exit = 1;
    if (tx !== x) {
      const a = (x0 - x) / (tx - x), b = (x1 - x) / (tx - x);
      enter = Math.max(enter, Math.min(a, b));
      exit = Math.min(exit, Math.max(a, b));
    }
    if (tz !== z) {
      const a = (z0 - z) / (tz - z), b = (z1 - z) / (tz - z);
      enter = Math.max(enter, Math.min(a, b));
      exit = Math.min(exit, Math.max(a, b));
    }
    if (enter < exit) return false;
  }
  return true;
}

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

// A visibility graph suits this small, static set of separated rectangular
// footprints. Keep corners off the kerb to give moving shapes space to turn.
// Precompute shortest paths once per map. Only the first and last connections
// depend on a particular trip, including destinations off the street grid.
export function visibilityGraph(area: Geometry) {
  const nodes: Point[] = [];
  for (const wall of area.walls) {
    for (const x of [wall.minX - turnMargin, wall.maxX + turnMargin]) {
      for (const z of [wall.minZ - turnMargin, wall.maxZ + turnMargin]) {
        if (clearSegment(area, x, z, x, z)) nodes.push({ x, z });
      }
    }
  }
  const n = nodes.length;
  const cost = new Float64Array(n * n).fill(Infinity);
  const next = new Int32Array(n * n).fill(-1);
  for (let i = 0; i < n; i++) {
    const a = nodes[i];
    cost[i * n + i] = 0;
    for (let j = 0; j < i; j++) {
      const b = nodes[j];
      if (!clearSegment(area, a.x, a.z, b.x, b.z)) continue;
      cost[i * n + j] = cost[j * n + i] = distance(a, b);
      next[i * n + j] = j;
      next[j * n + i] = i;
    }
  }
  // Floyd–Warshall. Strict improvement keeps equal paths in stable map order.
  for (let k = 0; k < n; k++) {
    for (let i = 0; i < n; i++) {
      const start = cost[i * n + k];
      if (!Number.isFinite(start)) continue;
      for (let j = 0; j < n; j++) {
        const via = start + cost[k * n + j];
        if (via < cost[i * n + j]) {
          cost[i * n + j] = via;
          next[i * n + j] = next[i * n + k];
        }
      }
    }
  }
  if (cost.includes(Infinity)) throw new Error('Street or lot isolates a walkable area.');
  return { nodes, cost, next };
}

export function routeAcross(area: Geometry, graph: ReturnType<typeof visibilityGraph>, from: Point, to: Point) {
  const { nodes, cost, next } = graph, n = nodes.length;
  const ends = new Float64Array(n).fill(Infinity);
  for (let j = 0; j < n; j++) {
    const b = nodes[j];
    if (clearSegment(area, b.x, b.z, to.x, to.z)) ends[j] = distance(b, to);
  }
  let first = -1, last = -1, shortest = Infinity;
  for (let i = 0; i < n; i++) {
    const a = nodes[i];
    if (!clearSegment(area, from.x, from.z, a.x, a.z)) continue;
    const start = distance(from, a);
    if (start >= shortest) continue;
    for (let j = 0; j < n; j++) {
      const d = start + cost[i * n + j] + ends[j];
      if (d < shortest) {
        shortest = d;
        first = i;
        last = j;
      }
    }
  }
  if (first < 0) return null;
  const route = [nodes[first]];
  while (first !== last) {
    first = next[first * n + last];
    route.push(nodes[first]);
  }
  route.push(to);
  return route;
}
