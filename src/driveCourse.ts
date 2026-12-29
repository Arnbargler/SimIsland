import type { IslandMap } from './map.js';
import { corners, planes } from './geometry.js';
import {
  compileNetwork, cornerRadius, crossingWidth, junctionReach, laneWidth, roadSections,
  stopDistance, streetPoint, type Road,
} from './network.js';
import { directedLanes, movements, sweep, vehicles, biasLimit } from './turns.js';
import { sample } from './sample.js';
import type { Point, Rect } from './world.js';

// Rear axle in metres, heading from +X towards +Z in radians, clockwise
// curvature in rad/m, and positive lateral offset to the driver's right.
export interface DriveSample extends Point {
  distance: number;
  heading: number;
  curvature: number;
  offset: number;
  clearance: number;
}

export interface DriveCourse {
  length: number;
  samples: DriveSample[];
  stops: number[]; // Path stations. Only the braking test requires space to dwell.
  turns: { id: string; start: number; end: number }[];
}

type Network = ReturnType<typeof compileNetwork>;
type Vehicle = typeof vehicles[number];
type Lane = ReturnType<typeof directedLanes>[number];
interface Leg {
  lane: Lane;
  road: Road;
  start: number;
  end: number;
  sign: number;
}

function angle(a: Point, b: Point) {
  return Math.atan2(a.x * b.z - a.z * b.x, a.x * b.x + a.z * b.z);
}

function delta(a: number, b: number) {
  return Math.atan2(Math.sin(b - a), Math.cos(b - a));
}

// Use the same circuit for every driver. Each back edge closes one simple
// cycle in the sorted road graph. Prefer the one enclosing the most area.
// Reversing the cycle also switches each link to its other traffic lane.
function circuit(network: Network, direction: number) {
  const lanes = directedLanes(network);
  const roads = new Map(network.passages.map(p => [p.road.id, p.road]));
  const exits = new Map<string, Leg[]>();
  const reverse = new Map<Leg, Leg>();
  network.links.forEach((link, i) => {
    const road = roads.get(link.road)!;
    const pair = [1, -1].map((sign, j) => ({
      lane: lanes[2 * i + j], road, sign,
      start: sign > 0 ? link.start : link.end, end: sign > 0 ? link.end : link.start,
    }));
    for (const leg of pair) {
      reverse.set(leg, pair[leg === pair[0] ? 1 : 0]);
      const id = leg.lane.from;
      if (!exits.has(id)) exits.set(id, []);
      exits.get(id)!.push(leg);
    }
  });

  const seen = new Set<string>(), active = new Map<string, number>();
  const stack: Leg[] = [];
  let best: Leg[] = [], size = 0;
  function visit(id: string) {
    seen.add(id);
    active.set(id, stack.length);
    for (const edge of exits.get(id)!) {
      if (reverse.get(edge) === stack.at(-1)) continue;
      const to = edge.lane.to;
      stack.push(edge);
      if (!seen.has(to)) visit(to);
      else if (active.has(to)) {
        const loop = stack.slice(active.get(to));
        const path = loop.flatMap(l => l.lane.points);
        const area = path.reduce((sum, a, i) => {
          const b = path[(i + 1) % path.length];
          return sum + a.x * b.z - a.z * b.x;
        }, 0);
        if (Math.abs(area) > size) {
          size = Math.abs(area);
          best = Math.sign(area) === direction ? loop : loop.reverse().map(e => reverse.get(e)!);
        }
      }
      stack.pop();
    }
    active.delete(id);
  }
  for (const id of exits.keys()) if (!seen.has(id)) visit(id);
  if (!best.length) throw new Error('Vehicles need a closed loop. Connect the roads or choose Road lab.');
  return best;
}

type Pose = Pick<DriveSample, 'x' | 'z' | 'heading' | 'offset'>;
const reportLimit = 12; // metres, even in a wide-open intersection
const reuseDistance = 8;

