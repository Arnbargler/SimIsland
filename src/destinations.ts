import { busLayouts, type BusRoute } from './busLayout.js';
import { busModel, busPath, type BusPath } from './busPath.js';
import type { TripPlan } from './drive.js';
import { driveCrossings, footprint, startingSpace, type DriveCrossing } from './roadSpace.js';
import { concatenate, lanePiece, roadGraph, sampleCourse, turnPiece, type DriveCourse } from './driveCourse.js';
import { overlaps } from './geometry.js';
import { bounds, lotGeometry, type IslandMap } from './map.js';
import { roadStation, streetPoint, outerLane, type compileNetwork } from './network.js';
import { parkingLayouts, type ParkingLayout } from './parkingLayout.js';
import { parkingGate } from './parkingPath.js';
import { sample } from './sample.js';
import { addTurnarounds } from './turnaround.js';
import { vehicles } from './turns.js';
import { containsPadPoint } from './walking.js';
import type { Point, Rect } from './world.js';

type Network = ReturnType<typeof compileNetwork>;
type Movement = NonNullable<DriveCourse['junctions']>[number];
interface Piece { course: DriveCourse; crossings: DriveCrossing[] }
interface Lane {
  id: string;
  road: number;
  sign: number;
  index: number;
  paths: Piece[];
  exits: Map<string, Piece & { movement: Movement }>;
  group: number;
}
interface Target { stop?: number; lot?: number; lane: string; station: number; label: string }
interface Graph {
  parking?: Map<number, ParkingLayout>;
  busPaths?: Map<number, BusPath>[];
  lanes: Map<string, Lane>;
  seed: number;
  profile: number;
  excludedEnds: number;
  roads: IslandMap['roads'];
  lots: { id: number; footprint: Rect; road: number; at: number; sign: number; label: string }[];
  targets: Target[][];
}
export interface Journey {
  graph: Graph;
  variant: number;
  target: Target;
  manual: boolean;
  alternative?: number;
  service?: { route: BusRoute; index: number; targets: Target[] };
}

// Partition by mutual reachability. An apparently legal turn into a road
// from which this vehicle cannot return must not strand the driver there.
function components(lanes: Map<string, Lane>) {
  const incoming = new Map<string, string[]>(), seen = new Set<string>(), order: string[] = [];
  for (const id of lanes.keys()) incoming.set(id, []);
  for (const lane of lanes.values()) for (const id of lane.exits.keys()) incoming.get(id)!.push(lane.id);
  function visit(id: string) {
    if (seen.has(id)) return;
    seen.add(id);
    for (const next of lanes.get(id)!.exits.keys()) visit(next);
    order.push(id);
  }
  for (const id of lanes.keys()) visit(id);
  let group = 0;
  for (const root of order.reverse()) {
    if (lanes.get(root)!.group) continue;
    const todo = [root];
    group++;
    while (todo.length) {
      const id = todo.pop()!, lane = lanes.get(id)!;
      if (lane.group) continue;
      lane.group = group;
      todo.push(...incoming.get(id)!);
    }
  }
  for (const lane of lanes.values()) {
    for (const id of lane.exits.keys()) if (lanes.get(id)!.group !== lane.group) lane.exits.delete(id);
  }
}

// Stop alongside the frontage. Keep the whole body out of connectors
// and painted crossings. Parking and access to the lot are later steps.
function targetOn(lane: Lane, variant: number, profile: number, label: string, point?: Point): Target | undefined {
  const { course, crossings } = lane.paths[variant], v = vehicles[profile];
  const s = course.samples;
  let best = Infinity, station = -1;
  for (let i = 0; i < s.length; i++) {
    const at = s.distance[i];
    if (at < v.rear + 2 || course.length - at < v.wheelbase + v.front + 2) continue;
    const d = point ? (s.x[i] - point.x) ** 2 + (s.z[i] - point.z) ** 2 : (at - course.length / 2) ** 2;
    if (d >= best || crossings.some(c => at >= c.entry - 1 && at <= c.exit + 1)) continue;
    best = d;
    station = at;
  }
  if (station >= 0 && (!point || best <= 36 ** 2)) return { lane: lane.id, station, label };
}

