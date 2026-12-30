import type { Hash } from 'node:crypto';
import { Crowd } from './crowd.js';
import { Fleet } from './fleet.js';
import { footprint } from './drive.js';
import { corners } from './geometry.js';
import { insetLot } from './lots.js';
import { clearSegment, clearTiles, type Waypoint } from './navigation.js';
import { parkingFrame, type ParkingLayout } from './parkingLayout.js';
import { HZ, type OccupantStatus, type OwnershipStats, type RiderStatus } from './protocol.js';
import { sample } from './sample.js';
import { vehicles } from './turns.js';
import { vehicleGap } from './vehicleObstacles.js';
import type { Point, Rect } from './world.js';

const capacities = [4, 5, 5, 9, 4];
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
interface Rider {
  person: number; car: number; seat: number;
  phase: RiderStatus['phase'];
  lot?: number; door?: Point; goal?: Point; until: number;
}
type CarBody = Rect & { car: number };
interface Party {
  people: Rider[];
  visiting: boolean;
  nextDoor: number;
  blocked: boolean;
}

// Entity IDs remain stable within the run. A carried resident has one seat,
// no independent collision body, and a world pose derived from that seat.
export class Occupants {
  private readonly parties: Party[];
  private readonly residents: (Rider | undefined)[];
  private boardings = 0;
  private alightings = 0;
  private passengerBoardings = 0;
  private blockedDoors = 0;
  readonly riding: Uint8Array;

  constructor(private readonly crowd: Crowd, private readonly fleet: Fleet) {
    this.residents = Array(crowd.x.length);
    this.riding = new Uint8Array(crowd.x.length + fleet.x.length);
    this.parties = fleet.drivers.map(() => ({ people: [], visiting: false, nextDoor: 0, blocked: false }));
    const assign = (car: number, person: number) => {
      const party = this.parties[car];
      if (party.people.length >= capacities[fleet.drivers[car].plan.profile] || this.residents[person]) throw new Error('Invalid seat assignment');
      const rider: Rider = { person, car, seat: party.people.length, phase: 'riding', until: 0 };
      party.people.push(rider);
      this.residents[person] = rider;
      this.board(rider, false);
    };
    for (let car = 0; car < fleet.x.length; car++) if (!fleet.drivers[car].plan.journey?.service) assign(car, car);
    let person = fleet.x.length;
    // Seeded parties include solo drivers, one passenger and some full
    // vehicles. Fill only available seats using distinct existing residents.
    for (let car = 0; car < fleet.x.length && person < crowd.x.length; car++) {
      if (fleet.drivers[car].plan.journey?.service) continue;
      const size = sample(crowd.arena.scenario.seed, car + 1, 0, 41);
      const capacity = capacities[fleet.drivers[car].plan.profile];
      const passengers = size < .12 ? capacity - 1 : size < .45 ? 1 : 0;
      for (let k = 0; k < passengers && person < crowd.x.length; k++) assign(car, person++);
    }
    this.sync();
  }

  private id(person: number) { return this.fleet.x.length + person + 1; }

  private point(car: number, along: number, across: number): Point {
    const { pose } = this.fleet.drivers[car], c = Math.cos(pose.heading), s = Math.sin(pose.heading);
    return { x: pose.x + c * along - s * across, z: pose.z + s * along + c * across };
  }

  seat(r: Rider): Point {
    const v = vehicles[this.fleet.drivers[r.car].plan.profile];
    const row = Math.floor(r.seat / 2), rows = Math.ceil(capacities[this.fleet.drivers[r.car].plan.profile] / 2);
    const along = v.wheelbase * .65 - row * ((v.wheelbase * .65 + v.rear * .5) / Math.max(1, rows - 1));
    return this.point(r.car, along, v.width * (r.seat % 2 ? .23 : -.23));
  }

  private doors(r: Rider): Point[] {
    const profile = this.fleet.drivers[r.car].plan.profile, v = vehicles[profile];
    const along = r.seat === 0 || r.seat === 1 ? v.wheelbase * .65 : v.wheelbase * .22;
    const side = r.seat % 2 || (profile === 3 && r.seat) ? 1 : -1;
    const point = (s: number) => this.point(r.car, along, s * (v.width / 2 + this.crowd.arena.radius + vehicleGap + .16));
    return profile === 3 && r.seat > 0 ? [point(1)] : [point(side), point(-side)];
  }

  private pos(r: Rider) { return { x: this.crowd.x[r.person], z: this.crowd.z[r.person] }; }
  private site(car: number) {
    const { journey } = this.fleet.drivers[car].plan;
    return journey!.graph.parking!.get(journey!.target.lot!)!;
  }

  private destination(r: Rider, site: ParkingLayout) {
    const frame = parkingFrame(site), points = corners(site.frontage.pad).map(frame.local);
    const left = Math.min(...points.map(p => p.x)), right = Math.max(...points.map(p => p.x));
    const front = Math.min(...points.map(p => p.z)), back = Math.max(...points.map(p => p.z));
    const columns = Math.max(1, Math.floor((right - left - 1.6) / 1.05));
    const x = right - .9 - (r.seat % columns) * 1.05;
    const z = front + 1.25 + Math.floor(r.seat / columns) * 1.05;
    return frame.world(x, Math.min(z, back - .7));
  }

