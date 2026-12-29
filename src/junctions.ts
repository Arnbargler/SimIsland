import { ahead, type TripPlan } from './drive.js';
import type { DriveCourse } from './driveCourse.js';
import type { FleetTraffic } from './fleet.js';
import type { VehicleStatus } from './protocol.js';
import { vehicles } from './turns.js';

type Movement = NonNullable<DriveCourse['junctions']>[number];
type Link = NonNullable<DriveCourse['links']>[number];
type Status = NonNullable<VehicleStatus['junction']>;
interface Driver {
  plan: TripPlan;
  pose: { distance: number };
  speed: number;
  odometer: number;
}
interface Approach {
  i: number;
  movement: Movement;
  gap: number;
  arrived: number;
  state: Status['state'];
  blocker?: number;
}
const rank = { straight: 0, right: 1, left: 2 };

// Project a leader onto the follower's route by shared lane, not by
// winding direction or percentage of a lap. At a merge or fork the
// common lane extends into the corresponding half of its connector.
function locate(d: Driver) {
  const p = d.pose.distance, { links, junctions } = d.plan.course;
  const k = junctions!.findIndex(j => j.end > p);
  const i = k < 0 ? 0 : k, turn = junctions![i];
  const link = links![i];
  if (p <= link.end) return { link, fraction: (p - link.start) / (link.end - link.start), offset: 0 };
  if (p - turn.start < turn.end - p) return { link, fraction: 1, offset: p - turn.start };
  return { link: links![(i + 1) % links!.length], fraction: 0, offset: p - turn.end };
}

export class Junctions {
  private readonly lanes: Map<string, Link>[];
  private readonly occupants = new Map<string, number[]>();
  private positions: ReturnType<typeof locate>[] = [];
  private readonly active: (Approach | undefined)[];
  private readonly leaveAt: number[];
  private passed = 0;

  constructor(private readonly drivers: Driver[]) {
    this.lanes = drivers.map(d => new Map(d.plan.course.links!.map(l => [l.id, l])));
    for (const lanes of this.lanes) for (const id of lanes.keys()) this.occupants.set(id, []);
    this.active = Array(drivers.length);
    this.leaveAt = Array(drivers.length).fill(0);
  }

  distance(i: number, other: number) {
    const d = this.drivers[i], p = this.positions[other], lane = this.lanes[i].get(p.link.id);
    if (!lane) return Infinity;
    const station = lane.start + (lane.end - lane.start) * p.fraction + p.offset;
    const course = d.plan.course;
    return ahead(course, d.pose.distance, (station + course.length) % course.length);
  }

  // The exit needs room for the entire body plus the usual following gap.
  // A queue on the far side must not draw the next driver into the box.
  private blockedExit(a: Approach) {
    const v = vehicles[this.drivers[a.i].plan.profile];
    const needed = v.rear + v.wheelbase + v.front + 2;
    let room = needed, blocker = 0;
    for (const j of this.occupants.get(a.movement.to)!) {
      if (j === a.i) continue;
      const p = this.positions[j];
      const rear = (p.link.end - p.link.start) * p.fraction + p.offset - vehicles[this.drivers[j].plan.profile].rear;
      if (rear < room) { room = rear; blocker = j + 1; }
    }
    return blocker;
  }

  // All contenders see one snapshot. First honour committed vehicles,
  // then arrival at braking range. Simultaneous approaches prefer through
  // traffic, then right turns, then left turns and finally the stable ID.
  decide(tick: number, traffic?: FleetTraffic) {
    this.positions = this.drivers.map(locate);
    for (const list of this.occupants.values()) list.length = 0;
    for (let i = 0; i < this.positions.length; i++) this.occupants.get(this.positions[i].link.id)!.push(i);
    const granted = new Set<number>(), candidates: Approach[] = [];
    for (const [i, d] of this.drivers.entries()) {
      const old = this.active[i];
      if (old?.state === 'committed') { granted.add(i); continue; }
      this.active[i] = undefined;
      const { course, profile, deceleration } = d.plan;
      const v = vehicles[profile], nose = v.front + v.wheelbase;
      const stopping = d.speed ** 2 / (2 * deceleration);
      for (const movement of course.junctions!) {
        if (movement.end <= movement.start) continue;
        const gap = ahead(course, d.pose.distance, movement.start) - nose;
        if (gap > Math.max(35, stopping + 2)) continue;
        const a: Approach = { i, movement, gap, state: 'approaching',
          arrived: old?.movement === movement ? old.arrived : -1 };
        this.active[i] = a;
        // A pedestrian holding this approach can finish crossing while
        // other movements proceed. Never reserve a junction from a queue.
        if (gap > stopping + 1 || (traffic?.obstacle(i)?.gap ?? Infinity) <= gap + .001) {
          a.arrived = -1;
        } else {
          const exit = this.blockedExit(a);
          if (exit) { a.state = 'exit blocked'; a.blocker = exit; a.arrived = -1; }
          else {
            if (a.arrived < 0) a.arrived = tick;
            candidates.push(a);
          }
        }
        break;
      }
    }
    candidates.sort((a, b) => a.arrived - b.arrived ||
      rank[a.movement.turn] - rank[b.movement.turn] || a.i - b.i);
    for (const a of candidates) {
      const d = this.drivers[a.i];
      const conflict = d.plan.conflicts.find(c => c.here === a.movement && granted.has(c.other) &&
        this.active[c.other]?.movement === c.there);
      if (conflict) {
        a.state = 'yielding';
        a.blocker = conflict.other + 1;
      } else granted.add(a.i);
    }
  }

  limit(i: number) {
    const a = this.active[i];
    if (a?.blocker) return { gap: a.gap < 1e-6 ? 0 : a.gap, entity: a.blocker };
  }

  // Claim only after an accepted step takes the vehicle beyond its last
  // service-braking point. Release when the tail clears the rounded kerb.
  moved(i: number, distance: number) {
    const a = this.active[i];
    if (!a) return;
    const d = this.drivers[i], m = a.movement, v = vehicles[d.plan.profile];
    if (a.state !== 'committed') {
      a.gap -= distance;
      if (a.blocker || a.gap >= d.speed ** 2 / (2 * d.plan.deceleration) - 1e-7) return;
      this.leaveAt[i] = d.odometer + a.gap + v.wheelbase + v.front +
        (m.end - m.start) - (m.inset ?? 0) + v.rear;
      a.state = 'committed';
    }
    if (d.odometer >= this.leaveAt[i]) {
      this.active[i] = undefined;
      this.leaveAt[i] = 0;
      this.passed++;
    }
  }

  status(i: number): Status | undefined {
    const a = this.active[i];
    if (a) return { id: a.movement.id, turn: a.movement.turn, state: a.state, blocker: a.blocker };
  }

  stats() {
    let yielding = 0, committed = 0, blockedExits = 0;
    for (const a of this.active) {
      if (a?.state === 'committed') committed++;
      if (a?.state === 'yielding') yielding++;
      if (a?.state === 'exit blocked') blockedExits++;
    }
    return { passed: this.passed, yielding, committed, blockedExits };
  }

  decisions() {
    return this.active.map((a, i) => a && [a.movement.id, a.state, a.arrived, a.blocker, this.leaveAt[i]]);
  }
}
