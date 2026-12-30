import { sampleCourse, type DriveCourse, type DriveSample } from './driveCourse.js';
import { overlaps } from './geometry.js';
import { vehicleBody, vehicles } from './turns.js';
import type { Ground } from './walking.js';

type Crossing = Ground['crossings'][number];
export interface DriveCrossing extends Crossing { entry: number; exit: number }

export function footprint(p: Pick<DriveSample, 'x' | 'z' | 'heading'>, profile: number) {
  return vehicleBody(p, { x: Math.cos(p.heading), z: Math.sin(p.heading) }, vehicles[profile]);
}

// Find the rear axle stations where the first corner enters and the last
// corner leaves each marked crossing. Do this once in generation. A bend
// can put the outside front corner across the line before the bumper centre.
export function driveCrossings({ course, profile }: { course: DriveCourse; profile: number }, crossings: Crossing[]) {
  const { samples } = course, v = vehicles[profile];
  const reach = Math.hypot(v.wheelbase + v.front, v.width / 2);
  const result: DriveCrossing[] = [];
  for (const { area, tiles } of crossings) {
    const touches = (x: number, z: number, heading: number) => {
      if (x < area.minX - reach || x > area.maxX + reach ||
          z < area.minZ - reach || z > area.maxZ + reach) return false;
      const box = footprint({ x, z, heading }, profile);
      return tiles.some(tile => overlaps(box, tile));
    };
    let inside = touches(samples.x[0], samples.z[0], samples.heading[0]);
    const entries: number[] = course.open && inside ? [0] : [], exits: number[] = [];
    for (let k = 1; k < samples.length; k++) {
      if (touches(samples.x[k], samples.z[k], samples.heading[k]) === inside) continue;
      let lo = samples.distance[k - 1], hi = samples.distance[k];
      while (hi - lo > 1e-5) {
        const mid = (lo + hi) / 2;
        const p = sampleCourse(course, mid);
        if (touches(p.x, p.z, p.heading) === inside) lo = mid;
        else hi = mid;
      }
      if (inside) exits.push(hi);
      else entries.push(lo);
      inside = !inside;
    }
    if (course.open && inside) exits.push(course.length);
    // A crossing may straddle the start of the circuit.
    for (const entry of entries) {
      const exit = exits.find(d => d > entry) ?? exits[0];
      result.push({ entry, exit, area, tiles });
    }
  }
  return result;
}

// Allocate the widest remaining gap on the selected route. The same directed
// link can belong to multiple circuits, including ones with opposite winding.
// Keep the whole vehicle outside connectors when starting a new run.
export function startingSpace() {
  const slots = new Map<string, { station: number; front: number; rear: number }[]>();
  return (course: DriveCourse, model: number, crossings: DriveCrossing[]) => {
    const v = vehicles[model];
    const front = v.wheelbase + v.front;
    let best = -Infinity, start = 0, station = 0, lane = '';
    for (const link of course.links!) {
      const length = link.end - link.start;
      const used = slots.get(link.id) ?? [];
      // Exclude painted areas, including markings across the lap seam.
      const blocked = used.map(pos => ({
        start: pos.station * length - pos.rear - front - 2.5,
        end: pos.station * length + pos.front + v.rear + 2.5,
      }));
      for (const c of crossings) {
        const start = c.entry - link.start - 1, end = c.exit - link.start + 1;
        if (c.exit < c.entry) blocked.push({ start: -Infinity, end }, { start, end: Infinity });
        else if (end >= 0 && start <= length) blocked.push({ start, end });
      }
      const last = length - v.wheelbase - v.front - 1;
      blocked.sort((a, b) => a.start - b.start);
      blocked.push({ start: last, end: Infinity });
      let low = v.rear + 1;
      for (const obstacle of blocked) {
        const high = Math.min(last, obstacle.start);
        if (high >= low && high - low > best) {
          best = high - low;
          start = link.start + (low + high) / 2;
          station = (low + high) / (2 * length);
          lane = link.id;
        }
        low = Math.max(low, obstacle.end);
      }
    }
    if (!lane) return;
    slots.set(lane, [...slots.get(lane) ?? [], { station, front, rear: v.rear }]);
    return start;
  };
}
