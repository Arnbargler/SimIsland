import { Transit } from './transit.js';
import { Occupants } from './occupants.js';
import type { Hash } from 'node:crypto';
import type { Arena } from './arena.js';
import { Crowd, type RoadTraffic } from './crowd.js';
import { ahead, type DriveCrossing } from './drive.js';
import { sampleCourse, type DriveCourse, type DriveSample } from './driveCourse.js';
import { Fleet, minimumStop, TrafficGrid, type FleetTraffic } from './fleet.js';
import { clearTiles, type Waypoint } from './navigation.js';
import { CONTROL_WAIT, HZ, type TrafficEvent, type TrafficStats } from './protocol.js';
import { VehicleObstacles, vehicleGap } from './vehicleObstacles.js';
import { vehicles } from './turns.js';
import { inside } from './walkSurface.js';
import type { CrossingSite } from './controls.js';
import type { Rect } from './world.js';

// Local coordinates use the rear axle as origin. The same box describes
// the current body, a future pose on the course or a whole swept step.
interface Box {
  x: number; z: number; cos: number; sin: number;
  front: number; back: number; half: number;
}
function body(p: DriveSample, profile: number, box: Box = { x: 0, z: 0, cos: 0, sin: 0, front: 0, back: 0, half: 0 }): Box {
  const v = vehicles[profile];
  box.x = p.x; box.z = p.z;
  box.cos = Math.cos(p.heading); box.sin = Math.sin(p.heading);
  box.front = v.wheelbase + v.front; box.back = v.rear; box.half = v.width / 2;
  return box;
}

// Express the same physical box with its axis pointing in the direction of
// travel. The leading edge and flank lookahead then work in either gear.
function travelBox(p: DriveSample, profile: number, reversing: boolean, reuse?: Box) {
  const box = body(p, profile, reuse);
  if (reversing) {
    box.cos = -box.cos;
    box.sin = -box.sin;
    const nose = box.front;
    box.front = box.back;
    box.back = nose;
  }
  return box;
}

function sweptBox(rect: Rect): Box {
  const [a, b, c] = rect.outline!;
  const length = Math.hypot(b.x - a.x, b.z - a.z);
  return { x: (a.x + c.x) / 2, z: (a.z + c.z) / 2, cos: (b.x - a.x) / length,
    sin: (b.z - a.z) / length, front: length / 2, back: length / 2, half: Math.hypot(c.x - b.x, c.z - b.z) / 2 };
}

// Exact disc-to-oriented-box gap including the rounded contact zone at a corner.
function clearance(box: Box, x: number, z: number, radius: number) {
  x -= box.x;
  z -= box.z;
  const along = x * box.cos + z * box.sin;
  const a = Math.max(0, along - box.front, -along - box.back);
  const b = Math.max(0, Math.abs(z * box.cos - x * box.sin) - box.half);
  return Math.sqrt(a * a + b * b) - radius;
}

interface Approach { vehicle: number; box: Box; gap: number; margin: number }
interface Limit { gap: number; entity: number; crossing?: DriveCrossing }
interface Retreat { vehicle: number; nx: number; nz: number; gap: number }
const stopBuffer = 1; // metres from the leading corner to the near edge of the crossing
const passingGap = .6, facingGap = 1.1, easeDistance = .35; // metres, measured from body edges

function onCrossing({ area, tiles }: Pick<DriveCrossing,'area'|'tiles'>, x: number, z: number, r: number) {
  return x > area.minX - r && x < area.maxX + r && z > area.minZ - r && z < area.maxZ + r &&
    !clearTiles(tiles, x, z, x, z, r);
}

// A stop belongs to a particular driver and crossing. Count distinct
// people seen on the roadway who clear it after the driver stops. A
// sidestep along the road, a passing shoulder or a repeat trip earns
// no extra credit. An empty crossing always releases the driver.
class CrossingStop {
  readonly target = 3;
  readonly seen = new Set<number>();
  readonly passed = new Set<number>();
  occupant = 0;
  started = false;
  constructor(readonly crossing: DriveCrossing, readonly exitAt: number) {}

