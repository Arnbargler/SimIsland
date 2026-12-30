import { createHash } from 'node:crypto';
import type { Arena, Scenario } from './arena.js';
import { compileDriveCourse, coursePoints, driveCircuits, sampleCourse, type DriveCircuit, type DriveCourse } from './driveCourse.js';
import { buildJourneys, type Journey } from './destinations.js';
import { overlaps } from './geometry.js';
import { bounds, editableMap, engineeringMap, validateMap } from './map.js';
import { compileNetwork } from './network.js';
import { MAX_VEHICLES } from './protocol.js';
import { vehicles } from './turns.js';
import { driveCrossings, footprint, startingSpace, type DriveCrossing } from './roadSpace.js';

export { driveCrossings, footprint, type DriveCrossing } from './roadSpace.js';

export interface DriveOptions {
  profile: number; // -1 cycles through the catalogue.
  speed: number; // km/h
  parking?: boolean;
  occupants?: boolean;
  transit?: boolean;
  destinations?: boolean; // Independent lane-to-lane trips. Omitted by circuit replays.
  network?: boolean; // Use perimeter and block routes with junction priority.
  stops?: boolean; // Opt in to the brake test with scheduled two-second dwells.
  direction: 1 | -1 | 0; // Clockwise, counterclockwise, alternating.
}

type Turn = DriveCourse['turns'][number];
interface Conflict { other: number; here: Turn; there: Turn }

export interface TripPlan {
  journey?: Journey;
  manoeuvre?: 'entering' | 'parked' | 'reversing' | 'leaving';
  // A vehicle turning across the kerb occupies the approach until clear.
  merge?: { link: NonNullable<DriveCourse['links']>[number]; fraction: number; holding: boolean };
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
  return to >= from ? to - from : course.open ? Infinity : course.length - from + to;
}

// A wide turn can share pavement with the other direction even though
// both individual sweeps clear every kerb. Compare the actual bodies on
// opposing turns once, before the run. No intersection-wide exclusion.
function sharedTurns(plans: TripPlan[]) {
  // Every driver on this loop returns to the lane centre for each turn.
  // The sweep depends only on model, direction and corner. Keep per-driver
  // stations, since lateral choices change distance along the approaches.
  const paths = new Map<string, ReturnType<typeof footprint>[]>();
  const shared = new Map<string, boolean>();
  const sweeps = plans.map(plan => plan.course.turns.map(turn => {
    const key = [plan.direction, plan.profile, turn.id].join(':');
    if (!paths.has(key)) {
      const points = coursePoints(plan.course.samples, turn.start, turn.end);
      paths.set(key, points.map(p => footprint(p, plan.profile)));
    }
    return { key, turn, bodies: paths.get(key)! };
  }));
  for (let i = 0; i < plans.length; i++) {
    for (let j = 0; j < i; j++) {
      if (plans[i].direction === plans[j].direction) continue;
      for (const a of sweeps[i]) {
        const b = sweeps[j].find(b => b.turn.id === a.turn.id);
        if (!b) continue;
        const key = a.key + '|' + b.key;
        if (!shared.has(key)) shared.set(key, a.bodies.some(p => b.bodies.some(q => overlaps(p, q, .2))));
        if (!shared.get(key)) continue;
        plans[i].conflicts.push({ other: j, here: a.turn, there: b.turn });
        plans[j].conflicts.push({ other: i, here: b.turn, there: a.turn });
      }
    }
  }
}