function frontage(graph: Graph, variant: number, roadId: number, at: number, sign: number, label: string) {
  const road = graph.roads.find(r => r.id === roadId)!;
  const point = streetPoint(road, at, (road.axis === 'x' ? sign : -sign) * outerLane(road));
  let nearest: Target | undefined, best = Infinity;
  for (const lane of graph.lanes.values()) {
    if (lane.road !== roadId || lane.sign !== sign || lane.index !== 0) continue;
    const target = targetOn(lane, variant, graph.profile, label, point);
    if (!target) continue;
    const p = sampleCourse(lane.paths[variant].course, target.station);
    const d = Math.hypot(p.x - point.x, p.z - point.z);
    if (d < best) { best = d; nearest = target; }
  }
  return nearest;
}

function clicked(graph: Graph, variant: number, p: Point) {
  if (!Number.isFinite(p?.x) || !Number.isFinite(p.z) ||
      p.x < bounds.minX || p.x > bounds.maxX || p.z < bounds.minZ || p.z > bounds.maxZ) return;
  const lot = graph.lots.find(l => containsPadPoint(l.footprint, p.x, p.z));
  if (lot && graph.parking) {
    const target = graph.targets[variant].find(t => t.lot === lot.id);
    if (!target) throw new Error('No safe parking approach to this lot for this vehicle. Choose another lot.');
    return target;
  }
  if (lot) return frontage(graph, variant, lot.road, lot.at, lot.sign, lot.label);
  let best = 12, result: Target | undefined;
  for (const road of graph.roads) {
    const at = roadStation(road, p), c = streetPoint(road, at, 0);
    const distance = Math.hypot(c.x - p.x, c.z - p.z);
    if (distance >= best) continue;
    best = distance;
    const right = streetPoint(road, at, road.axis === 'x' ? 1 : -1);
    const dot = (p.x - c.x) * (right.x - c.x) + (p.z - c.z) * (right.z - c.z);
    result = frontage(graph, variant, road.id, at, dot < 0 ? -1 : 1, 'Road ' + road.id);
  }
  return result;
}

