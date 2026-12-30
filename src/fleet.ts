import { BusBays } from './busBays.js';
import type { Hash } from 'node:crypto';
import { ahead, footprint, type TripPlan } from './drive.js';
import { changeLaneJourney, nextJourney, redirectJourney } from './destinations.js';
import { Parking } from './parking.js';
import { Junctions } from './junctions.js';
import { sampleCourse } from './driveCourse.js';
import { overlaps } from './geometry.js';
import { bounds, type IslandMap } from './map.js';
import { TrafficControls } from './signals.js';
import type { CrossingSite } from './controls.js';
import { CONTROL_WAIT, HZ, type VehicleStats, type VehicleStatus } from './protocol.js';
import { vehicleBody, vehicles } from './turns.js';
import type { Point, Rect } from './world.js';

export interface FleetTraffic {
  // Input is a zero-based driver index. Blockers use shared, one-based IDs.
  obstacle(i: number): { gap: number; entity: number } | undefined;
  sweep(i: number, body: Rect): number;
  yielding?(i: number, entity: number): void;
  creeping?(i: number): boolean;
  readyToDepart?(i: number): boolean;
  parkingDwell?(): number;
  crossingOccupied?(site:CrossingSite): boolean;
}

// Deposit each ID into the nine cells from which it can be seen. Queries
// then visit nearby actors in the same ID order as a full scan, including
// across cell edges. Every caller still applies its own exact geometry.
const cellWidth = 81; // slightly larger than the 80 m following range
const cols = Math.ceil((bounds.maxX - bounds.minX) / cellWidth) + 2;
const rows = Math.ceil((bounds.maxZ - bounds.minZ) / cellWidth) + 2;
function cell(x: number, z: number) {
  const col = Math.floor((x - bounds.minX) / cellWidth);
  const row = Math.floor((z - bounds.minZ) / cellWidth);
  return 1 + Math.max(0, Math.min(cols - 3, col)) + cols * (1 + Math.max(0, Math.min(rows - 3, row)));
}

export class TrafficGrid {
  private readonly cells: number[][] = Array.from({ length: rows * cols }, () => []);
  private readonly all: number[];

  constructor(private readonly x: Float64Array, private readonly z: Float64Array) {
    this.all = Array.from(x.keys());
  }

  update() {
    for (const list of this.cells) list.length = 0;
    for (let i = 0; i < this.x.length; i++) {
      const at = cell(this.x[i], this.z[i]);
      for (let row = at - cols; row <= at + cols; row += cols) {
        for (let j = row - 1; j <= row + 1; j++) this.cells[j].push(i);
      }
    }
  }

  near(x: number, z: number, range: number) {
    return range < cellWidth ? this.cells[cell(x, z)] : this.all;
  }
}

const dt = 1 / HZ;
const emergency = 8; // m/s²
const degrees = 180 / Math.PI;
const stopping = (speed: number, deceleration: number) => speed ** 2 / (2 * deceleration);
export const minimumStop = (speed: number) => stopping(speed, emergency);

// Maximum next speed with enough room for this trapezoidal step AND a
// full service stop afterwards. Distances are along the rear axle path.
function approachSpeed(speed: number, gap: number, deceleration: number) {
  const half = .5 * dt * deceleration;
  return Math.max(0, Math.sqrt(Math.max(0, half ** 2 + 2 * deceleration * gap - 2 * half * speed)) - half);
}

// Work back from each bend in squared speed (v² = u² + 2as). Two passes
// also carry braking constraints across the arbitrary circuit seam.
function limits(plan: TripPlan) {
  const { samples } = plan.course;
  const n = samples.length - 1;
  const caps = new Float64Array(n).fill(plan.cruise ** 2);
  for (let k = (plan.course.open ? n : 2 * n) - 1; k >= 0; k--) {
    const i = k % n, next = (i + 1) % n;
    const distance = samples.distance[i + 1] - samples.distance[i];
    const curve = plan.lateral / Math.abs(samples.curvature[i]);
    if (plan.course.open && i === n - 1) { caps[i] = Math.min(caps[i], curve); continue; }
    caps[next] = Math.min(caps[next], curve);
    caps[i] = Math.min(caps[i], curve, caps[next] + 2 * plan.deceleration * distance);
  }
  return caps;
}