// Compare only movements at the same junction. Cache identical centred
// connectors by direction and model. Independent paths can proceed together.
function junctionConflicts(plans: TripPlan[]) {
  type Movement = NonNullable<DriveCourse['junctions']>[number];
  type Path = { i: number; turn: Movement; key: string };
  const paths = new Map<string, Path[]>();
  const bodies = new Map<string, ReturnType<typeof footprint>[]>();
  const shared = new Map<string, boolean>();
  for (const [i, plan] of plans.entries()) {
    for (const turn of plan.course.junctions!) {
      if (turn.end <= turn.start) continue;
      const key = [turn.from, turn.to, plan.profile].join(':');
      if (!bodies.has(key)) {
        const samples = coursePoints(plan.course.samples, turn.start, turn.end);
        bodies.set(key, samples.map(p => footprint(p, plan.profile)));
      }
      const group = paths.get(turn.id) ?? [];
      for (const b of group) {
        if (turn.from === b.turn.from && turn.to === b.turn.to) continue;
        const pair = key < b.key ? key + '|' + b.key : b.key + '|' + key;
        if (!shared.has(pair)) {
          shared.set(pair, turn.from === b.turn.from || turn.to === b.turn.to ||
            bodies.get(key)!.some(p => bodies.get(b.key)!.some(q => overlaps(p, q, .35))));
        }
        if (!shared.get(pair)) continue;
        plan.conflicts.push({ other: b.i, here: turn, there: b.turn });
        plans[b.i].conflicts.push({ other: i, here: b.turn, there: turn });
      }
      group.push({ i, key, turn });
      paths.set(turn.id, group);
    }
  }
}