  get ready() { return this.passed.size >= this.target; }

  observe(crowd: Crowd) {
    this.occupant = 0;
    for (let j = 0; j < crowd.x.length; j++) {
      if (crowd.aboard(j)) continue;
      const x = crowd.x[j], z = crowd.z[j];
      if (onCrossing(this.crossing, x, z, crowd.arena.radius)) {
        this.occupant ||= j + 1;
        if (this.ready) break;
        if (onCrossing(this.crossing, x, z, 0)) this.seen.add(j);
      } else if (!this.ready && this.seen.delete(j) && !inside(crowd.arena.ground!.asphalt, x, z)) {
        this.passed.add(j);
      }
    }
  }
}

// One shared tick. Vehicles first sweep against the stationary crowd.
// Pedestrian proposals then sweep against those entire accepted motions.
// A walker can always remain still, just as in pedestrian-pedestrian avoidance.
export class Traffic implements FleetTraffic, RoadTraffic {
  readonly fleet: Fleet;
  readonly occupants?: Occupants;
  readonly transit?: Transit;
  get riding() {
    if (!this.transit) return this.occupants?.riding;
    const r=this.transit.riding.slice();
    if(this.occupants) for(let i=0;i<r.length;i++) r[i] |= this.occupants.riding[i];
    return r;
  }
  readonly crowd: Crowd;
  readonly obstacles?: VehicleObstacles;
  readonly x: Float64Array;
  readonly z: Float64Array;
  readonly blockedBy: Int32Array;
  readonly waitTicks: Uint32Array;
  readonly trips: Uint32Array;
  readonly visitingTicks: Uint32Array;
  readonly yieldingTo: Int32Array;
  readonly events: TrafficEvent[] = [];
  private readonly limits: (Limit | undefined)[];
  private readonly nearby: number[][];
  private readonly grid: TrafficGrid;
  // A single driver's lookahead. Only a copied approach can outlive it.
  private readonly preview: { box: Box; at: number; time: number }[] = [];
  private readonly approaches: Approach[][];
  private readonly corridors = new WeakMap<DriveCourse, Rect & { end: number }>();
  private readonly brakingFor: Int32Array;
  private readonly stops?: (CrossingStop | undefined)[];
  private readonly retreats: (Retreat | undefined)[];
  private creeps = 0;
  private readonly committed: { crossing: DriveCrossing; vehicle: number }[] = [];
  private readonly radius: number;
  private closest = Infinity;
  private impacts = 0;
  private overlaps = 0;
  private yields = 0;
  private resumes = 0;

  constructor(arena: Arena, routes?: Waypoint[][]) {
    this.crowd = new Crowd(arena, routes);
    this.grid = new TrafficGrid(this.crowd.x, this.crowd.z);
    this.fleet = new Fleet(arena.fleet!,arena.scenario.map,arena.archivedPedestrianTiming);
    if (arena.scenario.drive?.occupants) this.occupants = new Occupants(this.crowd, this.fleet);
    if (arena.scenario.drive?.transit) this.transit=new Transit(this.crowd,this.fleet);
    if (arena.vehicleDetours) this.obstacles = new VehicleObstacles(arena);
    const v = this.vehicleCount, count = this.crowd.x.length + v;
    this.radius = arena.radius;
    this.x = new Float64Array(count);
    this.z = new Float64Array(count);
    this.blockedBy = new Int32Array(count);
    this.waitTicks = new Uint32Array(count);
    this.trips = new Uint32Array(count);
    this.visitingTicks = new Uint32Array(count);
    this.yieldingTo = new Int32Array(count);
    this.brakingFor = new Int32Array(v);
    if (arena.creepAtCrossings) this.stops = Array(v);
    this.retreats = Array(this.crowd.x.length);
    this.limits = Array(v);
    this.nearby = Array.from({ length: v }, () => []);
    this.approaches = Array.from(this.crowd.x, () => []);
    this.snapshot();
  }