function driver(plan: TripPlan) {
  const pose = sampleCourse(plan.course, plan.start);
  const segment = plan.course.samples.distance.findIndex(d => d > pose.distance) - 1;
  return { plan, pose, segment, caps: limits(plan), speed: 0, destination: plan.destination, dwell: 0,
    odometer: 0, brakeAt: 0, brakeSpeed: 0, lastStop: undefined as VehicleStatus['lastStop'] };
}
type Driver = ReturnType<typeof driver>;

function remaining(d: Driver) {
  const { course } = d.plan;
  return ahead(course, d.pose.distance, course.stops[d.destination]);
}

// Compare rear axles in the follower's distance coordinate. The paths
// differ in length (especially for the fire engine's compound turns).
function leadGap(d: Driver, leader: Driver) {
  const course = d.plan.course;
  let distance = leader.pose.distance * course.length / leader.plan.course.length;
  for (let i = 0; i < 2; i++) {
    const p = sampleCourse(course, distance);
    distance += (leader.pose.x - p.x) * Math.cos(p.heading) + (leader.pose.z - p.z) * Math.sin(p.heading);
  }
  const v = vehicles[d.plan.profile];
  return ahead(course, d.pose.distance, (distance + course.length) % course.length)
    - v.wheelbase - v.front - vehicles[leader.plan.profile].rear - 2;
}

function motion(d: Driver, speed: number, blocker: number, stopLine = Infinity) {
  const { course, profile } = d.plan;
  const left = remaining(d);
  // A final braking step may use only part of the tick. Integrating
  // through the whole tick would creep past an occupied turn's entry.
  const distance = Math.min(d.plan.stops ? left : Infinity, stopLine, (speed + d.speed) * .5 * dt);
  const arrived = d.plan.stops ? !d.dwell && left - distance < 1e-8 && speed < 1e-5
    : distance > 0 && distance >= left;
  const stop = d.plan.stops && arrived;
  const pose = sampleCourse(course, stop ? course.stops[d.destination] : d.pose.distance + distance);
  const { samples } = course;
  let i = d.segment, clearance = samples.clearance[i], curve = Math.abs(samples.curvature[i]);
  // Include every crossed interval, even at the fastest cruise setting.
  while ((i + 2 < samples.length && samples.distance[i + 1] <= pose.distance) || samples.distance[i] > pose.distance) {
    i = (i + 1) % (samples.length - 1);
    clearance = Math.min(clearance, samples.clearance[i]);
    curve = Math.max(curve, Math.abs(samples.curvature[i]));
  }
  // Enclose translation and the maximum angular excursion of the farthest
  // corner over the whole step in the starting body's frame.
  const v = vehicles[profile], nose = v.wheelbase + v.front;
  const padding = (Math.hypot(nose, v.width / 2) + distance) * curve * distance;
  const heading = { x: Math.cos(d.pose.heading), z: Math.sin(d.pose.heading) };
  const sweep = vehicleBody(d.pose, heading, { ...v, width: v.width + 2 * padding,
    front: v.front + (d.plan.manoeuvre === 'reversing' ? 0 : distance) + padding,
    rear: v.rear + (d.plan.manoeuvre === 'reversing' ? distance : 0) + padding });
  return { pose, segment: i, speed: stop ? 0 : speed, distance, blocker, arrived, clearance, sweep };
}