  // Short local visibility search through the building's actual open door
  // and around existing car bodies. The crowd solver still sweeps every step.
  private route(from: Point, to: Point, site: ParkingLayout, boxes: Rect[]): Waypoint[] | undefined {
    const a = this.crowd.arena, r = a.radius + vehicleGap;
    const clear = (p: Point, q: Point) => clearSegment(a, p.x, p.z, q.x, q.z) &&
      clearTiles(boxes, p.x, p.z, q.x, q.z, r);
    if (!clear(from, from) || !clear(to, to)) return;
    if (clear(from, to)) return [to];
    const guides = [from, to, site.frontage.door, ...boxes.flatMap(b => corners(insetLot(b, -r - .15))),
      ...site.frontage.walls.flatMap(b => corners(insetLot(b, -a.radius - .15)))];
    const nodes = guides.filter(p => clear(p, p));
    const costs = nodes.map(() => Infinity), previous = nodes.map(() => -1);
    const open = new Set(nodes.keys());
    costs[0] = 0;
    while (open.size) {
      let i = -1, best = Infinity;
      for (const j of open) if (costs[j] < best) { i = j; best = costs[j]; }
      if (i < 0) return;
      if (i === 1) {
        const path: Waypoint[] = [];
        for (let j = i; j > 0; j = previous[j]) path.unshift(j === 1 ? to : { ...nodes[j], passRadius: .12 });
        return path;
      }
      open.delete(i);
      for (const j of open) {
        const cost = best + distance(nodes[i], nodes[j]);
        if (cost < costs[j] && clear(nodes[i], nodes[j])) { costs[j] = cost; previous[j] = i; }
      }
    }
  }

  private nearbyBoxes(site: ParkingLayout) {
    const p = site.frontage.footprint;
    const boxes: CarBody[] = [];
    for (const [car, d] of this.fleet.drivers.entries()) {
      if (d.pose.x > p.minX - 12 && d.pose.x < p.maxX + 12 &&
          d.pose.z > p.minZ - 12 && d.pose.z < p.maxZ + 12) boxes.push({ ...footprint(d.pose, d.plan.profile), car });
    }
    return boxes;
  }

  private clearDoor(r: Rider, p: Point, boxes: CarBody[]) {
    const a = this.crowd.arena, { pose } = this.fleet.drivers[r.car];
    const c = Math.cos(pose.heading), s = Math.sin(pose.heading);
    const side = Math.sign((p.z - pose.z) * c - (p.x - pose.x) * s);
    // Inspect the opening all the way from the hull to the standing point.
    // The person's own cabin is the only body exempt from this transfer.
    const gap = a.radius + vehicleGap + .16;
    const door = { x: p.x + s * side * gap, z: p.z - c * side * gap };
    if (!clearSegment(a, door.x, door.z, p.x, p.z) ||
        !clearTiles(boxes.filter(b => b.car !== r.car), door.x, door.z, p.x, p.z, a.radius + vehicleGap) ||
        !clearTiles(boxes, p.x, p.z, p.x, p.z, a.radius + vehicleGap)) return false;
    const dx = p.x - door.x, dz = p.z - door.z;
    for (let i = 0; i < this.crowd.x.length; i++) {
      if (i === r.person || this.crowd.aboard(i)) continue;
      const x = this.crowd.x[i] - door.x, z = this.crowd.z[i] - door.z;
      const t = Math.max(0, Math.min(1, (x * dx + z * dz) / (dx * dx + dz * dz)));
      if ((x - t * dx) ** 2 + (z - t * dz) ** 2 < (2 * a.radius + .04) ** 2) return false;
    }
    return true;
  }

  private board(r: Rider, count = true) {
    r.phase = 'riding';
    r.door = undefined; r.goal = undefined; r.until = 0;
    this.crowd.task(r.person, [this.seat(r)], 3);
    this.riding[this.id(r.person) - 1] = 1;
    if (count) {
      this.boardings++;
      if (r.seat) this.passengerBoardings++;
    }
  }