function buildGraph(map: IslandMap, network: Network, profile: number, seed: number, ends: Set<string>, variants: number,
                    parking?: Map<number, ParkingLayout>) {
  const { exits, reverse } = roadGraph(network,map);
  const lanes = new Map<string, Lane>();
  function piece(course: DriveCourse): Piece {
    return { course, crossings: course.length ? driveCrossings({ course, profile }, network.crossings) : [] };
  }
  // A short link or a sharp connector can exclude one model while leaving
  // perfectly usable paths for the others. Never waive the sweep check.
  let failure: Error | undefined;
  for (const leg of reverse.keys()) {
    const paths: Piece[] = [];
    for (let v = 0; v < variants; v++) {
      try { paths.push(piece(lanePiece(network, leg, profile, seed, v + 1))); }
      catch (error) { if (!(error instanceof Error)) throw error; failure = error; }
    }
    if (!paths.length) continue;
    while (paths.length < variants) paths.push(paths[0]);
    lanes.set(leg.id, { id: leg.id, road: leg.road.id, sign: leg.sign, index:leg.lane.index, group: 0, paths, exits: new Map() });
  }
  for (const leg of reverse.keys()) {
    const lane = lanes.get(leg.id);
    if (!lane) continue;
    for (const next of exits.get(leg.lane.to)!) {
      const back = reverse.get(leg) === next;
      if (!lanes.has(next.id) || (back && (!ends.has(leg.lane.to) || leg.lane.index!==0))) continue;
      if(leg.road===next.road && leg.sign!==next.sign && !back) continue;
      if(leg.lane.to.startsWith('weave-')) {
        if(leg.sign!==next.sign || leg.road!==next.road) continue;
      } else if(!back && (leg.road.lanes===4 || next.road.lanes===4)){
        const a=leg.lane.endHeading,b=next.lane.heading;
        const turn=Math.atan2(a.x*b.z-a.z*b.x,a.x*b.x+a.z*b.z);
        if(Math.abs(turn)>.20){
          const left=turn<0;
          if(leg.road.lanes===4 && leg.lane.index!==Number(left)) continue;
          if(next.road.lanes===4 && next.lane.index!==Number(left)) continue;
        }else if(leg.road.lanes===4 && next.road.lanes===4 && leg.lane.index!==next.lane.index) continue;
      }
      try {
        const { course, movement } = turnPiece(network, leg, next, profile, back);
        lane.exits.set(next.id, { ...piece(course), movement });
      } catch (error) { if (!(error instanceof Error)) throw error; failure = error; }
    }
  }
  components(lanes);
  const graph: Graph = {
    parking, profile, seed, lanes, roads: map.roads, targets: [],
    excludedEnds: network.passages.reduce((n, p) => n + Number(p.openStart) + Number(p.openEnd), 0) - ends.size,
    lots: map.lots.map(lot => {
      const road = map.roads.find(r => r.id === lot.road)!;
      return { id: lot.id, footprint: lotGeometry(road, lot).footprint, road: lot.road, at: lot.offset,
        sign: road.axis === 'x' ? lot.side : -lot.side, label: 'Lot ' + lot.id };
    }),
  };
  for (let variant = 0; variant < variants; variant++) {
    const targets: Target[] = [];
    if (parking) {
      for (const site of parking.values()) for (const lane of lanes.values()) {
        if (!lane.exits.size || lane.road !== site.road || lane.sign !== site.sign || lane.index !== 0) continue;
        const { course, crossings } = lane.paths[variant];
        const station = parkingGate(site, course, profile);
        if (station === undefined || crossings.some(c => station > c.entry - 1 && station < c.exit + 1)) continue;
        targets.push({ lot: site.lot, label: 'Lot ' + site.lot, lane: lane.id, station });
        break;
      }
      if (!targets.length) throw new Error('No reachable driveways for ' + vehicles[profile].name + '. Try Parking lab or give lots more space.');
      graph.targets.push(targets);
      continue;
    }
    for (const lot of graph.lots) {
      const goal = frontage(graph, variant, lot.road, lot.at, lot.sign, lot.label);
      if (goal && lanes.get(goal.lane)!.exits.size) targets.push(goal);
    }
    for (const lane of lanes.values()) {
      if (!lane.exits.size) continue;
      const goal = targetOn(lane, variant, profile, 'Road ' + lane.road);
      if (goal) targets.push(goal);
    }
    if (!targets.length) throw failure ?? new Error('No safe return route. Leave room for turnarounds or connect the roads.');
    graph.targets.push(targets);
  }
  return graph;
}

// Dijkstra on directed lanes. The first edge pays only for the remaining
// approach, the last only to the actual goal. A destination behind us on
// the current lane requires a legal circuit back to that lane.
function shortest(graph: Graph, variant: number, from: string, after: number, goal: Target,
                  queues: Map<string, number>) {
  const origin = graph.lanes.get(from)!;
  if (origin.group !== graph.lanes.get(goal.lane)!.group) throw new Error('No return route to that destination.');
  if (from === goal.lane && goal.station >= after) return [from];
  const frontier = new Set<string>(), cost = new Map<string, number>(), prev = new Map<string, string>();
  function relax(lane: Lane, start: number) {
    for (const [id, turn] of lane.exits) {
      const next = graph.lanes.get(id)!;
      const length = id === goal.lane ? goal.station : next.paths[variant].course.length;
      const value = start + turn.course.length + length + (queues.get(id) ?? 0) + (turn.movement.weave ? 10 : 0);
      if (value >= (cost.get(id) ?? Infinity)) continue;
      cost.set(id, value);
      prev.set(id, lane.id);
      frontier.add(id);
    }
  }
  relax(origin, origin.paths[variant].course.length - after);
  while (frontier.size) {
    let best = Infinity, id = '';
    for (const key of frontier) if (cost.get(key)! < best) { best = cost.get(key)!; id = key; }
    if (id === goal.lane) {
      const path = [id];
      do { id = prev.get(id)!; path.push(id); } while (id !== from);
      return path.reverse();
    }
    frontier.delete(id);
    if (id !== from) relax(graph.lanes.get(id)!, best);
  }
  throw new Error('No safe route to that destination. Current trip retained.');
}