export class Fleet {
  readonly drivers: Driver[];
  readonly x: Float64Array;
  readonly z: Float64Array;
  readonly headings: Float64Array;
  readonly braking: Uint8Array;
  readonly blockedBy: Int32Array;
  readonly waitTicks: Uint32Array;
  readonly trips: Uint32Array;
  tick = 0;
  completed = 0;
  moving = 0;
  private minClearance: number;
  private maxSpeed = 0;
  private safetyStops = 0;
  private redirects = 0;
  private laneReplans = 0;
  private readonly multilane: boolean;
  private readonly junctions?: Junctions;
  private readonly parking?: Parking;
  readonly busBays?: BusBays;
  readonly controls?:TrafficControls;
  private readonly grid: TrafficGrid;

  constructor(plans: TripPlan[],map?:IslandMap,archivedPedestrianTiming=false) {
    if(map?.controls?.length)this.controls=new TrafficControls(map,archivedPedestrianTiming);
    this.drivers = plans.map(driver);
    this.multilane=plans.some(p=>p.journey?.graph.roads.some(r=>r.lanes===4));
    if (plans.some(p=>p.journey?.graph.parking)) this.parking = new Parking(this.drivers);
    if (plans.some(p=>p.journey?.service)) this.busBays=new BusBays(this.drivers);
    if (plans[0].course.junctions) this.junctions = new Junctions(this.drivers,this.controls);
    this.x = Float64Array.from(this.drivers, d => d.pose.x);
    this.z = Float64Array.from(this.drivers, d => d.pose.z);
    this.grid = new TrafficGrid(this.x, this.z);
    this.headings = Float64Array.from(this.drivers, d => d.pose.heading);
    this.braking = new Uint8Array(plans.length);
    this.blockedBy = new Int32Array(plans.length);
    this.waitTicks = new Uint32Array(plans.length);
    this.trips = new Uint32Array(plans.length);
    this.minClearance = Math.min(...this.drivers.map(d => d.pose.clearance));
  }

  // A stopped queue adds an estimated delay expressed in metres of travel.
  // Sample it only when choosing a trip. Never abandon an active destination.
  private queues() {
    const queues = new Map<string, number>();
    for (const [i, d] of this.drivers.entries()) {
      if (!this.blockedBy[i]) continue;
      const lane = d.plan.course.links!.find(l => d.pose.distance >= l.start && d.pose.distance <= l.end);
      if (lane) queues.set(lane.id, (queues.get(lane.id) ?? 0) + 2 * d.plan.cruise);
    }
    return queues;
  }

  private install(i: number, trip: ReturnType<typeof nextJourney> | TripPlan) {
    const d = this.drivers[i];
    // Only the route and its local station change. Preserve velocity,
    // odometer, brake history, blockers and the current physical pose.
    d.plan = 'profile' in trip ? trip : { ...d.plan, ...trip };
    d.pose = { ...d.pose, distance: trip.start };
    d.segment = trip.course.samples.distance.findIndex(at => at > trip.start) - 1;
    d.caps = limits(d.plan);
    d.dwell = 0;
    this.junctions!.changed(i);
  }

  redirect(entity: number, point: Point) {
    const d = this.drivers[entity - 1];
    if (!d?.plan.journey) throw new Error('Select a vehicle in point-to-point mode.');
    if (d.plan.journey.service) throw new Error("A service bus follows its published route.");
    if (d.plan.manoeuvre) throw new Error('Wait until the vehicle has returned to the road.');
    const trip = redirectJourney(d.plan, d.pose.distance, stopping(d.speed, d.plan.deceleration), point, this.queues());
    this.install(entity - 1, trip);
    this.redirects++;
  }

