import type { Point, Rect } from './world.js';

export type Layout = 'open' | 'passage';
export interface Scenario { version: 2; layout: Layout; seed: number; count: number }
export interface Arena {
  scenario: Scenario;
  revision: string;
  bounds: Rect;
  walls: Rect[];
  radius: number;
  starts: Point[];
  goals: Point[];
}

export const approach = 14;
const gap = 7;
const wall = 0.02;

// A separate deterministic sample for every (seed, entity, trip, purpose).
// Changing one entity's journey cannot consume another entity's random draws.
function sample(seed: number, id: number, trip: number, key: number) {
  let value = seed ^ Math.imul(id, 0x9e3779b1) ^ Math.imul(trip, 0x85ebca77) ^ Math.imul(key, 0xc2b2ae3d);
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967296;
}

export function speed(seed: number, id: number) {
  return 4.5 + sample(seed, id, 0, 1) * 2;
}

export function nextGoal(arena: Arena, id: number, trip: number, from: Point): Point {
  const { seed, layout } = arena.scenario;
  const a = sample(seed, id, trip, 2), b = sample(seed, id, trip, 3);
  if (layout === 'passage') {
    const side = from.x < 0 ? 1 : -1;
    return { x: side * (25 + a * 51), z: side * (12 + b * 30) };
  }
  // Reflect at the edges rather than bunching up on clamped coordinates.
  const angle = a * 2 * Math.PI;
  const distance = 5 + b * 58;
  const reflect = (p: number, limit: number) =>
    p > limit ? 2 * limit - p : p < -limit ? -2 * limit - p : p;
  return { x: reflect(from.x + Math.cos(angle) * distance, 79),
    z: reflect(from.z + Math.sin(angle) * distance, 49) };
}

export function generateArena(s: Scenario): Arena {
  if (s?.version !== 2 || (s.layout !== 'open' && s.layout !== 'passage') ||
      !Number.isInteger(s.seed) || s.seed < 0 || s.seed > 0xffffffff ||
      !Number.isInteger(s.count) || s.count < 1 || s.count > 1000) {
    throw new Error('Expected open or passage v2 with uint32 seed and 1–1000 entities');
  }
  const arena: Arena = {
    scenario: { ...s },
    revision: `v2-${s.layout}-${s.seed}-${s.count}`,
    bounds: { minX: -80, maxX: 80, minZ: -50, maxZ: 50 },
    radius: 0.65, starts: [], goals: [],
    walls: s.layout === 'open' ? [] : [
      { minX: -wall, maxX: wall, minZ: -50, maxZ: -gap },
      { minX: -wall, maxX: wall, minZ: gap, maxZ: 50 },
    ],
  };
  for (let id = 1; id <= s.count; id++) {
    // Permute 40 x 25 spawn cells without retries. Jitter keeps at least
    // 1.6 m separation between centres and 0.78 m from the divider.
    const cell = ((id - 1) * 431 + s.seed) % 1000;
    const start = {
      x: 4 * (cell % 40) - 78 + (sample(s.seed, id, 0, 4) - .5) * 2.4,
      z: 4 * Math.floor(cell / 40) - 48 + (sample(s.seed, id, 0, 5) - .5) * 2.4,
    };
    arena.starts.push(start);
    arena.goals.push(nextGoal(arena, id, 0, start));
  }
  return arena;
}

export function validGoal(arena: Arena, point: Point): boolean {
  return Number.isFinite(point?.x) && Number.isFinite(point.z) &&
    clearSegment(arena, point.x, point.z, point.x, point.z);
}

// Sweep a disc conservatively against each expanded rectangle. The bounds
// are convex so an in-bounds start and end imply a contained segment.
export function clearSegment(arena: Arena, x: number, z: number, tx: number, tz: number) {
  const { bounds: b, radius: r, walls } = arena;
  if (tx < b.minX + r || tx > b.maxX - r || tz < b.minZ + r || tz > b.maxZ - r) return false;
  for (let k = 0; k < walls.length; k++) {
    const box = walls[k];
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

// One safe step can put a wall corner between us and the next waypoint.
// Find the shortest visible two-leg connection to that same waypoint.
// The old position is always a valid fallback: both legs have been swept.
export function rejoin(arena: Arena, from: Point, target: Point, previous: Point): Point {
  const r = arena.radius;
  let via = previous, shortest = Infinity;
  for (const wall of arena.walls) {
    for (const x of [wall.minX - r, wall.maxX + r]) {
      for (const z of [wall.minZ - r, wall.maxZ + r]) {
        if (!clearSegment(arena, from.x, from.z, x, z) ||
            !clearSegment(arena, x, z, target.x, target.z)) continue;
        const distance = Math.hypot(x - from.x, z - from.z) + Math.hypot(target.x - x, target.z - z);
        if (distance < shortest) {
          shortest = distance;
          via = { x, z };
        }
      }
    }
  }
  return via;
}

export function plan(arena: Arena, from: Point, to: Point, circulating = false): Point[] | null {
  if (!validGoal(arena, from) || !validGoal(arena, to)) return null;
  if (!arena.walls.length || ((!circulating || from.x * to.x >= 0) && clearSegment(arena, from.x, from.z, to.x, to.z))) {
    return [to];
  }
  // Through traffic keeps right. These are steering targets, never
  // reservations. Actual motion must still pass all collision tests.
  const dir = to.x > from.x ? 1 : -1;
  const lane = dir * (1.5 + Math.floor(Math.abs(to.z * 3.7 + to.x * 2.1) % 4) * 1.5);
  const route: Point[] = [];
  // The autonomous benchmark uses a circuit. Turn around on the outer
  // side of the room to avoid cutting straight across the oncoming flow.
  // Explicit user commands are free to cross that flow.
  if (circulating && from.z * dir < 0 && Math.abs(from.x) > 2) {
    const turnX = -dir * Math.max(Math.abs(from.x), 25 + Math.abs(from.z) * .45);
    route.push({ x: turnX, z: dir * (Math.abs(from.z) * .9 + 4) });
  }
  if (Math.abs(from.x) > approach) route.push({ x: -dir * approach, z: lane });
  route.push({ x: -dir * (wall + arena.radius), z: lane });
  route.push({ x: dir * (wall + arena.radius), z: lane });
  if (Math.abs(to.x) > 10) route.push({ x: dir * 10, z: lane });
  route.push(to);
  return route;
}

export function initialRoutes(arena: Arena): Point[][] {
  return arena.starts.map((from, i) => plan(arena, from, arena.goals[i], true)!);
}