  get vehicleCount() { return this.fleet.x.length; }
  get tick() { return this.fleet.tick; }
  get moving() { return this.fleet.moving + this.crowd.moving; }
  get completed() { return this.fleet.completed + this.crowd.completed; }

  goal(id: number) {
    const rider = this.occupants?.person(id) ?? this.transit?.person(id);
    if (rider?.vehicle && this.crowd.aboard(id - this.vehicleCount - 1)) return this.fleet.goal(rider.vehicle);
    return id <= this.vehicleCount ? this.fleet.goal(id) : this.crowd.goal(id - this.vehicleCount);
  }
  route(id: number) {
    const rider = this.occupants?.person(id) ?? this.transit?.person(id);
    if (rider?.vehicle && this.crowd.aboard(id - this.vehicleCount - 1)) return this.fleet.route(rider.vehicle);
    return id <= this.vehicleCount ? this.fleet.route(id) : this.crowd.route(id - this.vehicleCount);
  }

  vehicleStatus(id: number) {
    const status = this.fleet.status(id), stop = this.stops?.[id - 1];
    if (this.transit) status.transit=this.transit.vehicle(id);
    if (this.occupants && !status.transit) status.ownership = this.occupants.vehicle(id);
    if (stop) status.crossing = { passed: stop.passed.size, target: stop.target, creeping: stop.started };
    return status;
  }

  creeping(i: number) { return !!this.stops?.[i]?.ready; }

  private snapshot() {
    const f = this.fleet, c = this.crowd, n = this.vehicleCount;
    for (const key of ['x', 'z', 'trips', 'waitTicks'] as const) {
      this[key].set(f[key]);
      this[key].set(c[key], n);
    }
    if (c.visits) this.visitingTicks.set(c.visits.remaining, n);
    this.blockedBy.set(f.blockedBy);
    for (let j = 0; j < c.x.length; j++) {
      const b = c.blockedBy[j];
      this.blockedBy[j + n] = b === CONTROL_WAIT ? b : b < -1 ? -1 - b : b > 0 ? b + n : b;
    }
  }

  private event(type: TrafficEvent['type'], i: number, entity: number) {
    const j = entity - this.vehicleCount - 1, d = this.fleet.drivers[i];
    const x = this.crowd.x[j], z = this.crowd.z[j];
    // A veto is observed while proposing the next tick. The other
    // events are observed after that tick has already committed.
    const tick = this.tick + Number(type === 'impact');
    this.events.push({ tick, type, vehicle: i + 1, walker: entity,
      speed: d.speed * 3.6, steering: this.fleet.status(i + 1).steering,
      gap: clearance(body(d.pose, d.plan.profile), x, z, this.radius), position: { x, z } });
    if (this.events.length > 128) this.events.shift();
  }

  // Check the whole crossing, in both lanes. A walker on the far side
  // can be completely outside this driver's predicted path.
  private crossingLimit(i: number, stopping: number) {
    const { plan, pose, speed, odometer } = this.fleet.drivers[i];
    if (!plan.crossings) return;
    let stop = this.stops?.[i];
    // Redirects keep an unchanged crossing object. A new route can also
    // leave an approach before the old crossing or end short of it.
    if (stop && plan.journey && !plan.crossings.includes(stop.crossing)) stop = this.stops![i] = undefined;
    if (stop) {
      stop.observe(this.crowd);
      if (!stop.occupant || odometer >= stop.exitAt) this.stops![i] = undefined;
      else if (!stop.ready) return { gap: 0, entity: this.vehicleCount + stop.occupant, crossing: stop.crossing };
    }
    let limit: Limit | undefined;
    for (const crossing of plan.crossings) {
      if (crossing === stop?.crossing) continue;
      const distance = ahead(plan.course, pose.distance, crossing.entry);
      if (distance > stopping + stopBuffer + 1 || distance < minimumStop(speed)) continue;
      const gap = distance <= stopBuffer + 1e-6 ? 0 : distance - stopBuffer;
      if (limit && limit.gap <= gap) continue;
      for (let j = 0; j < this.crowd.x.length; j++) {
        if (this.crowd.aboard(j)) continue;
        if (!onCrossing(crossing, this.crowd.x[j], this.crowd.z[j], this.radius)) continue;
        limit = { gap, entity: this.vehicleCount + j + 1, crossing };
        break;
      }
    }
    return limit;
  }

