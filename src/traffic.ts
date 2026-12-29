import type { Hash } from 'node:crypto';
import type { Arena } from './arena.js';
import { Crowd, type RoadTraffic } from './crowd.js';
import { ahead, type DriveCrossing } from './drive.js';
import { sampleCourse, type DriveSample } from './driveCourse.js';
import { Fleet, minimumStop, type FleetTraffic } from './fleet.js';
import { clearTiles, type Waypoint } from './navigation.js';
import { HZ, type TrafficEvent, type TrafficStats } from './protocol.js';
import { vehicles } from './turns.js';
import type { Rect } from './world.js';

// Local coordinates use the rear axle as origin. The same box describes
// the current body, a future pose on the course or a whole swept step.
interface Box {
  x: number; z: number; cos: number; sin: number;
  front: number; back: number; half: number;
}
function body(p: DriveSample, profile: number): Box {
  const v = vehicles[profile];
  return { x: p.x, z: p.z, cos: Math.cos(p.heading), sin: Math.sin(p.heading),
    front: v.wheelbase + v.front, back: v.rear, half: v.width / 2 };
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
interface Limit { gap: number; entity: number }
const stopBuffer = 1; // metres from the leading corner to the near edge of the crossing

function onCrossing({ area, tiles }: DriveCrossing, x: number, z: number, r: number) {
  return x > area.minX - r && x < area.maxX + r && z > area.minZ - r && z < area.maxZ + r &&
    !clearTiles(tiles, x, z, x, z, r);
}

// One shared tick. Vehicles first sweep against the stationary crowd.
// Pedestrian proposals then sweep against those entire accepted motions.
// A walker can always remain still, just as in pedestrian-pedestrian avoidance.
export class Traffic implements FleetTraffic, RoadTraffic {
  readonly fleet: Fleet;
  readonly crowd: Crowd;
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
  private readonly approaches: Approach[][];
  private readonly brakingFor: Int32Array;
  private readonly committed: { crossing: DriveCrossing; vehicle: number }[] = [];
  private readonly radius: number;
  private closest = Infinity;
  private impacts = 0;
  private overlaps = 0;
  private yields = 0;
  private resumes = 0;

  constructor(arena: Arena, routes?: Waypoint[][]) {
    this.crowd = new Crowd(arena, routes);
    this.fleet = new Fleet(arena.fleet!);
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
    return id <= this.vehicleCount ? this.fleet.goal(id) : this.crowd.goal(id - this.vehicleCount);
  }
  route(id: number) {
    return id <= this.vehicleCount ? this.fleet.route(id) : this.crowd.route(id - this.vehicleCount);
  }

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
      this.blockedBy[j + n] = b < -1 ? -1 - b : b > 0 ? b + n : b;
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
    const { plan, pose, speed } = this.fleet.drivers[i];
    if (!plan.crossings) return;
    let limit: Limit | undefined;
    for (const crossing of plan.crossings) {
      const distance = ahead(plan.course, pose.distance, crossing.entry);
      if (distance > stopping + stopBuffer + 1 || distance < minimumStop(speed)) continue;
      const gap = distance <= stopBuffer + 1e-6 ? 0 : distance - stopBuffer;
      if (limit && limit.gap <= gap) continue;
      for (let j = 0; j < this.crowd.x.length; j++) {
        if (!onCrossing(crossing, this.crowd.x[j], this.crowd.z[j], this.radius)) continue;
        limit = { gap, entity: this.vehicleCount + j + 1 };
        break;
      }
    }
    return limit;
  }

  // Decide from the accepted motion. On a clear crossing a late arrival
  // waits if a driver can no longer stop normally, or is still passing.
  // Never trap someone already on the stripes or prevent them leaving.
  private passingVehicles() {
    this.committed.length = 0;
    for (const [i, d] of this.fleet.drivers.entries()) {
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

  private anticipate(i: number) {
    const d = this.fleet.drivers[i], { pose, plan, speed } = d;
    const c = this.crowd, near = this.nearby[i];
    near.length = 0;
    const stopping = speed ** 2 / (2 * plan.deceleration);
    const reach = Math.max(stopping + 4 + speed * .45, 12);
    const range = (reach + 13) ** 2;
    for (let j = 0; j < c.x.length; j++) {
      if ((c.x[j] - pose.x) ** 2 + (c.z[j] - pose.z) ** 2 < range) near.push(j);
    }
    this.limits[i] = this.crossingLimit(i, stopping);
    if (!near.length) return;
    // Also look along the actual turning envelope, including jaywalkers.
    const interval = .4;
    const preview = [];
    for (let k = 0; k * interval <= reach; k++) {
      const at = k * interval;
      const point = k ? sampleCourse(plan.course, pose.distance + at) : pose;
      const time = Math.min(2, 2 * at / Math.max(.01, speed + Math.sqrt(speed ** 2 + 2 * plan.acceleration * at)));
      preview.push({ box: body(point, plan.profile), at, time });
    }
    for (const j of near) {
      const x = c.x[j], z = c.z[j], velocity = c.displacement(j);
      const first = preview[0].box;
      const initial = clearance(first, x, z, this.radius);
      const along = (x - first.x) * first.cos + (z - first.z) * first.sin;
      const flank = along <= first.front && along >= -first.back - this.radius;
      const margin = Math.min(.12, .02 + speed * .02);
      const horizon = flank ? Math.max(stopping + 1, along + first.back + .5) : stopping + 1;
      let nearest = Infinity, closest = preview[0].box;
      let limit = Infinity, previous = Infinity;
      for (const { box, at, time } of preview) {
        const gap = clearance(box, x, z, this.radius);
        if (at <= horizon && gap < nearest) { nearest = gap; closest = box; }
        // A committed driver needs room to finish braking. A walker
        // outside that corridor can still move parallel to it or away.
        const predicted = clearance(box, x + time * HZ * velocity.x, z + time * HZ * velocity.z, this.radius);
        const effective = at > stopping + .8 ? Math.min(gap, predicted) : gap;
        // Someone waiting alongside a long vehicle may be close to
        // its flank without being in its path. Only a closing gap counts.
        if (effective < Math.min(margin, initial - 1e-7) && limit === Infinity) {
          const fraction = previous > margin && at > 0 ? (margin - effective) / (previous - effective) : 0;
          limit = Math.max(0, at - interval * fraction - .8);
        }
        previous = effective;
      }
      if ((flank || speed > .1) && nearest >= margin && nearest < .36) {
        this.approaches[j].push({ vehicle: i + 1, box: closest, gap: nearest, margin: .25 });
      }
      if (limit < (this.limits[i]?.gap ?? Infinity)) {
        this.limits[i] = { gap: limit, entity: this.vehicleCount + j + 1 };
      }
    }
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
      if (gap < .25) this.approaches[j].push({ vehicle: i + 1, box, gap, margin: .19 });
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

  step() {
    for (const list of this.approaches) list.length = 0;
    this.brakingFor.fill(0);
    for (let i = 0; i < this.vehicleCount; i++) this.anticipate(i);
    this.fleet.step(this);
    this.passingVehicles();
    this.crowd.step(undefined, this);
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
      yieldingVehicles, waitingWalkers, yields: this.yields, resumes: this.resumes,
      closest: Number.isFinite(this.closest) ? this.closest : null, impacts: this.impacts, overlaps: this.overlaps };
  }

  hashInto(hash: Hash) {
    this.crowd.hashInto(hash);
    this.fleet.hashInto(hash);
    hash.update(this.yieldingTo).update(JSON.stringify(this.stats()));
  }
}
