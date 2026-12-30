import type { IslandMap } from './map.js';
import { corners, planes } from './geometry.js';
import {
  compileNetwork, cornerRadius, crossingWidth, junctionReach, laneWidth, outerLane, laneTrim, roadSections,
  stopDistance, streetPoint, type Road,
} from './network.js';
import { directedLanes, movements, sweep, vehicles, biasLimit } from './turns.js';
import { turnaroundPath } from './turnaround.js';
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

// A large fleet can have millions of stations. Keep one transferable buffer
// per course, with full precision for both replay and swept-body checks.
type Stations = { [K in keyof DriveSample]: Float64Array<ArrayBuffer> } & { length: number };

function columns(length: number): Stations {
  const data = new Float64Array(7 * length);
  const column = (k: number) => data.subarray(k * length, (k + 1) * length);
  const x = column(0), z = column(1), distance = column(2), heading = column(3);
  const curvature = column(4), offset = column(5), clearance = column(6);
  return { x, z, distance, heading, curvature, offset, clearance, length };
}

export function pack(points: DriveSample[]): Stations {
  const result = columns(points.length);
  const { x, z, distance, heading, curvature, offset, clearance } = result;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    x[i] = p.x; z[i] = p.z; distance[i] = p.distance; heading[i] = p.heading;
    curvature[i] = p.curvature; offset[i] = p.offset; clearance[i] = p.clearance;
  }
  return result;
}

// Each adjacent pair shares exactly one tangent pose. The following
// piece owns the curvature and swept clearance of the outgoing interval.
export function concatenate(parts: DriveCourse[]) {
  const out = columns(1 + parts.reduce((n, p) => n + p.samples.length - 1, 0));
  let index = 0, at = 0;
  for (const { samples, length } of parts) {
    for (const key of ['x', 'z', 'heading', 'curvature', 'offset', 'clearance'] as const) {
      out[key].set(samples[key], index);
    }
    for (let k = 0; k < samples.length; k++) out.distance[index + k] = at + samples.distance[k];
    at += length;
    index += samples.length - 1;
  }
  return out;
}

function segmentAt(stations: Float64Array, distance: number) {
  let low = 0, high = stations.length - 1;
  while (high > low + 1) {
    const mid = (low + high) >>> 1;
    if (stations[mid] > distance) high = mid;
    else low = mid;
  }
  return low;
}

// Read exact compiler poses, including the repeated point at the lap seam.
export function coursePoints(s: Stations, start = 0, end = Infinity): DriveSample[] {
  const points: DriveSample[] = [];
  for (let i = segmentAt(s.distance, start); i < s.length && s.distance[i] <= end; i++) {
    if (s.distance[i] >= start) points.push({
      x: s.x[i], z: s.z[i], distance: s.distance[i], heading: s.heading[i],
      curvature: s.curvature[i], offset: s.offset[i], clearance: s.clearance[i],
    });
  }
  return points;
}

export interface DriveCourse {
  open?: boolean;
  length: number;
  samples: Stations;
  stops: number[]; // Path stations. Only the braking test requires space to dwell.
  turns: { id: string; start: number; end: number }[];
  links?: { id: string; start: number; end: number }[];
  junctions?: {
    id: string; start: number; end: number; from: string; to: string; turn: 'left' | 'right' | 'straight' | 'turnaround';
    key?: string;
    weave?: boolean;
    inset?: number; // Distance from the stop line to the start of the rounded kerb.
  }[];
}

type Network = ReturnType<typeof compileNetwork>;
type Vehicle = typeof vehicles[number];
type Lane = ReturnType<typeof directedLanes>[number];
export interface Leg {
  id: string;
  lane: Lane;
  road: Road;
  start: number;
  end: number;
  sign: number;
}
export type DriveCircuit = readonly Leg[];

function angle(a: Point, b: Point) {
  return Math.atan2(a.x * b.z - a.z * b.x, a.x * b.x + a.z * b.z);
}

function delta(a: number, b: number) {
  return Math.atan2(Math.sin(b - a), Math.cos(b - a));
}

// Split long clear straight runs at optional lane-change sections.
 // These are graph nodes only: no crosswalk, stop sign or physical seam.