function assemble(graph: Graph, variant: number, ids: string[], target: Target, manual: boolean, prior?: TripPlan) {
  const links: NonNullable<DriveCourse['links']> = [], junctions: Movement[] = [];
  const parts: DriveCourse[] = [], crossings: DriveCrossing[] = [];
  let length = 0;
  function add(piece: Piece) {
    if (!piece.course.length) return;
    for (const c of piece.crossings) {
      const entry = length + c.entry, exit = length + c.exit;
      const tail = c.entry === 0 && crossings.find(t => t.area === c.area && t.exit === length);
      if (tail) tail.exit = exit;
      else crossings.push({ ...c, entry, exit });
    }
    parts.push(piece.course);
    length += piece.course.length;
  }
  for (const [i, id] of ids.entries()) {
    const lane = graph.lanes.get(id)!;
    const start = length;
    add(lane.paths[variant]);
    links.push({ id, start, end: length });
    if (i + 1 === ids.length) break;
    const turn = lane.exits.get(ids[i + 1])!;
    const old = prior?.course.junctions?.[i];
    const movement = old && old.key === turn.movement.key && old.start === length ? old :
      { ...turn.movement, start: length, end: length + turn.course.length };
    junctions.push(movement);
    add(turn);
  }
  const stopAt = links.at(-1)!.start + target.station;
  // The last lane continues past the destination. Its later crossings
  // cannot claim priority over walkers or hold this driver at the goal.
  for (let i = crossings.length - 1; i >= 0; i--) if (crossings[i].entry > stopAt) crossings.splice(i, 1);
  // Keep an active crossing stop tied to its exact physical crossing if
  // the driver redirects while yielding or creeping through the stripes.
  if (prior?.crossings) for (const [i, c] of crossings.entries()) {
    const old = prior.crossings.find(t => t.area === c.area && t.entry === c.entry && t.exit === c.exit);
    if (old) crossings[i] = old;
  }
  const course: DriveCourse = { open: true, samples: concatenate(parts), length, links, junctions,
    turns: junctions.filter(m => m.turn !== 'straight'), stops: [stopAt] };
  return { course, crossings, journey: { graph, variant, target, manual } };
}

function automatic(graph: Graph, variant: number, from: string, at: number, id: number, trip: number,
                   queues: Map<string, number>) {
  const targets = graph.targets[variant], origin = graph.lanes.get(from)!;
  // Give part of the initial fleet a nearby errand so that short runs
  // exercise arrivals as well as cross-town driving.
  if (graph.parking && trip === 0 && id % 3 === 1) {
    const near = targets.filter(t => t.lane === from && t.station > at + 3).sort((a, b) => a.station - b.station)[0];
    if (near) return assemble(graph, variant, [from], near, false);
  }
  const first = Math.floor(sample(graph.seed, id, trip, 21) * targets.length);
  for (let i = 0; i < targets.length; i++) {
    const target = targets[(first + i) % targets.length];
    if (graph.lanes.get(target.lane)!.group !== origin.group || (target.lane === from &&
        (!graph.parking || Math.abs(target.station - at) < 1))) continue;
    return assemble(graph, variant, shortest(graph, variant, from, at, target, queues), target, false);
  }
  // A short spur might have only one legal stopping area in its component.
  const same = targets.find(t => t.lane === from)!;
  return assemble(graph, variant, shortest(graph, variant, from, at + 1, same, queues), same, false);
}