  // Transfers are resolved before the next movement sweep. An occupied
  // door leaves the person where they are; no timer bypasses clearance.
  update() {
    const tick = this.fleet.tick;
    for (const [car, party] of this.parties.entries()) {
      const d = this.fleet.drivers[car];
      if (!party.people.length) continue;
      if (d.plan.manoeuvre !== 'parked') {
        party.visiting = false; party.blocked = false;
        for (const r of party.people) if (r.phase === 'riding') r.lot = undefined;
        continue;
      }
      if (!party.visiting) {
        party.visiting = true; party.nextDoor = tick;
        for (const r of party.people) {
          r.phase = 'exiting'; r.lot = d.plan.journey!.target.lot;
        }
      }
      const site = this.site(car);
      // One transfer per door service interval. Walking and visits run
      // concurrently, including for passengers in the same party.
      if (tick < party.nextDoor) continue;
      party.nextDoor = tick + HZ / 2;
      party.blocked = false;
      const boxes = this.nearbyBoxes(site);
      let transferred = false;
      for (const r of party.people) {
        const p = this.pos(r);
        if (r.phase === 'exiting') {
          if (transferred) continue;
          const goal = this.destination(r, site);
          let unloaded = false;
          for (const door of this.doors(r)) {
            if (!this.clearDoor(r, door, boxes)) continue;
            const route = this.route(door, goal, site, boxes);
            if (!route) continue;
            this.crowd.x[r.person] = door.x; this.crowd.z[r.person] = door.z;
            this.crowd.task(r.person, route, 1);
            this.riding[this.id(r.person) - 1] = 0;
            r.phase = 'walking to lot'; r.goal = goal; r.door = door;
            this.alightings++; unloaded = transferred = true; break;
          }
          if (!unloaded) { party.blocked = true; this.blockedDoors++; }
          continue;
        }
        if (r.phase === 'walking to lot' && distance(p, r.goal!) < 1e-7) {
          r.phase = 'visiting';
          this.crowd.task(r.person, [p], 2);
          r.until = tick + 5 * HZ;
          this.crowd.trips[r.person]++;
          this.crowd.completed++;
        }
        if (r.phase === 'visiting' && tick >= r.until) {
          for (const door of this.doors(r)) {
            const route = this.route(p, door, site, boxes);
            if (!route) continue;
            this.crowd.task(r.person, route, 1);
            r.phase = 'returning'; r.door = door;
            break;
          }
          if (r.phase === 'visiting') { party.blocked = true; this.blockedDoors++; }
        }
        if (r.phase === 'returning' && !clearTiles(boxes, r.door!.x, r.door!.z, r.door!.x, r.door!.z,
          this.crowd.arena.radius + vehicleGap)) {
          for (const door of this.doors(r)) {
            const route = this.route(p, door, site, boxes);
            if (!route) continue;
            this.crowd.task(r.person, route, 1); r.door = door;
            break;
          }
        }
        if (r.phase === 'returning' && distance(p, r.door!) < 1e-7) {
          r.phase = 'boarding';
        }
        if (r.phase === 'boarding') {
          if (transferred) continue;
          if (this.clearDoor(r, r.door!, boxes)) { this.board(r); transferred = true; }
          else { party.blocked = true; this.blockedDoors++; }
        }
      }
    }
  }

  ready(car: number) {
    const p = this.parties[car];
    return p.visiting && p.people.every(r => r.phase === 'riding');
  }

  sync() {
    for (const r of this.residents) if (r && this.crowd.aboard(r.person)) {
      const p = this.seat(r);
      this.crowd.x[r.person] = p.x; this.crowd.z[r.person] = p.z;
    }
  }

  person(id: number): RiderStatus | undefined {
    const r = this.residents[id - this.fleet.x.length - 1];
    if (!r) return;
    return { vehicle: r.car + 1, seat: r.seat + 1, owner: r.seat === 0, phase: r.phase,
      ...(r.lot && { lot: r.lot }), ...(r.door && { door: r.door }) };
  }

  vehicle(id: number): OccupantStatus {
    const p = this.parties[id - 1];
    const occupants = p.people.filter(r => this.crowd.aboard(r.person)).map(r => this.id(r.person));
    const party = p.people.map(r => this.id(r.person));
    const waitingFor = party.filter(person => !occupants.includes(person));
    return { owner: party[0], capacity: capacities[this.fleet.drivers[id - 1].plan.profile],
      occupants, party, ...(waitingFor.length && { waitingFor }) };
  }

  stats(): OwnershipStats {
    let walking = 0, visiting = 0, aboard = 0, waitingVehicles = 0, seats = 0;
    for (const [i, p] of this.parties.entries()) {
      if (!p.people.length) continue;
      seats += capacities[this.fleet.drivers[i].plan.profile];
      if (p.visiting && !this.ready(i)) waitingVehicles++;
      for (const r of p.people) {
        if (this.crowd.aboard(r.person)) aboard++;
        else if (r.phase === 'visiting') visiting++;
        else walking++;
      }
    }
    return { owners: this.parties.filter(p=>p.people.length).length, seats, aboard, walking, visiting, waitingVehicles,
      boardings: this.boardings, alightings: this.alightings, passengerBoardings: this.passengerBoardings, blockedDoors: this.blockedDoors };
  }

  capture() {
    return { vehicles: this.parties.flatMap((p, i) => p.people.length ? [this.vehicle(i + 1)] : []),
      residents: this.residents.flatMap((r, i) => r ? [{ id: this.id(i), state: this.person(this.id(i))! }] : []) };
  }

  hashInto(hash: Hash) {
    hash.update(JSON.stringify([this.parties, this.stats()]));
  }
}