export function roadGraph(network: Network, map?: IslandMap) {
  if (map) {
    const links = network.links.flatMap(link => {
      const road=network.passages.find(p=>p.road.id===link.road)!.road;
      if(road.lanes!==4 || road.bend || road.path && road.path.kind!=='line') return [link];
      const protectedAt = [
        ...network.crossings.filter(c=>c.road===road.id).map(c=>({at:c.offset,margin:26})),
        ...map.lots.filter(l=>l.road===road.id).map(l=>({at:l.offset,margin:28+Math.min(l.width/2,40)})),
        ...(map.busStops??[]).filter(s=>s.road===road.id).map(s=>({at:s.offset,margin:60})),
      ];
      const from=link.start+laneTrim(network,link.from), to=link.end-laneTrim(network,link.to);
      const out: typeof network.links=[];
      let previous=link.from, start=link.start, last=from;
      for(let at=from+50;at<=to-50;at+=5){
        if(at-last< (last===from?50:86) || protectedAt.some(p=>Math.abs(at-p.at)<p.margin)) continue;
        const id='weave-'+road.id+'-'+Number(at.toFixed(5));
        out.push({...link,from:previous,to:id,start,end:at});
        previous=id;start=at;last=at;
      }
      out.push({...link,from:previous,start});
      return out;
    });
    network={...network,links};
  }
  const lanes = directedLanes(network,0,!!map);
  const roads = new Map(network.passages.map(p => [p.road.id, p.road]));
  const exits = new Map<string, Leg[]>();
  const reverse = new Map<Leg, Leg>();
  let index=0;
  network.links.forEach(link => {
    const road = roads.get(link.road)!;
    const pair = [1, -1].flatMap(sign => (map && road.lanes===4?[0,1]:[0]).map(n=>({
      id: sign * road.id + '/' + (sign > 0 ? link.from : link.to)+(n?'/inner':''),
      lane: lanes[index++], road, sign,
      start: sign > 0 ? link.start : link.end, end: sign > 0 ? link.end : link.start,
    })));
    for (const leg of pair) {
      reverse.set(leg, pair.find(p=>p.sign!==leg.sign&&p.lane.index===leg.lane.index)!);
      const id = leg.lane.from;
      if (!exits.has(id)) exits.set(id, []);
      exits.get(id)!.push(leg);
    }
  });
  return { exits, reverse };
}

function signedArea(loop: Leg[]) {
  const path = loop.flatMap(l => l.lane.points);
  return path.reduce((sum, a, i) => {
    const b = path[(i + 1) % path.length];
    return sum + a.x * b.z - a.z * b.x;
  }, 0);
}