  // Evaluate at staggered one-second intervals, not in the physics loop
  // for every actor. The lane switch is an ordinary swept connector and
  // carries junction admission/merge constraints. Never move an axle here.
  private considerPassing() {
    if (!this.junctions) return;
    for(let i=this.tick%HZ;i<this.drivers.length;i+=HZ){
      const d=this.drivers[i], plan=d.plan;
      if(!plan.journey || plan.manoeuvre || d.dwell || d.speed<.5 ||
          this.junctions.status(i)?.state==='committed') continue;
      const link=plan.course.links!.find(l=>l.start<=d.pose.distance&&l.end>=d.pose.distance);
      if(!link || !plan.journey.graph.lanes.get(link.id)?.exits.size) continue;
      const lane=plan.journey.graph.lanes.get(link.id)!;
      if(![...lane.exits.values()].some(t=>t.movement.weave)) continue;
      const c=Math.cos(d.pose.heading),s=Math.sin(d.pose.heading);
      // Only a physically slower leader in the same direction motivates
      // a pass. Check the neighbouring lane fore AND aft before selecting it.
      let leader=false, clear=true;
      const lateral=lane.index===0?-4:4;
      for(const j of this.grid.near(d.pose.x,d.pose.z,80)){
        if(j===i)continue;
        const o=this.drivers[j],dx=o.pose.x-d.pose.x,dz=o.pose.z-d.pose.z;
        const along=dx*c+dz*s,side=-dx*s+dz*c;
        if(Math.cos(o.pose.heading-d.pose.heading)<.8) continue;
        if(Math.abs(side)<1.8 && along>0 && along<55 &&
            o.speed+1.5<plan.cruise && o.speed<d.speed+1.5) leader=true;
        if(Math.abs(side-lateral)<2.5 && along>-Math.max(22,o.speed*2) && along<70) clear=false;
      }
      // Keep right after a pass when a clear outer lane is available.
      if((leader || lane.index===1) && clear){
        const trip=changeLaneJourney(plan,d.pose.distance,stopping(d.speed,plan.deceleration),this.queues());
        if(trip) {this.install(i,trip);this.laneReplans++;}
      }
    }
  }

