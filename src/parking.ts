import type { TripPlan } from './drive.js';
import { alternativeJourney, nextJourney } from './destinations.js';
import { footprint } from './roadSpace.js';
import { sampleCourse, type DriveSample } from './driveCourse.js';
import { parkingPath, passesParked, type Manoeuvre } from './parkingPath.js';
import type { ParkingLayout } from './parkingLayout.js';
import { vehicles } from './turns.js';
import type { VehicleStatus } from './protocol.js';

interface Driver { plan: TripPlan; pose: DriveSample; speed: number }
interface Visit {
  road: TripPlan;
  site: ParkingLayout;
  path: Manoeuvre;
  merge: NonNullable<TripPlan['merge']>;
  blocker: number;
}

// A visit exists only from the instant a driver can start entering a
// physically available space until the reverse movement clears it.
export class Parking {
  private readonly visits = new Map<number, Visit>();
  private readonly spaces: number;
  private arrivals = 0;
  private departures = 0;
  private alternatives = 0;

  constructor(private readonly drivers: Driver[]) {
    const spaces = new Set<string>();
    const graphs = new Set(drivers.map(d => d.plan.journey!.graph));
    for (const graph of graphs) for (const targets of graph.targets) for (const target of targets) {
      for (const bay of graph.parking?.get(target.lot!)?.bays ?? []) spaces.add(target.lot + '/' + bay.id);
    }
    this.spaces = spaces.size;
  }

  private free(site: ParkingLayout, space: number) {
    for (const v of this.visits.values()) if (v.site.lot === site.lot && v.path.bay.id === space) return false;
    return true;
  }

  private busy(site: ParkingLayout, i: number) {
    for (const [j, v] of this.visits) {
      if (i !== j && site.lot === v.site.lot && this.drivers[j].plan.manoeuvre !== 'parked') return j + 1;
    }
    return 0;
  }

  // A candidate must clear the cars already there and leave them a
  // way back out. The aisle is shared in both directions.
  private fits(path: Manoeuvre, site: ParkingLayout, profile: number) {
    const parked = footprint(sampleCourse(path.entry, path.entry.length), profile);
    for (const [j, v] of this.visits) {
      if (site.lot !== v.site.lot) continue;
      const d = this.drivers[j];
      if (!passesParked(path.entry, profile, footprint(d.pose, d.plan.profile)) ||
          !passesParked(v.path.exit, d.plan.profile, parked)) return false;
    }
    return true;
  }

  // Compare the entire opening with queued vehicles, other driveways and
  // drivers that can reach the opening within their braking distance.
  private gap(i: number, visit: Visit, leaving: boolean) {
    const { merge, path } = visit;
    const rear = vehicles[visit.road.profile].rear;
    for (let j = 0; j < this.drivers.length; j++) {
      if (i === j) continue;
      const { plan, pose, speed } = this.drivers[j];
      const other = vehicles[plan.profile];
      const lookBack = rear + other.wheelbase + other.front + 2.5 + speed * speed / (2 * plan.deceleration);
      if (plan.merge) {
        const active = this.visits.get(j)!;
        if (!plan.merge.holding || merge.link.id !== plan.merge.link.id) continue;
        const offset = (plan.merge.fraction - merge.fraction) * (merge.link.end - merge.link.start);
        if (offset < path.forwardRoom + other.rear + 2 && offset + (active?.path.forwardRoom ?? 28) > -rear - 2) return j + 1;
        continue;
      }
      for (const link of plan.course.links!) {
        if (link.id !== merge.link.id) continue;
        const offset = pose.distance - link.start - merge.fraction * (link.end - link.start);
        if (offset < path.forwardRoom + other.rear + 2 && offset >= (leaving ? -lookBack : 0)) return j + 1;
      }
    }
    return 0;
  }

