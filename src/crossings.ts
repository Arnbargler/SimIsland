import { crossingWidth, roadAsphalt, sidewalkWidth, streetPoint, type StreetPassages } from './network.js';
import { clearSegment, turnMargin, type Waypoint } from './navigation.js';
import type { Arena } from './arena.js';
import type { Point } from './world.js';

interface Traversal { t: number; entry: Point; exit: Point }

// Detect a complete traverse in street-local coordinates. A journey that
// starts or ends on the stripes keeps its original approach to that point.
function traversal({ road, offsets, openStart, openEnd }: StreetPassages, a: Point, b: Point, offset: number): Traversal | undefined {
  const along = road.axis, across = along === 'x' ? 'z' : 'x';
  const half = crossingWidth / 2;
  // A crossing on a bend has its own tangent and normal. A straight
  // street only needs one projection, regardless of its crossing count.
  if (road.bend || road.path) for (const center of offsets) {
    const origin = streetPoint(road, center, 0), side = streetPoint(road, center, 1);
    const nx = side.x - origin.x, nz = side.z - origin.z;
    const distance = (p: Point) => (p.x - origin.x) * nx + (p.z - origin.z) * nz;
    const start = distance(a), end = distance(b);
    if (start * end >= 0 || Math.min(Math.abs(start), Math.abs(end)) < roadAsphalt(road)) continue;
    const t = start / (start - end);
    const dx = a.x + t * (b.x - a.x) - origin.x, dz = a.z + t * (b.z - a.z) - origin.z;
    if (Math.abs(dx * nz - dz * nx) <= half) return guides(center, t, start, end);
  }
  if (road.path) return;
  const start = a[across] - road[across], end = b[across] - road[across];
  if (start * end >= 0 || Math.min(Math.abs(start), Math.abs(end)) < roadAsphalt(road)) return;
  const t = start / (start - end);
  const hit = a[along] + t * (b[along] - a[along]) - road[along];
  const center = !road.bend ? offsets.find(at => Math.abs(hit - at) <= half) : undefined;
  if (center !== undefined) return guides(center, t, start, end);
  const beyond = Math.abs(hit) - road.length / 2;
  if (beyond < 0 || beyond > half || !(hit < 0 ? openStart : openEnd)) return;
  return guides(Math.sign(hit) * (road.length / 2 + half), t, start, end);

  function guides(center: number, t: number, start: number, end: number) {
    const right = Math.sign(end) * (along === 'x' ? -1 : 1);
    const line = center + right * offset;
    const reach = roadAsphalt(road) + sidewalkWidth * 2 / 3;
    return { t, entry: streetPoint(road, line, Math.sign(start) * Math.min(reach, Math.abs(start))),
      exit: streetPoint(road, line, Math.sign(end) * Math.min(reach, Math.abs(end))) };
  }
}

// Refine the graph's choice of crossing into two sidewalk guides. A fixed
// preference per walker spreads both streams across the available width.
// Each guide is optional. If an obstacle or the island edge cuts off any
// approach, retain the original swept route, including its final destination.
export function throughCrossings(arena: Arena, passages: StreetPassages[], from: Point, route: Point[], preference: number) {
  const margin = arena.radius * 2;
  const offset = margin + preference * (crossingWidth / 2 - 2 * margin);
  const clear = (a: Point, b: Point) => clearSegment(arena, a.x, a.z, b.x, b.z);
  const result: Waypoint[] = [];
  let a = from;
  for (let i = 0; i < route.length; i++) {
    const b = route[i];
    const legs: Traversal[] = [];
    for (const road of passages) {
      const pass = traversal(road, a, b, offset);
      if (pass) legs.push(pass);
    }
    if (legs.length) {
      legs.sort((p, q) => p.t - q.t);
      const entry = legs[0].entry;
      // Replace a graph corner only when the approach is still clear.
      if (result.length && result.at(-1) === a && clear(result.at(-2) ?? from, entry)) result.pop();
      for (const pass of legs) {
        if (!clear(result.at(-1) ?? from, pass.entry) || !clear(pass.entry, pass.exit)) return route;
        // A wide shortcut can cut diagonally through the opposite stream
        // before entering the stripes or before clearing the far kerb.
        result.push({ ...pass.entry, passRadius: turnMargin }, { ...pass.exit, passRadius: turnMargin });
      }
      if (i + 1 < route.length && clear(result.at(-1)!, route[i + 1])) {
        a = b;
        continue;
      }
      if (!clear(result.at(-1)!, b)) return route;
    }
    result.push(b);
    a = b;
  }
  return result;
}