  private acceptedMotion(i: number) {
    if (!this.stops) return;
    const d = this.fleet.drivers[i], stop = this.stops[i], crossing = this.limits[i]?.crossing;
    if (!d.speed) {
      if (!stop && crossing && this.brakingFor[i]) {
        const exitAt = d.odometer + ahead(d.plan.course, d.pose.distance, crossing.exit);
        const next = new CrossingStop(crossing, exitAt);
        next.observe(this.crowd);
        this.stops[i] = next;
      }
      return;
    }
    if (stop?.ready && !stop.started) {
      stop.started = true;
      this.creeps++;
      this.event('creep', i, this.vehicleCount + stop.occupant);
    }

    // Give pedestrians room to move away from a passing flank or a
    // closing front corner. Use the accepted pose, so a parked vehicle
    // exerts no pressure. Ignore vehicles receding behind the walker.
    const box = travelBox(d.pose, d.plan.profile, d.plan.manoeuvre === 'reversing');
    for (const j of this.nearby[i]) {
      const x = this.crowd.x[j] - box.x, z = this.crowd.z[j] - box.z;
      const along = x * box.cos + z * box.sin;
      if (along < -box.back || along > box.front + 1.5 + d.speed * .45) continue;
      const side = z * box.cos - x * box.sin;
      const across = Math.abs(side) - box.half;
      // Someone already in front needs a chance to finish crossing.
      // The driver must brake again instead of turning them back mid-lane.
      if (along > box.front && across <= this.radius) continue;
      const front = Math.max(0, along - box.front - d.speed * .45);
      const gap = Math.hypot(front, Math.max(0, across)) - this.radius;
      if (gap >= facingGap + easeDistance || gap >= (this.retreats[j]?.gap ?? Infinity)) continue;
      // A parking turn yields to the footpath. Do not steer a walker off
      // the sidewalk alongside the turning nose or the reversing tail.
      if (d.plan.manoeuvre && inside(this.crowd.arena.ground!.preferred, this.crowd.x[j], this.crowd.z[j])) continue;
      const sign = Math.sign(side) || 1;
      this.retreats[j] = { vehicle: i + 1, nx: -box.sin * sign, nz: box.cos * sign, gap };
    }
  }

  avoid(j: number, dx: number, dz: number, step: number, ux: number, uz: number) {
    const away = this.retreats[j];
    if (!away) {
      // A walker aiming straight into a stopped bumper gets no forward
      // progress from a lateral step. Prefer the tangent explicitly until
      // the corner clears. The normal body and neighbour sweeps still run.
      for (const near of this.approaches[j]) {
        const i = near.vehicle - 1, d = this.fleet.drivers[i];
        if (d.speed || (!this.obstacles && !d.plan.course.links)) continue;
        const box = body(d.pose, d.plan.profile);
        const x = this.crowd.x[j] - box.x, z = this.crowd.z[j] - box.z;
        const along = x * box.cos + z * box.sin;
        const side = z * box.cos - x * box.sin;
        const face = along > box.front ? 1 : along < -box.back ? -1 : 0;
        if (!face || Math.abs(side) > box.half + this.radius + .25) continue;
        const forward = ux * box.cos + uz * box.sin, right = uz * box.cos - ux * box.sin;
        if (face * forward > -.1 || (dx * box.cos + dz * box.sin) * face >= 0) continue;
        const tangent = Math.sign(Math.abs(right) > .35 ? right : side || right || 1);
        return { vehicle: near.vehicle, x: -box.sin * tangent * step, z: box.cos * tangent * step };
      }
      return;
    }
    const { nx, nz, gap, vehicle } = away;
    const current = dx * nx + dz * nz;
    // Someone facing into traffic takes a little more space than a
    // passer-by. Use the route direction so a backstep doesn't flip this
    // preference on the next tick. Preserve movement along the flank.
    const facing = Math.max(0, -(ux * nx + uz * nz));
    const space = passingGap + facing * (facingGap - passingGap);
    const desired = step * Math.min(.85, (space - gap) / easeDistance);
    if (current >= desired) return;
    const x = dx + (desired - current) * nx, z = dz + (desired - current) * nz;
    const scale = Math.min(1, step / Math.hypot(x, z));
    return { vehicle, x: x * scale, z: z * scale };
  }