  private propose(d: Driver, i: number, traffic?: FleetTraffic) {
    if (d.dwell) return motion(d, 0, 0);
    const { plan, pose, speed, caps } = d;
    const { course, deceleration } = plan;
    // A cautious start changes only the requested speed. Curves, queues,
    // pedestrians and swept-body checks can still bring it back to zero.
    const free = traffic?.creeping?.(i) ? Math.min(1, speed + .7 * dt)
      : Math.min(plan.cruise, speed + plan.acceleration * dt);
    // Preview the speed limit at the end of the proposed step.
    let j = d.segment;
    const preview = pose.distance + .5 * (free + speed) * dt;
    const next = course.open ? Math.min(preview, course.stops[0]) : preview % course.length;
    while ((j + 1 < caps.length && course.samples.distance[j + 1] <= next) || course.samples.distance[j] > next) j = (j + 1) % caps.length;
    const fraction = (next - course.samples.distance[j]) / (course.samples.distance[j + 1] - course.samples.distance[j]);
    const bend = Math.sqrt(caps[j] * (1 - fraction) + caps[(j + 1) % caps.length] * fraction);
    let target = Math.min(free, bend);
    if (plan.stops) target = Math.min(target, approachSpeed(speed, remaining(d), deceleration));
    let blocker = 0, stopLine = Infinity;
    const constrain = (limit: number, other: number) => {
      if (limit <= target) { target = Math.max(0, limit); blocker = other + 1; }
    };

    // Cull distant vehicles against the packed start-of-tick positions
    // before loading their route data. Retain ID order for equal limits.
    for (const k of this.grid.near(pose.x, pose.z, 80)) {
      const dx = pose.x - this.x[k], dz = pose.z - this.z[k];
      if (i === k || Math.abs(dx) > 80 || Math.abs(dz) > 80) continue;
      if (plan.journey ? dx * dx + dz * dz > 80 ** 2 : Math.hypot(dx, dz) > 80) continue;
      const leader = this.drivers[k];
      if (!this.junctions && plan.direction !== leader.plan.direction) continue;
      const gap = this.junctions ? this.junctions.distance(i, k) - vehicles[plan.profile].wheelbase
        - vehicles[plan.profile].front - vehicles[leader.plan.profile].rear - 2 : leadGap(d, leader);
      if (gap > 80) continue;
      const leadingSpeed = leader.plan.merge?.holding ? 0 : leader.speed;
      const space = gap + stopping(leadingSpeed, leader.plan.deceleration);
      // A proportional headway controller otherwise creeps forever at
      // sub-millimetre gaps when a standing queue backs up.
      const follow = !leadingSpeed && gap <= .001 ? 0 : leadingSpeed + (gap - speed) / 1.5;
      constrain(Math.min(approachSpeed(speed, space, deceleration), follow), k);
    }

    // A network uses one shared decision for all approaches. The single
    // loop test retains its original opposing-turn comparison.
    if (this.junctions) {
      const limit = this.parking?.limit(i) ?? this.junctions.limit(i);
      if (limit) {
        stopLine = limit.gap;
        constrain(approachSpeed(speed, stopLine, deceleration), limit.entity - 1);
      }
    } else for (const { other, here, there } of plan.conflicts) {
      if (pose.distance > here.start && pose.distance < here.end) continue;
      const gap = ahead(course, pose.distance, here.start);
      const margin = gap - stopping(speed, deceleration);
      if (margin > 2) continue;
      const oncoming = this.drivers[other], p = oncoming.pose.distance;
      const theirs = ahead(oncoming.plan.course, p, there.start) - stopping(oncoming.speed, oncoming.plan.deceleration);
      if ((p > there.start && p < there.end) || theirs < margin || (theirs === margin && other < i)) {
        stopLine = Math.min(stopLine, gap);
        constrain(approachSpeed(speed, gap, deceleration), other);
      }
    }
    const signal=this.controls?.limit(i);
    if(signal){
      stopLine=Math.min(stopLine,signal.gap);
      constrain(approachSpeed(speed,signal.gap,deceleration),CONTROL_WAIT-1);
    }
    let nextSpeed = Math.max(0, speed - deceleration * dt, target);
    const obstacle = traffic?.obstacle(i);
    if (obstacle) {
      // A sudden incursion can leave too little room even for maximum
      // braking. In that case move under braking and test the actual sweep
      // for contact instead of snapping to the preferred stopping buffer.
      const gap = Math.max(0, obstacle.gap);
      const feasible = gap >= minimumStop(speed);
      const rate = gap > 0 ? Math.max(deceleration, speed ** 2 / (2 * gap)) : deceleration;
      const safe = feasible ? approachSpeed(speed, gap, rate) : Math.max(0, speed - emergency * dt);
      if (safe <= nextSpeed) {
        nextSpeed = safe;
        blocker = obstacle.entity;
        traffic?.yielding?.(i, blocker);
      }
      if (feasible) stopLine = Math.min(stopLine, gap);
    }
    return motion(d, nextSpeed, blocker, stopLine);
  }