// Project both end boxes onto the sidewalk normals and the first vehicle's
// axes. A single separating plane must clear the entire interval. The
// outermost corner can bulge beyond its chord by at most R × angle² / 8.
function sweepGap(a: Pose, b: Pose, vehicle: Vehicle, tiles: Rect[], limit = reportLimit) {
  const half = vehicle.width / 2, nose = vehicle.wheelbase + vehicle.front;
  const reach = Math.hypot(nose, half);
  const ax = Math.cos(a.heading), az = Math.sin(a.heading);
  const bx = Math.cos(b.heading), bz = Math.sin(b.heading);
  function support(dx: number, dz: number) {
    const extent = (p: Pose, x: number, z: number) => {
      const f = dx * x + dz * z;
      return p.x * dx + p.z * dz + Math.max(nose * f, -vehicle.rear * f) + half * Math.abs(dx * z - dz * x);
    };
    return Math.max(extent(a, ax, az), extent(b, bx, bz));
  }
  const left = -support(-ax, -az), right = support(ax, az);
  const low = -support(az, -ax), high = support(-az, ax);
  const step = Math.hypot(b.x - a.x, b.z - a.z);
  const margin = reach + step;
  let gap = limit;
  for (const tile of tiles) {
    const r = margin + gap;
    if (a.x + r < tile.minX || a.x - r > tile.maxX || a.z + r < tile.minZ || a.z - r > tile.maxZ) continue;
    let back = Infinity, front = -Infinity, min = Infinity, max = -Infinity;
    for (const p of corners(tile)) {
      const x = p.x * ax + p.z * az, z = p.z * ax - p.x * az;
      back = Math.min(back, x); front = Math.max(front, x);
      min = Math.min(min, z); max = Math.max(max, z);
    }
    let bound = Math.max(back - right, left - front, min - high, low - max);
    if (bound >= gap) continue;
    for (const plane of planes(tile)) {
      bound = Math.max(bound, -support(-plane.x, -plane.z) - plane.d);
    }
    gap = Math.min(gap, bound);
  }
  // Include the rear axle's interpolated bow away from its chord.
  const turn = Math.abs(delta(a.heading, b.heading));
  return gap - (reach * turn * turn + step * turn) / 8;
}

// A tangent cubic joins the actual right-hand lane endpoints of rotated
// and curved editor pieces. The same steering and body tests as a road
// section below decide whether the turn fits.
function join(a: Pose, b: Pose, append: (p: Pose) => void) {
  const span = Math.hypot(b.x - a.x, b.z - a.z);
  const arm = span / (3 * Math.cos(delta(a.heading, b.heading) / 4) ** 2);
  // Allow the front overhang to straighten earlier on the exit of a
  // left turn. For shallow bends keep the nominal circular handles.
  const left = Math.min(1, Math.max(0, -delta(a.heading, b.heading) / (Math.PI / 2))) ** 2;
  const entry = arm * (1 + .2 * left), exit = arm * (1 + .9 * left);
  const c = { x: a.x + entry * Math.cos(a.heading), z: a.z + entry * Math.sin(a.heading) };
  const d = { x: b.x - exit * Math.cos(b.heading), z: b.z - exit * Math.sin(b.heading) };
  const n = Math.ceil(6 * arm / .25);
  for (let i = 1; i < n; i++) {
    const t = i / n, u = 1 - t;
    const x = u ** 3 * a.x + 3 * u * t * (u * c.x + t * d.x) + t ** 3 * b.x;
    const z = u ** 3 * a.z + 3 * u * t * (u * c.z + t * d.z) + t ** 3 * b.z;
    const dx = u * u * (c.x - a.x) + 2 * u * t * (d.x - c.x) + t * t * (b.x - d.x);
    const dz = u * u * (c.z - a.z) + 2 * u * t * (d.z - c.z) + t * t * (b.z - d.z);
    append({ x, z, heading: Math.atan2(dz, dx), offset: 0 });
  }
  append(b);
}

function roadPose(leg: Leg, at: number, offset = 0): Pose {
  const { road, sign } = leg;
  const side = road.axis === 'x' ? sign : -sign;
  const centre = streetPoint(road, at, 0), right = streetPoint(road, at, side);
  const p = streetPoint(road, at, side * (laneWidth / 2 + offset));
  return { ...p, heading: Math.atan2(centre.x - right.x, right.z - centre.z), offset };
}

