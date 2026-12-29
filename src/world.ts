export interface Point { x: number; z: number }
// Plain boxes use the fast path. For a convex tile these limits are its broad-phase bounds.
export interface Rect { minX: number; minZ: number; maxX: number; maxZ: number; outline?: Point[] }
export interface Scenario { version: 1; name: string; seed: number }
export interface World {
  revision: string;
  bounds: Rect;
  obstacle: Rect;
  start: Point;
  goal: Point;
  radius: number;
  speed: number;
}

export const scenario: Scenario = { version: 1, name: 'Crossing', seed: 42 };

export function generate(input: Scenario): World {
  if (input?.version !== 1 || input.name !== 'Crossing' ||
      !Number.isInteger(input.seed) || input.seed < 0 || input.seed > 0xffffffff) {
    throw new Error('Expected Crossing v1 with an unsigned 32-bit integer seed');
  }
  // Five repeatable placements. Seed 42 gives an exactly symmetric detour.
  const offset = (input.seed % 5 - 2) * 0.5;
  return {
    revision: `crossing-v1-${input.seed}`,
    bounds: { minX: -16, minZ: -10, maxX: 16, maxZ: 10 },
    obstacle: { minX: -3, minZ: -4 + offset, maxX: 3, maxZ: 4 + offset },
    start: { x: -11, z: 0 },
    goal: { x: 11, z: 0 },
    radius: 0.5,
    speed: 5,
  };
}

// Plan for the centre of the shape. Square clearance is conservative at corners.
function expanded({ obstacle: box, radius: r }: World): Rect {
  return { minX: box.minX - r, minZ: box.minZ - r, maxX: box.maxX + r, maxZ: box.maxZ + r };
}

export function isValidGoal(world: World, p: Point): boolean {
  const { bounds: b, radius: r } = world;
  const box = expanded(world);
  return Number.isFinite(p?.x) && Number.isFinite(p.z) &&
    p.x >= b.minX + r && p.x <= b.maxX - r && p.z >= b.minZ + r && p.z <= b.maxZ - r &&
    (p.x <= box.minX || p.x >= box.maxX || p.z <= box.minZ || p.z >= box.maxZ);
}

// Intersect the open intervals where the segment lies inside each axis slab.
// A single point of contact or travel along a face is safe.
function clear(a: Point, b: Point, box: Rect): boolean {
  let enter = 0, exit = 1;
  for (const [start, end, low, high] of [
    [a.x, b.x, box.minX, box.maxX],
    [a.z, b.z, box.minZ, box.maxZ],
  ] as const) {
    if (start === end) {
      if (start <= low || start >= high) return true;
      continue;
    }
    const t1 = (low - start) / (end - start);
    const t2 = (high - start) / (end - start);
    enter = Math.max(enter, Math.min(t1, t2));
    exit = Math.min(exit, Math.max(t1, t2));
  }
  return enter >= exit;
}

function length(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.z - a.z);
}

export function planRoute(world: World, from: Point, to: Point): Point[] | null {
  if (!isValidGoal(world, from) || !isValidGoal(world, to)) return null;
  if (from.x === to.x && from.z === to.z) return [];
  const box = expanded(world);
  if (clear(from, to, box)) return [to];

  // Around a single rectangle a shortest detour touches one or two adjacent
  // corners. Strict comparison preserves the first path on ties (+z first).
  const corners = [
    { x: box.minX, z: box.maxZ }, { x: box.maxX, z: box.maxZ },
    { x: box.minX, z: box.minZ }, { x: box.maxX, z: box.minZ },
  ];
  let best: Point[] | null = null;
  let shortest = Infinity;
  for (const a of corners) {
    const firstLeg = length(from, a);
    if (firstLeg === 0 || !clear(from, a, box)) continue;
    for (const b of corners) {
      if (a.x !== b.x && a.z !== b.z) continue;
      const lastLeg = length(b, to);
      if (lastLeg === 0 || !clear(b, to, box)) continue;
      const distance = firstLeg + length(a, b) + lastLeg;
      if (distance < shortest) {
        best = a === b ? [a, to] : [a, b, to];
        shortest = distance;
      }
    }
  }
  return best;
}

export function advance(position: Point, route: Point[], distance: number): {
  position: Point; route: Point[];
} {
  if (!Number.isFinite(distance) || distance < 0) throw new RangeError('Invalid travel distance');
  let consumed = 0;
  for (const next of route) {
    const leg = length(position, next);
    if (leg > distance) {
      const fraction = distance / leg;
      position = {
        x: position.x + (next.x - position.x) * fraction,
        z: position.z + (next.z - position.z) * fraction,
      };
      break;
    }
    distance -= leg;
    position = next;
    consumed++;
  }
  return { position, route: consumed ? route.slice(consumed) : route };
}
