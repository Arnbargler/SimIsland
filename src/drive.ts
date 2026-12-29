import { createHash } from 'node:crypto';
import type { Arena, Scenario } from './arena.js';
import { compileDriveCourse, sampleCourse, type DriveCourse, type DriveSample } from './driveCourse.js';
import { overlaps } from './geometry.js';
import { bounds, editableMap, engineeringMap, validateMap } from './map.js';
import { vehicleBody, vehicles } from './turns.js';
import type { Ground } from './walking.js';

export interface DriveOptions {
  profile: number; // -1 cycles through the catalogue.
  speed: number; // km/h
  stops?: boolean; // Opt in to the brake test with scheduled two-second dwells.
  direction: 1 | -1 | 0; // Clockwise, counterclockwise, alternating.
}

type Turn = DriveCourse['turns'][number];
interface Conflict { other: number; here: Turn; there: Turn }
type Crossing = Ground['crossings'][number];
export interface DriveCrossing extends Crossing { entry: number; exit: number }

export interface TripPlan {
  profile: number;
  direction: 1 | -1;
  course: DriveCourse;
  start: number;
  destination: number;
  stops: boolean;
  conflicts: Conflict[];
  crossings?: DriveCrossing[];
  cruise: number;
  acceleration: number;
  deceleration: number;
  lateral: number;
}

// Acceleration, service braking and lateral acceleration in m/s². Heavy
// vehicles pick up speed more slowly and take the same corner more gently.
const dynamics = [
  [2.8, 4.5, 2.6], [2.6, 4.3, 2.5], [2.2, 4, 2.3], [1.8, 3.6, 1.9], [1.5, 3.5, 1.8],
];

export function ahead(course: DriveCourse, from: number, to: number) {
  return to >= from ? to - from : course.length - from + to;
}

export function footprint(p: DriveSample, profile: number) {
  return vehicleBody(p, { x: Math.cos(p.heading), z: Math.sin(p.heading) }, vehicles[profile]);
}

// Find the rear axle stations where the first corner enters and the last
// corner leaves each marked crossing. Do this once in generation. A bend
// can put the outside front corner across the line before the bumper centre.
export function driveCrossings({ course, profile }: TripPlan, crossings: Crossing[]) {
  const { samples } = course, v = vehicles[profile];
  const reach = Math.hypot(v.wheelbase + v.front, v.width / 2);
  const result: DriveCrossing[] = [];
  for (const { area, tiles } of crossings) {
    const touches = (p: DriveSample) => {
      if (p.x < area.minX - reach || p.x > area.maxX + reach ||
          p.z < area.minZ - reach || p.z > area.maxZ + reach) return false;
      const box = footprint(p, profile);
      return tiles.some(tile => overlaps(box, tile));
    };
    let inside = touches(samples[0]);
    const entries: number[] = [], exits: number[] = [];
    for (let k = 1; k < samples.length; k++) {
      if (touches(samples[k]) === inside) continue;
      let lo = samples[k - 1].distance, hi = samples[k].distance;
      while (hi - lo > 1e-5) {
        const mid = (lo + hi) / 2;
        if (touches(sampleCourse(course, mid)) === inside) lo = mid;
        else hi = mid;
      }
      if (inside) exits.push(hi);
      else entries.push(lo);
      inside = !inside;
    }
    // A crossing may straddle the start of the circuit.
    for (const entry of entries) {
      const exit = exits.find(d => d > entry) ?? exits[0];
      result.push({ entry, exit, area, tiles });
    }
  }
  return result;
}

// A wide turn can share pavement with the other direction even though
// both individual sweeps clear every kerb. Compare the actual bodies on
// opposing turns once, before the run. No intersection-wide exclusion.
function sharedTurns(plans: TripPlan[]) {
  const sweeps = plans.map(plan => plan.course.turns.map(turn => ({
    turn, bodies: plan.course.samples.filter(p => p.distance >= turn.start && p.distance <= turn.end)
      .map(p => footprint(p, plan.profile)),
  })));
  for (let i = 0; i < plans.length; i++) {
    for (let j = 0; j < i; j++) {
      if (plans[i].direction === plans[j].direction) continue;
      for (const a of sweeps[i]) {
        const b = sweeps[j].find(b => b.turn.id === a.turn.id);
        if (!b || !a.bodies.some(p => b.bodies.some(q => overlaps(p, q, .2)))) continue;
        plans[i].conflicts.push({ other: j, here: a.turn, there: b.turn });
        plans[j].conflicts.push({ other: i, here: b.turn, there: a.turn });
      }
    }
  }
}