// Keep the original back-edge traversal and starting station for old replays.
function circuit({ exits, reverse }: ReturnType<typeof roadGraph>, direction: number) {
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
        const area = signedArea(loop);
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

// Close a link or a through movement using the fewest other links.
// This includes inner blocks without enumerating every possible loop
// through a grid. Never return on the same stretch or revisit a node.
export function driveCircuits(map: IslandMap, direction: 1 | -1, network = compileNetwork(map.roads)): DriveCircuit[] {
  const graph = roadGraph(network), { exits, reverse } = graph;
  const first = circuit(graph, direction);
  const key = (loop: Leg[]) => loop.map(l => l.id).sort().join('|');
  const routes = new Map([[key(first), first]]);
  function close(leg: Leg, through?: Leg) {
    const from = leg.lane.from, to = (through ?? leg).lane.to;
    if (from === to || exits.get(to)!.length < 2 || exits.get(from)!.length < 2) return;
    const queue = [to], via = new Map<string, Leg>();
    for (const node of queue) {
      for (const next of exits.get(node)!) {
        const id = next.lane.to;
        if (next === reverse.get(leg) || id === to || id === leg.lane.to || via.has(id)) continue;
        via.set(id, next);
        queue.push(id);
      }
      if (via.has(from)) break;
    }
    if (!via.has(from)) return;
    const path: Leg[] = [];
    for (let id = from; id !== to;) {
      const edge = via.get(id)!;
      path.push(edge);
      id = edge.lane.from;
    }
    if (through) path.push(through);
    path.push(leg);
    const loop = path.reverse();
    const area = signedArea(loop);
    if (!area) return;
    const route = Math.sign(area) === direction ? loop : loop.reverse().map(e => reverse.get(e)!);
    const id = key(route);
    if (!routes.has(id)) routes.set(id, route);
  }
  for (const leg of reverse.keys()) if (leg.sign > 0) close(leg);
  // The shortest circuit containing a single link usually turns at
  // a four-way junction. Also exercise through traffic on both axes.
  for (const leg of reverse.keys()) {
    const choices = exits.get(leg.lane.to)!;
    if (leg.sign < 0 || choices.length < 3) continue;
    const through = choices.find(l => Math.abs(angle(leg.lane.endHeading, l.lane.heading)) <= .001);
    if (through) close(leg, through);
  }
  return [...routes.values()];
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
    const fa = dx * ax + dz * az, fb = dx * bx + dz * bz;
    return Math.max(
      a.x * dx + a.z * dz + Math.max(nose * fa, -vehicle.rear * fa) + half * Math.abs(dx * az - dz * ax),
      b.x * dx + b.z * dz + Math.max(nose * fb, -vehicle.rear * fb) + half * Math.abs(dx * bz - dz * bx),
    );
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
  const p = streetPoint(road, at, side * (outerLane(road) - leg.lane.index * laneWidth + offset));
  return { ...p, heading: Math.atan2(centre.x - right.x, right.z - centre.z), offset };
}

// The same steering, interpolation and swept-body checks compile both
// continuous test circuits and reusable pieces of a destination route.
function sampler(network: Network, vehicle: Vehicle, oppositeLanes: Rect[]) {
  const maxCurve = Math.tan(vehicle.lock * Math.PI / 180) / vehicle.wheelbase;
  const samples: DriveSample[] = [];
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
    samples.push({ x: p.x, z: p.z, heading: p.heading, offset: p.offset, distance: length, curvature: 0, clearance: 0 });
  }

  function finish(): DriveCourse {
    return { open: true, samples: pack(samples), length, turns: [], stops: [] };
  }
  return { append, samples, finish, get length() { return length; } };
}

function followLane(leg: Leg, vehicle: Vehicle, start: number, end: number, preferred: number,
                    phase: number, emit: (pose: Pose, u: number, run: number) => void) {
  const { road, sign } = leg;
  const run = sign * (end - start);
  if (run < 1) throw new Error('Give vehicles more room between turns or choose Road lab.');

  // A seeded side preference and small, slow adjustments per link.
  // Centre before the turn, with less room to roam on curved roads.
  const curved = road.bend || road.path && road.path.kind !== 'line';
  const amplitude = biasLimit(vehicle) * (curved ? .12 : .63) * Math.min(1, (run / 45) ** 2);
  function pose(u: number) {
    const edge = Math.min(25, run / 2);
    const ramp = Math.sin(Math.PI * Math.min(edge, u, run - u) / (2 * edge)) ** 2;
    const shift = ramp ? amplitude * ramp * (.6 * preferred + .4 * Math.sin(phase + u / 14)) : 0;
    return roadPose(leg, start + sign * u, shift);
  }
  const n = Math.ceil(run / .2);
  for (let k = 0; k <= n; k++) {
    const u = k === n ? run : run * k / n, p = pose(u);
    if (k > 0 && k < n) {
      const h = Math.min(.01, u, run - u);
      const a = pose(u - h), b = pose(u + h);
      p.heading = Math.atan2(b.z - a.z, b.x - a.x);
    }
    emit(p, u, run);
  }
}