// Choose another reachable frontage only after discovering the problem
// at the first entrance. Nothing is claimed at the alternative either.
export function alternativeJourney(plan: TripPlan, queues: Map<string, number>,
                                   available: (site: ParkingLayout) => boolean) {
  const { graph, variant, target } = plan.journey!;
  const lane = graph.lanes.get(target.lane)!;
  const choices = graph.targets[variant].filter(t => t.lot !== target.lot &&
    graph.lanes.get(t.lane)!.group === lane.group);
  const here = graph.parking!.get(target.lot!)!.origin;
  const score = (t: Target) => {
    const p = graph.parking!.get(t.lot!)!.origin;
    return t.lane === target.lane && t.station > target.station ? t.station - target.station :
      Math.hypot(p.x - here.x, p.z - here.z) + 60;
  };
  choices.sort((a, b) => score(a) - score(b));
  const next = choices.find(t => available(graph.parking!.get(t.lot!)!)) ?? choices[0] ?? target;
  const path = shortest(graph, variant, target.lane, target.station + 1, next, queues);
  const trip = assemble(graph, variant, path, next, false);
  return { ...trip, start: target.station, journey: { ...trip.journey, alternative: target.lot } };
}

export function nextJourney(plan: TripPlan, id: number, trip: number, queues: Map<string, number>) {
  const { graph, variant, target } = plan.journey!;
  return { ...automatic(graph, variant, target.lane, target.station, id, trip, queues), start: target.station };
}

// Preserve the exact approach under the wheels and any movement that is
// already committed or too close to change under service braking.
export function redirectJourney(plan: TripPlan, at: number, braking: number, point: Point, queues: Map<string, number>) {
  const { graph, variant } = plan.journey!;
  const target = clicked(graph, variant, point);
  if (!target) throw new Error('Choose a road lane or a lot with a clear stopping point.');
  const links = plan.course.links!, v = vehicles[plan.profile];
  let i = 0;
  while (i + 1 < links.length && links[i].end <= at + braking + v.wheelbase + v.front + 2) i++;
  const prefix = links.slice(0, i).map(l => l.id);
  const rest = shortest(graph, variant, links[i].id, at - links[i].start + braking + 1, target, queues);
  return { ...assemble(graph, variant, [...prefix, ...rest], target, true, plan), start: at };
}

// Preserve the exact course under the wheels. Only choose a different
// exit of the next marked-in-the-graph weave section; reroute to the SAME
// destination, including the required curb lane for a bus or driveway.
export function changeLaneJourney(plan: TripPlan, at: number, braking: number, queues: Map<string,number>) {
  const {graph,variant,target,manual,service}=plan.journey!;
  const links=plan.course.links!;
  const i=links.findIndex(l=>l.start<=at && l.end>=at);
  if(i<0 || i+1>=links.length) return;
  const here=links[i], ahead=plan.course.junctions![i];
  const v=vehicles[plan.profile];
  if(!ahead.id.startsWith('weave-') || ahead.weave ||
      here.end-at < braking+v.wheelbase+v.front+3 || here.end-at>75) return;
  const lane=graph.lanes.get(here.id)!;
  const alternative=[...lane.exits].find(([,t])=>t.movement.weave);
  if(!alternative) return;
  try{
    const next=alternative[0];
    const rest=shortest(graph,variant,next,0,target,queues);
    const route=assemble(graph,variant,[...links.slice(0,i+1).map(l=>l.id),...rest],target,manual,plan);
    // Don't pass if it requires circling the block or missing a turn.
    if(route.course.stops[0]>plan.course.stops[0]+35) return;
    return {...route,start:at,journey:{...route.journey,service}};
  }catch{return;}
}

export function busNext(plan: TripPlan, queues: Map<string,number>) {
  const {graph,variant,target,service}=plan.journey!;
  const index=(service!.index+1)%service!.targets.length;
  const next=service!.targets[index], start=graph.busPaths![variant].get(target.stop!)!.departure;
  const trip=assemble(graph,variant,shortest(graph,variant,target.lane,start,next,queues),next,false);
  return {...trip,start,journey:{...trip.journey,service:{...service!,index}}};
}