  step(traffic?: FleetTraffic) {
    this.grid.update();
    this.parking?.prepare();
    this.busBays?.prepare();
    if(this.multilane) this.considerPassing();
    this.controls?.advance(this.tick,this.drivers,
      traffic?.crossingOccupied?.bind(traffic));
    this.junctions?.decide(this.tick, traffic);
    const proposals = this.drivers.map((d, i) => this.propose(d, i, traffic));
    // Include the whole sweep, even for a long vehicle turning at speed.
    let reach = 0;
    for (let i = 0; i < proposals.length; i++) {
      const box = proposals[i].sweep;
      reach = Math.max(reach, this.x[i] - box.minX, box.maxX - this.x[i], this.z[i] - box.minZ, box.maxZ - this.z[i]);
    }
    // Last physical check. A rejected step keeps the original pose. A
    // stationary box is a subset of its sweep, so no retry order is needed.
    for (let i = 0; i < proposals.length; i++) {
      for (const j of this.grid.near(this.x[i], this.z[i], 2 * reach)) {
        if (j >= i) break;
        if (!overlaps(proposals[i].sweep, proposals[j].sweep)) continue;
        for (const k of [i, j]) {
          const d = this.drivers[k], p = proposals[k];
          if (p.distance === 0) continue;
          if (!this.blockedBy[k]) this.safetyStops++;
          Object.assign(p, { pose: d.pose, segment: d.segment, distance: 0, speed: 0,
            arrived: false, blocker: (k === i ? j : i) + 1, clearance: d.pose.clearance });
        }
      }
    }
    if (traffic) for (const [i, p] of proposals.entries()) {
      const d = this.drivers[i];
      const entity = traffic.sweep(i, p.distance ? p.sweep : footprint(d.pose, d.plan.profile));
      if (!entity || !p.distance) continue;
      if (!this.blockedBy[i]) this.safetyStops++;
      Object.assign(p, { pose: d.pose, segment: d.segment, distance: 0, speed: 0,
        arrived: false, blocker: entity, clearance: d.pose.clearance });
    }
    this.tick++;
    this.moving = 0;
    const departing: number[] = [], parkingChanges: number[] = [];
    for (const [i, d] of this.drivers.entries()) {
      const p = proposals[i];
      const trafficStop = !d.plan.stops && d.speed > 0 && p.speed === 0;
      const braking = trafficStop || p.speed < d.speed - 1e-7;
      if (braking && !this.braking[i]) {
        d.brakeAt = d.odometer;
        d.brakeSpeed = d.speed;
      }
      d.odometer += p.distance;
      d.pose = p.pose;
      d.segment = p.segment;
      d.speed = p.speed;
      this.junctions?.moved(i, p.distance);
      this.x[i] = p.pose.x;
      this.z[i] = p.pose.z;
      this.headings[i] = p.pose.heading;
      this.braking[i] = Number(braking);
      this.blockedBy[i] = !p.speed && !p.arrived ? p.blocker : 0;
      // Admission and aisle conflicts resolve after all drivers move.
      // Carry a gate wait across ticks until that decision is known.
      const atGate = (d.plan.journey?.target.lot || d.plan.journey?.target.stop) &&
        ((!d.plan.manoeuvre && p.arrived) || (d.plan.manoeuvre === 'parked' && d.dwell === 1));
      if (!atGate) this.waitTicks[i] = this.blockedBy[i] ? this.waitTicks[i] + 1 : 0;
      this.minClearance = Math.min(this.minClearance, p.clearance);
      this.maxSpeed = Math.max(this.maxSpeed, d.speed);
      if (d.speed > 0) this.moving++;
      if (trafficStop || (p.arrived && d.plan.stops)) {
        d.lastStop = { speed: d.brakeSpeed * 3.6, distance: d.odometer - d.brakeAt };
      }
      if (d.dwell) {
        if (--d.dwell === 0) {
          if (d.plan.manoeuvre === 'parked') {
            if (traffic?.readyToDepart && !traffic.readyToDepart(i)) d.dwell = 1;
            else parkingChanges.push(i);
          }
          else if (d.plan.journey) departing.push(i);
          else d.destination = (d.destination + 1) % d.plan.course.stops.length;
        }
      } else if (p.arrived) {
        if (d.plan.journey?.service) {
          if (d.plan.manoeuvre !== 'entering') { parkingChanges.push(i); continue; }
          this.busBays!.parked(i);d.dwell = 60;
        } else if (this.parking && d.plan.journey!.target.lot) {
          if (d.plan.manoeuvre !== 'entering') { parkingChanges.push(i); continue; }
          this.parking.parked(i);
          d.dwell = traffic?.parkingDwell?.() ?? 15 * HZ;
        } else if (d.plan.stops) d.dwell = 2 * HZ;
        else d.destination = (d.destination + 1) % d.plan.course.stops.length;
        this.trips[i]++;
        this.completed++;
      }
    }
    if (parkingChanges.length) {
      const queues = this.queues();
      for (const i of parkingChanges) {
        const d = this.drivers[i], state = d.plan.manoeuvre;
        const action = d.plan.journey?.service ? (state === 'parked' ? this.busBays!.exit(i) : state === 'leaving' ? this.busBays!.leave(i,queues) : this.busBays!.enter(i)) : state === 'parked' ? this.parking!.reverse(i) :
          state === 'reversing' ? this.parking!.leave(i, this.trips[i], queues) : this.parking!.enter(i, queues);
        if (typeof action === 'number') {
          this.blockedBy[i] = action;
          this.waitTicks[i]++;
          if (state === 'parked') d.dwell = 1;
        } else {
          this.waitTicks[i] = 0;
          this.install(i, action);
        }
      }
    }
    if (departing.length) {
      const queues = this.queues();
      for (const i of departing) this.install(i, nextJourney(this.drivers[i].plan, i + 1, this.trips[i], queues));
    }
  }