function connect(network: Network, vehicle: Vehicle, leg: Leg, next: Leg, trim: number,
                 junction: Network['junctions'][number] | undefined, turn: boolean, right: boolean,
                 path: ReturnType<typeof sampler>) {
  const { sign, lane } = leg, end = leg.end - sign * trim;
  const { append } = path, last = () => path.samples.at(-1)!;
  if (junction) {
    const movement = movements([lane, next.lane], junction)[0];
    const path = sweep(network, movement, vehicle);
    if (path.issues.length) throw new Error(vehicle.name + ' cannot make turn ' + junction.id);
    for (const { p, heading } of path.samples) append({ ...p, heading: Math.atan2(heading.z, heading.x), offset: 0 });
  } else if (turn) {
    // Right turns round a short inside kerb. Left turns have to
    // cross the intersection and straighten before their exit.
    const corner = right && leg.road.lanes!==4 && next.road.lanes!==4 ? cornerRadius : trim;
    const steps = Math.ceil((trim - corner) / .2);
    for (let k = 1; k <= steps; k++) {
      append(roadPose(leg, end + sign * (trim - corner) * k / steps));
    }
    join(last(), roadPose(next, next.start + next.sign * corner), append);
    for (let k = 1; k <= steps; k++) {
      append(roadPose(next, next.start + next.sign * (corner + (trim - corner) * k / steps)));
    }
  } else if (trim) {
    // Follow the authored lane through the join, including branches
    // off a curved road whose lane tangent changes across the junction.
    const steps = Math.ceil(trim / .2);
    for (let k = 1; k <= steps; k++) append(roadPose(leg, end + sign * trim * k / steps));
    for (let k = 1; k <= steps; k++) append(roadPose(next, next.start + next.sign * trim * k / steps));
  }
}

// Every movement from the same approach starts at the same station.
export { laneTrim } from './network.js';

function opposing(leg: Leg, start: number, end: number) {
  const { road, sign } = leg;
  const side = road.axis === 'x' ? -sign : sign;
  return roadSections(road, 0, side * laneWidth, Math.min(start, end), Math.max(start, end));
}

export function lanePiece(network: Network, leg: Leg, profile: number, seed: number, variant: number) {
  const start = leg.start + leg.sign * laneTrim(network, leg.lane.from);
  const end = leg.end - leg.sign * laneTrim(network, leg.lane.to);
  const path = sampler(network, vehicles[profile], opposing(leg, start, end));
  followLane(leg, vehicles[profile], start, end, 2 * sample(seed, variant, 0, 10) - 1,
    sample(seed, variant, leg.road.id, 11) * 2 * Math.PI, path.append);
  return path.finish();
}

export function turnPiece(network: Network, leg: Leg, next: Leg, profile: number, reverse: boolean) {
  const id = leg.lane.to, trim = laneTrim(network, id);
  const junction = network.junctions.find(j => j.id === id);
  const change = angle(leg.lane.endHeading, next.lane.heading);
  const turn = Math.abs(change) > .001;
  const path = sampler(network, vehicles[profile], []);
  path.append(roadPose(leg, leg.end - leg.sign * trim));
  if (reverse) {
    for (const p of turnaroundPath(leg.road, leg.sign)) path.append(p);
  } else if (id.startsWith('weave-') && leg.lane.index !== next.lane.index ||
      !turn && outerLane(leg.road)-leg.lane.index*laneWidth !== outerLane(next.road)-next.lane.index*laneWidth) {
    join(path.samples.at(-1)!, roadPose(next,next.start+next.sign*trim),path.append);
  } else {
    connect(network, vehicles[profile], leg, next, trim, junction, turn, change > 0, path);
  }
  path.append(roadPose(next, next.start + next.sign * trim));
  const kind = reverse ? 'turnaround' : !turn ? 'straight' : change > 0 ? 'right' : 'left';
  const movement: NonNullable<DriveCourse['junctions']>[number] = {
    id, from: leg.id, to: next.id, start: 0, end: path.length, turn: kind,
    key: [leg.id, next.id, profile].join(':'), ...(id.startsWith('weave-') && {weave:leg.lane.index!==next.lane.index}), inset: junction ? stopDistance - junctionReach : 0,
  };
  return { course: path.finish(), movement };
}