  // Decide from the accepted motion. On a clear crossing a late arrival
  // waits if a driver can no longer stop normally, or is still passing.
  // Never trap someone already on the stripes or prevent them leaving.
  private passingVehicles() {
    this.committed.length = 0;
    this.retreats.fill(undefined);
    for (const [i, d] of this.fleet.drivers.entries()) {
      this.acceptedMotion(i);
      if (!d.plan.crossings || !d.speed) continue;
      const stopping = d.speed ** 2 / (2 * d.plan.deceleration);
      for (const crossing of d.plan.crossings) {
        const entry = ahead(d.plan.course, d.pose.distance, crossing.entry);
        const exit = ahead(d.plan.course, d.pose.distance, crossing.exit);
        if (exit < entry || entry < stopping + stopBuffer - 1e-6) {
          this.committed.push({ crossing, vehicle: i + 1 });
        }
      }
    }
  }

  // Both drive and reverse advance their own path station. Reuse the bound
  // until a new course replaces it. Each interval includes translation,
  // interpolation bow and the far corner's rotation.
  private nearCourse(i: number, reach: number) {
    const { plan, pose, segment } = this.fleet.drivers[i];
    const { course, profile } = plan;
    let region = this.corridors.get(course);
    if (!region || region.end < pose.distance + reach) {
      const s = course.samples, v = vehicles[profile], nose = v.wheelbase + v.front;
      const radius = Math.hypot(nose, v.width / 2), end = pose.distance + reach + 5;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let k = segment; k + 1 < s.length && s.distance[k] <= end; k++) {
        const dx = Math.cos(s.heading[k]), dz = Math.sin(s.heading[k]);
        const step = s.distance[k + 1] - s.distance[k];
        const pad = this.radius + .36 + step * (1 + (radius + step) * Math.abs(s.curvature[k]));
        const halfX = v.width / 2 * Math.abs(dz) + pad, halfZ = v.width / 2 * Math.abs(dx) + pad;
        minX = Math.min(minX, s.x[k] - halfX + Math.min(-v.rear * dx, nose * dx));
        maxX = Math.max(maxX, s.x[k] + halfX + Math.max(-v.rear * dx, nose * dx));
        minZ = Math.min(minZ, s.z[k] - halfZ + Math.min(-v.rear * dz, nose * dz));
        maxZ = Math.max(maxZ, s.z[k] + halfZ + Math.max(-v.rear * dz, nose * dz));
      }
      region = { minX, minZ, maxX, maxZ, end };
      this.corridors.set(course, region);
    }
    const c = this.crowd;
    for (const j of this.nearby[i]) {
      const x = c.x[j], z = c.z[j], velocity = c.displacement(j);
      const tx = x + 2 * HZ * velocity.x, tz = z + 2 * HZ * velocity.z;
      if (Math.max(x, tx) >= region.minX && Math.min(x, tx) <= region.maxX &&
          Math.max(z, tz) >= region.minZ && Math.min(z, tz) <= region.maxZ) return true;
    }
    return false;
  }

  private anticipate(i: number) {
    const d = this.fleet.drivers[i], { pose, plan, speed } = d;
    const c = this.crowd, near = this.nearby[i];
    near.length = 0;
    const stopping = speed ** 2 / (2 * plan.deceleration);
    const previewDistance = Math.max(stopping + 4 + speed * .45, 12);
    const reach = plan.journey ? Math.min(previewDistance, plan.course.stops[0] - pose.distance) : previewDistance;
    const range = (reach + 13) ** 2;
    for (const j of this.grid.near(pose.x, pose.z, reach + 13)) {
      if (c.aboard(j)) continue;
      if ((c.x[j] - pose.x) ** 2 + (c.z[j] - pose.z) ** 2 < range) near.push(j);
    }
    this.limits[i] = this.crossingLimit(i, stopping);
    if (plan.manoeuvre === 'parked' || !near.length || (plan.journey && !this.nearCourse(i, reach))) return;
    // Also look along the actual turning envelope, including jaywalkers.
    // Check the complete swing of both ends during a parking turn, including
    // the final fraction of a sample next to a sidewalk or occupied bay.
    const parking = !!plan.manoeuvre, interval = parking ? .1 : .4;
    const preview = this.preview;
    const cursor = { index: d.segment };
    // Bound the complete preview, including outward swing on bends.
    // Reject a pedestrian only when even the segment from their current
    // position to the maximum two-second projection misses that region.
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    let k = 0;
    // A slow reverse quickly reaches its speed cap.
    // Forecast the remaining distance at that speed.
    const atCruise = parking ? Math.max(0, (plan.cruise ** 2 - speed ** 2) / (2 * plan.acceleration)) : Infinity;
    const last = parking ? Math.ceil(reach / interval) * interval : reach;
    for (; k * interval <= last; k++) {
      const at = parking ? Math.min(reach, k * interval) : k * interval;
      const point = k ? sampleCourse(plan.course, pose.distance + at, cursor) : pose;
      const time = Math.min(2, at > atCruise ? (plan.cruise - speed) / plan.acceleration + (at - atCruise) / plan.cruise
        : 2 * at / Math.max(.01, speed + Math.sqrt(speed ** 2 + 2 * plan.acceleration * at)));
      const box = travelBox(point, plan.profile, plan.manoeuvre === 'reversing', preview[k]?.box);
      if (k === preview.length) preview.push({ box, at, time });
      else { preview[k].at = at; preview[k].time = time; }
      const dx = box.half * Math.abs(box.sin), dz = box.half * Math.abs(box.cos);
      minX = Math.min(minX, box.x - dx + Math.min(-box.back * box.cos, box.front * box.cos));
      maxX = Math.max(maxX, box.x + dx + Math.max(-box.back * box.cos, box.front * box.cos));
      minZ = Math.min(minZ, box.z - dz + Math.min(-box.back * box.sin, box.front * box.sin));
      maxZ = Math.max(maxZ, box.z + dz + Math.max(-box.back * box.sin, box.front * box.sin));
    }
    for (const j of near) {
      const x = c.x[j], z = c.z[j], velocity = c.displacement(j);
      const pad = this.radius + .36;
      const tx = x + 2 * HZ * velocity.x, tz = z + 2 * HZ * velocity.z;
      if (Math.max(x, tx) < minX - pad || Math.min(x, tx) > maxX + pad ||
          Math.max(z, tz) < minZ - pad || Math.min(z, tz) > maxZ + pad) continue;
      const first = preview[0].box;
      const initial = clearance(first, x, z, this.radius);
      const along = (x - first.x) * first.cos + (z - first.z) * first.sin;
      const flank = along <= first.front && along >= -first.back - this.radius;
      const margin = parking ? vehicleGap : Math.min(.12, .02 + speed * .02);
      const horizon = flank ? Math.max(stopping + 1, along + first.back + .5) : stopping + 1;
      let nearest = Infinity, closest = preview[0].box;
      let limit = Infinity, previous = Infinity;
      for (let n = 0; n < k; n++) {
        const { box, at, time } = preview[n];
        const gap = clearance(box, x, z, this.radius);
        if (at <= horizon && gap < nearest) { nearest = gap; closest = box; }
        // Match the walker's projection to the time the vehicle could
        // actually reach this point, including the slower reversing speed.
        const effective = at > stopping + .8
          ? Math.min(gap, clearance(box, x + time * HZ * velocity.x, z + time * HZ * velocity.z, this.radius))
          : gap;
        // Someone waiting alongside a long vehicle may be close to
        // its flank without being in its path. Only a closing gap counts.
        if (effective < Math.min(margin, initial - 1e-7) && limit === Infinity) {
          const fraction = previous > margin && at > 0 ? (margin - effective) / (previous - effective) : 0;
          limit = Math.max(0, at - interval * fraction - .8);
          if (parking && limit < .001) limit = 0;
        }
        previous = effective;
      }
      // A stopped driver's possible future turn is not a solid wall.
      // sweep() still checks the full accepted step, even on restart.
      if ((!this.obstacles || speed > 0) && (flank || speed > .1) && nearest >= margin && nearest < .36) {
        this.approaches[j].push({ vehicle: i + 1, box: { ...closest }, gap: nearest, margin: .25 });
      }
      if (limit < (this.limits[i]?.gap ?? Infinity)) {
        this.limits[i] = { gap: limit, entity: this.vehicleCount + j + 1 };
      }
    }
  }

  crossingOccupied(site:CrossingSite){
    const c=this.crowd;
    return this.grid.near(site.centre.x,site.centre.z,30).some(j=>!c.aboard(j)&&
      onCrossing(site.crossing,c.x[j],c.z[j],0));
  }

  waitForSignal(i:number,ux:number,uz:number,routeX:number,routeZ:number){
    // A detour around a stopped body can initially point sideways even
    // though the underlying trip is about to use the crossing. Preserve
    // both intentions; a crossing signal still only applies at its kerb.
    const archived=this.crowd.arena.archivedPedestrianTiming;
    return this.fleet.controls?.waitForWalk(i,{x:this.crowd.x[i],z:this.crowd.z[i]},ux,uz,this.radius,
      archived?ux:routeX,archived?uz:routeZ)??false;
  }

  obstacle(i: number) { return this.limits[i]; }
  yielding(i: number, entity: number) { this.brakingFor[i] = entity; }

  sweep(i: number, rect: Rect) {
    const c = this.crowd, d = this.fleet.drivers[i];
    let box = sweptBox(rect), struck = 0;
    for (const j of this.nearby[i]) {
      if (clearance(box, c.x[j], c.z[j], this.radius) >= 0) continue;
      struck = this.vehicleCount + j + 1;
      this.brakingFor[i] = struck;
      if (d.speed > 0) {
        this.impacts++;
        this.event('impact', i, struck);
      }
      box = body(d.pose, d.plan.profile);
      break;
    }
    for (const j of this.nearby[i]) {
      const gap = clearance(box, c.x[j], c.z[j], this.radius);
      if (gap < .25) this.approaches[j].push({ vehicle: i + 1, box, gap, margin: vehicleGap });
    }
    return struck;
  }

  obstruction(j: number, dx: number, dz: number) {
    const c = this.crowd;
    for (const { crossing, vehicle } of this.committed) {
      if (onCrossing(crossing, c.x[j] + dx, c.z[j] + dz, this.radius) &&
          !onCrossing(crossing, c.x[j], c.z[j], this.radius)) return vehicle;
    }
    for (const { vehicle, box, gap, margin } of this.approaches[j]) {
      const end = clearance(box, c.x[j] + dx, c.z[j] + dz, this.radius);
      if (end < margin && end < gap) return vehicle;
      // If the step can reach the box, require a non-closing component
      // along the normal at the nearest point. This also covers a graze
      // between two clear endpoints at a rotating vehicle's corner.
      if (gap * gap <= dx * dx + dz * dz) {
        const x = c.x[j] - box.x, z = c.z[j] - box.z;
        const u = x * box.cos + z * box.sin, v = z * box.cos - x * box.sin;
        const du = u - Math.min(box.front, Math.max(-box.back, u));
        const dv = v - Math.min(box.half, Math.max(-box.half, v));
        if (du * (dx * box.cos + dz * box.sin) + dv * (dz * box.cos - dx * box.sin) < 0) return vehicle;
      }
    }
    return 0;
  }

  parkingDwell() { return this.occupants ? 1 : 15 * HZ; }
  readyToDepart(i: number) { return this.fleet.drivers[i].plan.journey?.service ? this.transit!.ready(i) : this.occupants?.ready(i) ?? true; }

  step() {
    this.occupants?.update();
    this.transit?.update();
    for (const list of this.approaches) list.length = 0;
    this.brakingFor.fill(0);
    this.grid.update();
    for (let i = 0; i < this.vehicleCount; i++) this.anticipate(i);
    this.fleet.step(this);
    this.obstacles?.update(this.fleet);
    this.passingVehicles();
    this.crowd.step(undefined, this);
    this.occupants?.sync();
    this.transit?.sync();
    this.snapshot();
    for (let i = 0; i < this.vehicleCount; i++) {
      const d = this.fleet.drivers[i], box = body(d.pose, d.plan.profile);
      for (const j of this.nearby[i]) {
        const gap = clearance(box, this.crowd.x[j], this.crowd.z[j], this.radius);
        this.closest = Math.min(this.closest, gap);
        if (gap < -1e-8) {
          this.overlaps++;
          this.event('overlap', i, this.vehicleCount + j + 1);
        }
      }
      const before = this.yieldingTo[i], current = this.brakingFor[i];
      if (!before && current) { this.yields++; this.event('brake', i, current); }
      if (before && !current) { this.resumes++; this.event('resume', i, before); }
      this.yieldingTo[i] = current;
    }
    for (let j = 0; j < this.crowd.x.length; j++) {
      const i = j + this.vehicleCount;
      const before = this.yieldingTo[i], b = this.blockedBy[i];
      const current = b > 0 && b <= this.vehicleCount ? b : 0;
      if (current && !before) this.event('wait', current - 1, i + 1);
      if (before && !current) this.event('cross', before - 1, i + 1);
      this.yieldingTo[i] = current;
    }
  }

  stats(): TrafficStats {
    let yieldingVehicles = 0, waitingWalkers = 0;
    for (let i = 0; i < this.yieldingTo.length; i++) if (this.yieldingTo[i]) {
      if (i < this.vehicleCount) yieldingVehicles++;
      else waitingWalkers++;
    }
    return { vehiclesMoving: this.fleet.moving, vehicleTrips: this.fleet.completed,
      ...(this.transit && { transit:this.transit.stats() }),
      ...(this.occupants && { ownership: this.occupants.stats() }),
      ...(this.stops && { creeps: this.creeps }),
      yieldingVehicles, waitingWalkers, yields: this.yields, resumes: this.resumes,
      closest: Number.isFinite(this.closest) ? this.closest : null, impacts: this.impacts, overlaps: this.overlaps };
  }

  hashInto(hash: Hash) {
    this.occupants?.hashInto(hash);
    this.transit?.hashInto(hash);
    this.crowd.hashInto(hash);
    this.fleet.hashInto(hash);
    hash.update(this.yieldingTo).update(JSON.stringify(this.stats()));
    if (this.stops) hash.update(JSON.stringify(this.stops.map(s => s && [
      s.crossing.entry, s.exitAt, s.started, [...s.seen], [...s.passed],
    ])));
  }
}