  // Called after all poses for this tick are committed, in stable driver
  // order. En-route drivers neither claim a bay nor force another to wait.
  enter(i: number, queues: Map<string, number>): TripPlan | number {
    const road = this.drivers[i].plan;
    const { graph, variant, target } = road.journey!;
    const site = graph.parking!.get(target.lot!)!;
    const lane = graph.lanes.get(target.lane)!.paths[variant].course;
    const link = road.course.links!.at(-1)!;
    const merge = { link, fraction: target.station / lane.length, holding: true };
    const busy = this.busy(site, i);
    for (const bay of site.bays) {
      if (!this.free(site, bay.id)) continue;
      if (busy) {
        // Do not wait across the mouth of an aisle that a reversing
        // vehicle needs to leave. Drive on to another lot while it exits.
        if (this.drivers[busy - 1].plan.manoeuvre === 'reversing') break;
        return busy;
      }
      const path = parkingPath(site, bay, lane, target.station, road.profile);
      if (!path || !this.fits(path, site, road.profile)) continue;
      const visit = { road, path, site, merge, blocker: 0 };
      const blocker = this.gap(i, visit, false);
      if (blocker) return blocker;
      this.visits.set(i, visit);
      return { ...road, course: path.entry, start: 0, cruise: 2.2, crossings: [], merge, manoeuvre: 'entering' };
    }
    this.alternatives++;
    return { ...road, ...alternativeJourney(road, queues, site => site.bays.some(b => this.free(site, b.id))) };
  }

  parked(i: number) {
    const d = this.drivers[i];
    d.plan.manoeuvre = 'parked';
    d.plan.merge!.holding = false;
    this.arrivals++;
  }

  reverse(i: number): TripPlan | number {
    const visit = this.visits.get(i)!;
    const blocker = this.busy(visit.site, i);
    if (blocker) return blocker;
    return { ...this.drivers[i].plan, course: visit.path.exit, start: 0, cruise: 1.6, manoeuvre: 'reversing' };
  }

  leave(i: number, trip: number, queues: Map<string, number>): TripPlan {
    const { road } = this.visits.get(i)!;
    this.visits.delete(i);
    this.departures++;
    return { ...road, ...nextJourney(road, i + 1, trip, queues) };
  }

  prepare() {
    for (const [i, v] of this.visits) {
      const d = this.drivers[i];
      if (d.plan.manoeuvre === 'entering' && d.pose.distance >= v.path.clearAt) v.merge.holding = false;
      if (d.plan.manoeuvre !== 'reversing' || v.merge.holding) continue;
      const stopping = d.speed ** 2 / (2 * d.plan.deceleration);
      if (v.path.mergeAt - d.pose.distance > stopping + .5) continue;
      v.blocker = this.gap(i, v, true);
      if (!v.blocker) v.merge.holding = true;
    }
  }

  limit(i: number) {
    const v = this.visits.get(i);
    if (v?.blocker) return { gap: Math.max(0, v.path.mergeAt - this.drivers[i].pose.distance), entity: v.blocker };
  }

  status(i: number): VehicleStatus['parking'] {
    const { manoeuvre, journey } = this.drivers[i].plan;
    const lot = journey!.target.lot;
    if (!lot) return;
    const visit = this.visits.get(i);
    if (visit) return { lot, phase: manoeuvre === 'leaving' ? 'reversing' : manoeuvre!, space: visit.path.bay.id,
      ...(visit.blocker && { reason: 'Waiting for a gap' }) };
    return journey!.alternative ? { lot, phase: 'searching', reason: 'Lot ' + journey!.alternative + ' unavailable' }
      : { lot, phase: 'approach' };
  }

  stats() {
    let parking = 0, reversing = 0;
    for (const i of this.visits.keys()) {
      const state = this.drivers[i].plan.manoeuvre;
      if (state === 'entering') parking++;
      if (state === 'reversing') reversing++;
    }
    return { spaces: this.spaces, occupied: this.visits.size, parking, reversing,
      arrivals: this.arrivals, departures: this.departures, alternatives: this.alternatives };
  }

  decisions() {
    return [...this.visits].map(([i, v]) => [i, v.site.lot, v.path.bay.id, this.drivers[i].plan.manoeuvre,
      v.merge.holding, v.blocker]);
  }
}