export function compileDrive(s: Scenario, legacyStops = false): Arena {
  if (s.layout !== 'island' || s.count > MAX_VEHICLES) throw new Error(`Choose an island and 1–${MAX_VEHICLES} vehicles.`);
  if (s.drive?.network !== undefined && typeof s.drive.network !== 'boolean') throw new Error('Invalid route setting.');
  const destinations = s.drive?.destinations, parking = s.drive?.parking;
  if (parking !== undefined && (typeof parking !== 'boolean' || (parking && !destinations))) {
    throw new Error('Parking requires point-to-point driving.');
  }
  if (destinations !== undefined && typeof destinations !== 'boolean') throw new Error('Invalid destination setting.');
  if (destinations && (legacyStops || s.drive?.network === false || s.drive?.direction !== 0 || s.drive?.stops)) {
    throw new Error('Point-to-point driving needs both directions, connecting roads and no brake test.');
  }
  // Older recordings omitted the setting and used a single perimeter loop.
  const network = s.drive?.network ?? (!!destinations || s.count > 12);
  const { profile, direction, speed } = s.drive ?? { profile: -1, direction: 0, speed: 40 };
  if (s.drive?.stops !== undefined && typeof s.drive.stops !== 'boolean') {
    throw new Error('Expected a boolean test-stop setting.');
  }
  if (!Number.isInteger(profile) || profile < -1 || profile >= vehicles.length ||
      ![-1, 0, 1].includes(direction) || !Number.isInteger(speed) || speed < 10 || speed > 60) {
    throw new Error('Choose a vehicle, travel direction and a speed of 10–60 km/h.');
  }
  const map = editableMap(validateMap(s.map === undefined ? engineeringMap() : s.map));
  if((map.roads.some(r=>r.lanes===4)||map.controls?.length) && !destinations) throw new Error('Use point-to-point driving on four-lane roads or maps with traffic controls.');
  const stops = legacyStops || s.drive?.stops === true;
  const drive = { profile, direction, speed, ...(!legacyStops && { stops }), ...(destinations && { destinations }), ...(parking && { parking }), ...(s.drive?.occupants && { occupants: true }), ...(s.drive?.transit && {transit:true}),
    ...((network || s.drive?.network !== undefined) && { network }) };
  const { count, seed } = s;
  const scenario: Scenario = { version: 2, layout: 'island', count, seed, travel: 'vehicles', drive, map };
  const revision = (parking ? 'v2-parking-' : destinations ? 'v2-destinations-' : legacyStops ? 'v2-drive-' : 'v2-traffic-') + createHash('sha256').update(JSON.stringify(scenario)).digest('hex');
  const fleet: TripPlan[] = [];
  const space = startingSpace();
  const roads = compileNetwork(map.roads);
  if (destinations) {
    const journeys = buildJourneys(map, roads, seed, count, profile, parking,s.drive?.transit);
    const starts = [], goals = [];
    for (const { model, course, start, journey, crossings } of journeys) {
      const [acceleration, deceleration, lateral] = dynamics[model];
      fleet.push({ profile: model, direction: 1, course, start, journey, destination: 0, stops: true,
        crossings, conflicts: [], cruise: speed / 3.6, acceleration, deceleration, lateral });
      const a = sampleCourse(course, start), b = sampleCourse(course, course.stops[0]);
      starts.push({ x: a.x, z: a.z });
      goals.push({ x: b.x, z: b.z });
    }
    return { scenario, revision, fleet, bounds: { ...bounds }, walls: [], radius: 0, starts, goals };
  }
  const stripes = network ? roads.crossings : [];
  const circuits = new Map<number, DriveCircuit[]>();
  function route(model: number, sign: 1 | -1, i: number, slot: number) {
    if (!circuits.has(sign)) circuits.set(sign, driveCircuits(map, sign, roads));
    const choices = circuits.get(sign)!;
    let failure;
    for (let j = 0; j < choices.length; j++) {
      const loop = choices[(slot + j) % choices.length];
      let course: DriveCourse;
      try { course = compileDriveCourse(map, model, sign, seed, i + 1, stops, loop, roads); }
      catch (error) { failure = error; continue; } // A different block may fit a long vehicle.
      const crossings = driveCrossings({ course, profile: model }, stripes);
      const start = space(course, model, crossings);
      if (start !== undefined) return { course, start, crossings };
    }
    throw failure ?? new Error(`Only ${i} of ${count} vehicles found clear starting space. Try fewer vehicles or a larger road network.`);
  }
  for (let i = 0; i < count; i++) {
    const model = profile === -1 ? i % vehicles.length : profile;
    const sign = direction || (i % 2 ? -1 : 1);
    const slot = direction ? i : Math.floor(i / 2);
    const selected = network ? route(model, sign, i, slot) : undefined;
    const course = selected?.course ?? compileDriveCourse(map, model, sign, seed, i + 1, stops, undefined, roads);
    const [acceleration, deceleration, lateral] = dynamics[model];
    const inLane = direction ? count : Math.ceil((count - i % 2) / 2);
    if (!network && course.length < 22 * inLane) throw new Error('This loop is too short. Try fewer vehicles.');
    // Space each lane independently. Start the camera vehicle on an
    // approach, with enough road to accelerate before the first turn.
    const origin = (course.turns[0]?.start ?? 0) - 45;
    const start = selected?.start ?? ((origin + slot * course.length / inLane) % course.length + course.length) % course.length;
    fleet.push({ profile: model, direction: sign, course, start, destination: 0, stops, conflicts: [], crossings: selected?.crossings,
      cruise: speed / 3.6, acceleration, deceleration, lateral });
  }
  if (network) junctionConflicts(fleet);
  else sharedTurns(fleet);
  const starts = [], goals = [], bodies: ReturnType<typeof footprint>[] = [];
  for (const [i, plan] of fleet.entries()) {
    const { course, conflicts } = plan;
    // Never install a run with two bodies already committed to a shared turn.
    const occupied = conflicts.find(({ other, here, there }) => other < i &&
      plan.start >= here.start && plan.start <= here.end &&
      fleet[other].start >= there.start && fleet[other].start <= there.end);
    if (occupied) plan.start = occupied.here.start;
    const p = sampleCourse(course, plan.start);
    const body = footprint(p, plan.profile);
    if (bodies.some((other, j) => overlaps(body, other, !network && fleet[j].direction === plan.direction ? 2 : .2))) {
      throw new Error('Too little space to start this fleet. Try fewer vehicles or the Road lab.');
    }
    bodies.push(body);
    const stop = course.stops.findIndex(d => d >= plan.start + 35);
    plan.destination = stop < 0 ? 0 : stop;
    const goal = sampleCourse(course, course.stops[plan.destination]);
    starts.push({ x: p.x, z: p.z });
    goals.push({ x: goal.x, z: goal.z });
  }
  return { scenario, revision, fleet, bounds: { ...bounds }, walls: [], radius: 0, starts, goals };
}