export function buildJourneys(map: IslandMap, network: Network, seed: number, count: number, profile: number, enableParking?: boolean, enableTransit?: boolean) {
  const ends = addTurnarounds(map, network);
  const parking = enableParking ? parkingLayouts(map) : undefined;
  const services = enableTransit ? (map.busRoutes ?? []).flatMap(route => Array.from({length:route.buses},()=>route)) : [];
  if (enableTransit && (!services.length || services.length > count)) throw new Error('Transit needs bus routes and enough vehicles for every scheduled bus.');
  const serviceGraph = services.length ? buildGraph(map,network,busModel,seed,ends,1) : undefined;
  const busTargets = new Map<number,Target>();
  if(serviceGraph) {
    const paths = new Map<number,BusPath>();
    for(const site of busLayouts(map)) for(const lane of serviceGraph.lanes.values()){
      if(lane.road!==site.stop.road || lane.sign!==site.sign || lane.index!==0 || !lane.exits.size) continue;
      const path=busPath(site,lane.paths[0].course);
      if(!path) continue;
      paths.set(site.stop.id,path);
      busTargets.set(site.stop.id,{stop:site.stop.id,lane:lane.id,station:path.station,label:'Bus stop ' + site.stop.id});
      break;
    }
    serviceGraph.busPaths=[paths];
    for(const route of map.busRoutes!) {
      const targets=route.stops.map(id=>busTargets.get(id));
      if(targets.some(t=>!t)) throw new Error('Route '+route.id+' has a bus stop without a safe minibus approach.');
      const ts=targets as Target[];
      for(let i=0;i<ts.length;i++) shortest(serviceGraph,0,ts[i].lane,paths.get(ts[i].stop!)!.departure,ts[(i+1)%ts.length],new Map());
    }
  }
  const graphs = new Map<number, Graph>();
  const space = startingSpace(), starts: Rect[] = [];
  const result = [];
  for (let i = 0; i < count; i++) {
    const service=services[i];
    const model = service ? busModel : profile === -1 ? i % vehicles.length : profile;
    if (!service && !graphs.has(model)) graphs.set(model, buildGraph(map, network, model, seed, ends, count > 1 ? 2 : 1, parking));
    const graph = service ? serviceGraph! : graphs.get(model)!;
    const variant = i % graph.targets.length;
    const targets = service?.stops.map(id=>busTargets.get(id)!);
    const candidates = [...graph.lanes.values()].filter(lane => lane.exits.size &&
      (targets ?? graph.targets[variant]).some(t => graph.lanes.get(t.lane)!.group === lane.group));
    const first = Math.floor(sample(seed, i + 1, 0, 20) * candidates.length);
    let placed = false;
    for (let k = 0; k < candidates.length; k++) {
      const lane = candidates[(first + k) % candidates.length], path = lane.paths[variant];
      const links = [{ id: lane.id, start: 0, end: path.course.length }];
      const start = space({ ...path.course, links }, model, path.crossings);
      if (start === undefined) continue;
      const body = footprint(sampleCourse(path.course, start), model);
      if (starts.some(other => overlaps(body, other, .2))) continue;
      const index = service ? i % targets!.length : 0;
      const route = service ? assemble(graph,variant,shortest(graph,variant,lane.id,start,targets![index],new Map()),targets![index],false)
        : automatic(graph, variant, lane.id, start, i + 1, 0, new Map());
      const journey: Journey = service ? {...route.journey,service:{route:service,index,targets:targets!}} : route.journey;
      starts.push(body);
      result.push({ model, start, ...route, journey });
      placed = true;
      break;
    }
    if (!placed) throw new Error(`Only ${i} of ${count} vehicles found clear starting space on return routes. Try fewer vehicles.`);
  }
  return result;
}