  goal(entity: number) {
    const d = this.drivers[entity - 1];
    const { x, z } = sampleCourse(d.plan.course, d.plan.course.stops[d.destination]);
    return { x, z };
  }

  route(entity: number) {
    const d = this.drivers[entity - 1], points = [];
    const length = remaining(d);
    for (let at = length % 2 || 2; at < length; at += 2) {
      const { x, z } = sampleCourse(d.plan.course, d.pose.distance + at);
      points.push({ x, z });
    }
    points.push(this.goal(entity));
    return points;
  }

  status(entity: number): VehicleStatus {
    const i = entity - 1, d = this.drivers[i];
    const { profile, direction, deceleration } = d.plan;
    const journey = d.plan.journey;
    return { ...(this.controls?.status(i)&&{control:this.controls.status(i)}), ...(journey && { destination: { label: journey.target.label, manual: journey.manual } }),
      ...(this.parking && { parking: this.parking.status(i) }),
      junction: this.junctions?.status(i), profile, direction, speed: d.speed * 3.6, heading: (d.pose.heading * degrees + 360) % 360,
      steering: Math.atan(d.pose.curvature * vehicles[profile].wheelbase) * degrees * (d.plan.manoeuvre === 'reversing' ? -1 : 1), offset: d.pose.offset,
      clearance: d.pose.clearance, braking: !!this.braking[i], stoppingDistance: stopping(d.speed, deceleration),
      remaining: remaining(d), dwellTicks: d.dwell, lastStop: d.lastStop };
  }

  stats(): VehicleStats {
    const graph = this.drivers[0].plan.journey?.graph;
    return { ...(this.controls&&{controls:this.controls.stats()}), ...(this.junctions && { junctions: this.junctions.stats() }),
      ...(this.parking && { parking: this.parking.stats() }),
      ...(this.multilane && {laneReplans:this.laneReplans}),
      ...(graph && { destinations: { arrivals: this.completed, redirects: this.redirects, excludedEnds: graph.excludedEnds } }),
      braking: this.braking.reduce((sum, n) => sum + n, 0), stopped: this.drivers.filter(d => d.dwell).length,
      minClearance: this.minClearance, maxSpeed: this.maxSpeed * 3.6, sweptChecks: this.tick * this.drivers.length,
      safetyStops: this.safetyStops };
  }

  hashInto(hash: Hash) {
    if (this.busBays) hash.update(JSON.stringify(this.busBays.decisions()));
    if (this.parking) hash.update(JSON.stringify([this.parking.decisions(),
      this.drivers.map(d => d.plan.journey!.alternative)]));
    if (this.drivers[0].plan.journey) hash.update(JSON.stringify(this.drivers.map(({ plan }) =>
      [plan.journey!.target, plan.journey!.manual, plan.journey!.variant, plan.course.links!.map(l => l.id)])));
    if (this.junctions) hash.update(JSON.stringify(this.junctions.decisions()));
    if(this.controls)hash.update(JSON.stringify(this.controls.decisions()));
    hash.update(JSON.stringify([this.tick, this.completed, this.stats(), this.drivers.map((d, i) => [
      d.pose, d.segment, d.speed, d.destination, d.dwell, d.odometer, d.brakeAt, d.brakeSpeed, d.lastStop,
      this.trips[i], this.waitTicks[i], this.blockedBy[i], this.braking[i],
    ])]));
  }
}