export function compileDriveCourse(map: IslandMap, profile: number, direction: 1 | -1, seed: number, id: number,
    plannedStops = true, route?: DriveCircuit, network = compileNetwork(map.roads)): DriveCourse {
  const vehicle = vehicles[profile];
  const loop = route ?? circuit(roadGraph(network), direction);
  const links: NonNullable<DriveCourse['links']> = [], junctions: NonNullable<DriveCourse['junctions']> = [];
  const turns: DriveCourse['turns'] = [], stops: number[] = [];
  const joins = loop.map((leg, i) => {
    const next = loop[(i + 1) % loop.length], key = leg.lane.to;
    const junction = network.junctions.find(j => j.id === key);
    const change = angle(leg.lane.endHeading, next.lane.heading);
    const turn = Math.abs(change) > .001;
    const custom = network.pathJoins.find(j => j.id === key);
    // A through lane at an angled fork shares the same approach as a
    // turning vehicle. Only a continuation has no occupied junction.
    const movement = turn || (route && custom?.reach);
    const trim = junction ? stopDistance : movement ? Math.max(22, custom?.reach ?? 0) : 0;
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
  const path = sampler(network, vehicle, oppositeLanes);
  const { append, samples } = path;
  const preferred = 2 * sample(seed, id, 0, 10) - 1;
  for (let i = 0; i < loop.length; i++) {
    const leg = loop[i], next = loop[(i + 1) % loop.length];
    const { road, sign, lane } = leg;
    const { junction, turn, trim } = joins[i];
    const pre = joins.at(i - 1)!.trim;
    const start = leg.start + pre * sign, end = leg.end - trim * sign;
    const stripes = network.passages.find(p => p.road.id === road.id)!.offsets;
    const before = Math.max(12, joins.at(i - 1)!.reach - pre + 8);
    const after = Math.max(12, joins[i].reach - trim + 8);
    const entered = path.length;
    let best = Infinity, stop = 0;
    followLane(leg, vehicle, start, end, preferred, sample(seed, id, i, 11) * 2 * Math.PI, (p, u, run) => {
      append(p);
      const score = Math.abs(u - run / 2);
      // Ordinary trips pass the middle of the link at road speed. Only
      // scheduled test stops need room away from crossings and junctions.
      if (score < best && (!plannedStops || (u > before && run - u > after &&
          stripes.every(o => Math.abs(start + sign * u - o) > crossingWidth / 2 + 8)))) {
        best = score;
        stop = path.length;
      }
    });
    if (best < Infinity) stops.push(stop);

    const from = path.length;
    connect(network, vehicle, leg, next, trim, junction, turn, joins[i].right, path);
    const { length } = path;
    if (turn) turns.push({ id: lane.to, start: from, end: length });
    if (route) {
      links.push({ id: leg.id, start: entered, end: from });
      junctions.push({ id: lane.to, start: from, end: length, from: leg.id, to: next.id,
        turn: !turn ? 'straight' : joins[i].right ? 'right' : 'left',
        inset: junction ? stopDistance - junctionReach : 0 });
    }
  }
  append(samples[0]);
  const { length } = path;
  Object.assign(samples.at(-1)!, samples[0], { distance: length });
  if (stops.length < 2) throw new Error('Add longer stretches clear of junctions and crosswalks or try Road lab.');
  return { samples: pack(samples), length, stops, turns, ...(route && { links, junctions }) };
}

export function sampleCourse({ samples: s, length, open }: DriveCourse, distance: number, cursor?: { index: number }): DriveSample {
  if (open) distance = Math.min(length, Math.max(0, distance));
  else {
    distance %= length;
    if (distance < 0) distance += length;
  }
  // A driver's lookahead advances from the known segment. Random reads
  // and the first point after a lap wrap use a binary search.
  const stations = s.distance;
  let i: number;
  if (cursor && distance >= stations[cursor.index]) {
    i = cursor.index;
    while (i + 2 < s.length && stations[i + 1] <= distance) i++;
  } else i = segmentAt(stations, distance);
  if (cursor) cursor.index = i;
  const step = stations[i + 1] - stations[i], f = (distance - stations[i]) / step;
  // Second-order circular interpolation. The rear axle follows the turn
  // between poses as well, with maximum bow at the midpoint.
  const turn = s.curvature[i] * step, bow = turn * f * (1 - f) / 2;
  const dx = s.x[i + 1] - s.x[i], dz = s.z[i + 1] - s.z[i];
  return {
    x: s.x[i] + dx * f + dz * bow, z: s.z[i] + dz * f - dx * bow, distance,
    heading: s.heading[i] + turn * f, curvature: s.curvature[i],
    offset: s.offset[i] + (s.offset[i + 1] - s.offset[i]) * f, clearance: s.clearance[i],
  };
}