export function compileDriveCourse(map: IslandMap, profile: number, direction: 1 | -1, seed: number, id: number, plannedStops = true): DriveCourse {
  const network = compileNetwork(map.roads), vehicle = vehicles[profile];
  const loop = circuit(network, direction);
  const maxCurve = Math.tan(vehicle.lock * Math.PI / 180) / vehicle.wheelbase;
  const samples: DriveSample[] = [], turns: DriveCourse['turns'] = [], stops: number[] = [];
  let length = 0;
  // Reuse a local set of tiles while the axle stays in the same area.
  const radius = Math.hypot(vehicle.wheelbase + vehicle.front, vehicle.width / 2);
  const range = reportLimit + reuseDistance + radius + .5;
  let origin: Point | undefined, nearby: Rect[] = [], opposing: Rect[] = [];
  function append(p: Pose) {
    const prev = samples.at(-1);
    if (prev) {
      const step = Math.hypot(p.x - prev.x, p.z - prev.z);
      if (step < 1e-6) return;
      length += step;
      prev.curvature = delta(prev.heading, p.heading) / step;
      if (step > .5 || Math.abs(prev.curvature) > maxCurve) {
        throw new Error(vehicle.name + ' needs a wider turn. Try Road lab.');
      }
      if (!origin || Math.hypot(p.x - origin.x, p.z - origin.z) > reuseDistance) {
        origin = prev;
        const near = (t: Rect) => t.minX < prev.x + range && t.maxX > prev.x - range &&
          t.minZ < prev.z + range && t.maxZ > prev.z - range;
        nearby = network.sidewalks.filter(near);
        opposing = oppositeLanes.filter(near);
      }
      prev.clearance = sweepGap(prev, p, vehicle, nearby);
      if (!(sweepGap(prev, p, vehicle, opposing, .1) > 0)) {
        throw new Error(vehicle.name + ' needs a gentler bend to stay in its lane. Try Road lab.');
      }
      if (!(prev.clearance > 0)) throw new Error(vehicle.name + ' would clip the sidewalk. Try a gentler loop or Road lab.');
    }
    samples.push({ ...p, distance: length, curvature: 0, clearance: 0 });
  }

  const joins = loop.map((leg, i) => {
    const next = loop[(i + 1) % loop.length], key = leg.lane.to;
    const junction = network.junctions.find(j => j.id === key);
    const change = angle(leg.lane.endHeading, next.lane.heading);
    const turn = Math.abs(change) > .001;
    const custom = network.pathJoins.find(j => j.id === key);
    const trim = junction ? stopDistance : turn ? Math.max(22, custom?.reach ?? 0) : 0;
    return { junction, turn, trim, right: change > 0, reach: custom?.reach ?? 0 };
  });
  // A long nose can cross the centreline on a bend despite clearing
  // every kerb. Between turns the opposing lane must stay clear as well.
  const laneEnd = (j: typeof joins[number]) => j.junction ? junctionReach : j.trim;
  const oppositeLanes = loop.flatMap(({ road, sign, start, end }, i) => {
    const a = start + sign * laneEnd(joins.at(i - 1)!);
    const b = end - sign * laneEnd(joins[i]);
    const side = road.axis === 'x' ? -sign : sign;
    return roadSections(road, 0, side * laneWidth, Math.min(a, b), Math.max(a, b));
  });
  const preferred = 2 * sample(seed, id, 0, 10) - 1;
  for (let i = 0; i < loop.length; i++) {
    const leg = loop[i], next = loop[(i + 1) % loop.length];
    const { road, sign, lane } = leg;
    const { junction, turn, trim } = joins[i];
    const pre = joins.at(i - 1)!.trim;
    const start = leg.start + pre * sign, end = leg.end - trim * sign;
    const run = sign * (end - start);
    if (run < 1) throw new Error('Give vehicles more room between turns or choose Road lab.');

    // A seeded side preference and small, slow adjustments per link.
    // Centre before the turn, with less room to roam on curved roads.
    const curved = road.bend || road.path && road.path.kind !== 'line';
    const amplitude = biasLimit(vehicle) * (curved ? .12 : .63) * Math.min(1, (run / 45) ** 2);
    const phase = sample(seed, id, i, 11) * 2 * Math.PI;
    function pose(u: number) {
      const edge = Math.min(25, run / 2);
      const ramp = Math.sin(Math.PI * Math.min(edge, u, run - u) / (2 * edge)) ** 2;
      const shift = ramp ? amplitude * ramp * (.6 * preferred + .4 * Math.sin(phase + u / 14)) : 0;
      return roadPose(leg, start + sign * u, shift);
    }
    const stripes = network.passages.find(p => p.road.id === road.id)!.offsets;
    const before = Math.max(12, joins.at(i - 1)!.reach - pre + 8);
    const after = Math.max(12, joins[i].reach - trim + 8);
    const n = Math.ceil(run / .2);
    let best = Infinity, stop = 0;
    for (let k = 0; k <= n; k++) {
      const u = k === n ? run : run * k / n, p = pose(u);
      if (k > 0 && k < n) {
        const h = Math.min(.01, u, run - u);
        const a = pose(u - h), b = pose(u + h);
        p.heading = Math.atan2(b.z - a.z, b.x - a.x);
      }
      append(p);
      const score = Math.abs(u - run / 2);
      // Ordinary trips pass the middle of the link at road speed. Only
      // scheduled test stops need room away from crossings and junctions.
      if (score < best && (!plannedStops || (u > before && run - u > after &&
          stripes.every(o => Math.abs(start + sign * u - o) > crossingWidth / 2 + 8)))) {
        best = score;
        stop = length;
      }
    }
    if (best < Infinity) stops.push(stop);

    const from = length;
    if (junction) {
      const movement = movements([lane, next.lane], junction)[0];
      const path = sweep(network, movement, vehicle);
      if (path.issues.length) throw new Error(vehicle.name + ' cannot make turn ' + junction.id);
      for (const { p, heading } of path.samples) append({ ...p, heading: Math.atan2(heading.z, heading.x), offset: 0 });
    } else if (turn) {
      // Right turns round a short inside kerb. Left turns have to
      // cross the intersection and straighten before their exit.
      const corner = joins[i].right ? cornerRadius : trim;
      const steps = Math.ceil((trim - corner) / .2);
      for (let k = 1; k <= steps; k++) {
        append(roadPose(leg, end + sign * (trim - corner) * k / steps));
      }
      join(samples.at(-1)!, roadPose(next, next.start + next.sign * corner), append);
      for (let k = 1; k <= steps; k++) {
        append(roadPose(next, next.start + next.sign * (corner + (trim - corner) * k / steps)));
      }
    }
    if (turn) turns.push({ id: lane.to, start: from, end: length });
  }
  append(samples[0]);
  Object.assign(samples.at(-1)!, samples[0], { distance: length });
  if (stops.length < 2) throw new Error('Add longer stretches clear of junctions and crosswalks or try Road lab.');
  return { samples, length, stops, turns };
}

export function sampleCourse({ samples, length }: DriveCourse, distance: number): DriveSample {
  distance %= length;
  if (distance < 0) distance += length;
  let low = 0, high = samples.length - 1;
  while (high > low + 1) {
    const mid = (low + high) >>> 1;
    if (samples[mid].distance > distance) high = mid;
    else low = mid;
  }
  const a = samples[low], b = samples[high], f = (distance - a.distance) / (b.distance - a.distance);
  // Second-order circular interpolation. The rear axle follows the turn
  // between poses as well, with maximum bow at the midpoint.
  const turn = a.curvature * (b.distance - a.distance), bow = turn * f * (1 - f) / 2;
  const dx = b.x - a.x, dz = b.z - a.z;
  return {
    x: a.x + dx * f + dz * bow, z: a.z + dz * f - dx * bow, distance,
    heading: a.heading + turn * f, curvature: a.curvature,
    offset: a.offset + (b.offset - a.offset) * f, clearance: a.clearance,
  };
}