export function compileDrive(s: Scenario, legacyStops = false): Arena {
  if (s.layout !== 'island' || s.count > 12) throw new Error('Choose an island and 1–12 vehicles.');
  const { profile, direction, speed } = s.drive ?? { profile: -1, direction: 0, speed: 40 };
  if (s.drive?.stops !== undefined && typeof s.drive.stops !== 'boolean') {
    throw new Error('Expected a boolean test-stop setting.');
  }
  if (!Number.isInteger(profile) || profile < -1 || profile >= vehicles.length ||
      ![-1, 0, 1].includes(direction) || !Number.isInteger(speed) || speed < 10 || speed > 60) {
    throw new Error('Choose a vehicle, travel direction and a speed of 10–60 km/h.');
  }
  const map = editableMap(validateMap(s.map === undefined ? engineeringMap() : s.map));
  const stops = legacyStops || s.drive?.stops === true;
  const drive = { profile, direction, speed, ...(!legacyStops && { stops }) };
  const { count, seed } = s;
  const scenario: Scenario = { version: 2, layout: 'island', count, seed, travel: 'vehicles', drive, map };
  const revision = (legacyStops ? 'v2-drive-' : 'v2-traffic-') + createHash('sha256').update(JSON.stringify(scenario)).digest('hex');
  const fleet: TripPlan[] = [];
  for (let i = 0; i < count; i++) {
    const model = profile === -1 ? i % vehicles.length : profile;
    const sign = direction || (i % 2 ? -1 : 1);
    const course = compileDriveCourse(map, model, sign, seed, i + 1, stops);
    const [acceleration, deceleration, lateral] = dynamics[model];
    const inLane = direction ? count : Math.ceil((count - i % 2) / 2);
    if (course.length < 22 * inLane) throw new Error('This loop is too short. Try fewer vehicles.');
    // Space each lane independently. Start the camera vehicle on an
    // approach, with enough road to accelerate before the first turn.
    const slot = direction ? i : Math.floor(i / 2);
    const origin = (course.turns[0]?.start ?? 0) - 45;
    const start = ((origin + slot * course.length / inLane) % course.length + course.length) % course.length;
    fleet.push({ profile: model, direction: sign, course, start, destination: 0, stops, conflicts: [],
      cruise: speed / 3.6, acceleration, deceleration, lateral });
  }
  sharedTurns(fleet);
  const starts = [], goals = [];
  for (const [i, plan] of fleet.entries()) {
    const { course, conflicts } = plan;
    // Never install a run with two bodies already committed to a shared turn.
    const occupied = conflicts.find(({ other, here, there }) => other < i &&
      plan.start >= here.start && plan.start <= here.end &&
      fleet[other].start >= there.start && fleet[other].start <= there.end);
    if (occupied) plan.start = occupied.here.start;
    const p = sampleCourse(course, plan.start);
    const body = footprint(p, plan.profile);
    if (fleet.slice(0, i).some(q => overlaps(body, footprint(sampleCourse(q.course, q.start), q.profile),
      q.direction === plan.direction ? 2 : .2))) {
      throw new Error('Too little space to start this fleet. Try fewer vehicles or the Road lab.');
    }
    const stop = course.stops.findIndex(d => d >= plan.start + 35);
    plan.destination = stop < 0 ? 0 : stop;
    const goal = sampleCourse(course, course.stops[plan.destination]);
    starts.push({ x: p.x, z: p.z });
    goals.push({ x: goal.x, z: goal.z });
  }
  return { scenario, revision, fleet, bounds: { ...bounds }, walls: [], radius: 0, starts, goals };
}
