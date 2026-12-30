import { overlaps } from './geometry.js';
import { ahead, footprint, type TripPlan } from './drive.js';
import { coursePoints, type DriveCourse } from './driveCourse.js';
import type { FleetTraffic } from './fleet.js';
import { CONTROL_WAIT, HZ, type VehicleStatus } from './protocol.js';
import type { TrafficControls } from './signals.js';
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
  held?:boolean;
  priority?:number;
}
const rank = { straight: 0, right: 1, left: 2, turnaround: 3 };

// Project a leader onto the follower's route by shared lane, not by
// winding direction or percentage of a lap. At a merge or fork the
// common lane extends into the corresponding half of its connector.
function locate(d: Driver) {
  const merge = d.plan.merge;
  if (merge?.holding) return { link: merge.link, fraction: merge.fraction, offset: 0 };
  const p = d.pose.distance, { links, junctions } = d.plan.course;
  const k = junctions!.findIndex(j => j.end > p);
  const i = k < 0 ? (d.plan.course.open ? links!.length - 1 : 0) : k, turn = junctions![i];
  const link = links![i];
  if (p <= link.end) return { link, fraction: (p - link.start) / (link.end - link.start), offset: 0 };
  if (p - turn.start < turn.end - p) return { link, fraction: 1, offset: p - turn.start };
  return { link: links![(i + 1) % links!.length], fraction: 0, offset: p - turn.end };
}

export class Junctions {
  private readonly lanes: Map<string, Link>[];
  private readonly occupants = new Map<string, number[]>();
  private readonly conflicts = new Map<string, boolean>();
  private positions: ReturnType<typeof locate>[] = [];
  private readonly active: (Approach | undefined)[];
  private readonly leaveAt: number[];
  private readonly stopDwell: ({movement:Movement;since:number;done:boolean}|undefined)[];
  private passed = 0;
  private laneChanges=0;
  private readonly multilane: boolean;

  constructor(private readonly drivers: Driver[],private readonly controls?:TrafficControls) {
    this.multilane=drivers.some(d=>d.plan.journey?.graph.roads.some(r=>r.lanes===4));
    this.lanes = drivers.map(d => new Map(d.plan.course.links!.map(l => [l.id, l])));
    for (const lanes of this.lanes) for (const id of lanes.keys()) this.occupants.set(id, []);
    this.active = Array(drivers.length);
    this.leaveAt = Array(drivers.length).fill(0);
    this.stopDwell=Array(drivers.length);
  }

  changed(i: number) {
    const links = this.drivers[i].plan.course.links!;
    this.lanes[i] = new Map(links.map(l => [l.id, l]));
    for (const { id } of links) if (!this.occupants.has(id)) this.occupants.set(id, []);
    const approach = this.active[i];
    if (approach && !this.drivers[i].plan.course.junctions!.includes(approach.movement)) {
      this.active[i] = undefined;
      this.stopDwell[i]=undefined;
    }
  }

  // The destination graph can introduce a new pair of movements mid-run.
  // Test their actual centred sweeps once per connector and model pair.
  private incompatible(a: Approach, b: Approach) {
    const x = a.movement, y = b.movement;
    if (x.id !== y.id) return false;
    if (x.turn === 'turnaround') return true;
    if (x.from === y.from && x.to === y.to) return false;
    if (x.from === y.from || x.to === y.to) return true;
    const key = x.key! < y.key! ? x.key + '|' + y.key : y.key + '|' + x.key;
    if (!this.conflicts.has(key)) {
      const bodies = (a: Approach) => {
        const { course, profile } = this.drivers[a.i].plan;
        return coursePoints(course.samples, a.movement.start, a.movement.end).map(p => footprint(p, profile));
      };
      const first = bodies(a), second = bodies(b);
      this.conflicts.set(key, first.some(p => second.some(q => overlaps(p, q, .35))));
    }
    return this.conflicts.get(key);
  }

  distance(i: number, other: number) {
    const d = this.drivers[i], p = this.positions[other], lane = this.lanes[i].get(p.link.id);
    if (!lane) return Infinity;
    const course = d.plan.course;
    if (course.open) {
      // The same directed lane can appear twice when returning to a
      // destination behind the start. Compare only upcoming occurrences.
      for (const link of course.links!) {
        if (link.id !== p.link.id) continue;
        const gap = link.start + (link.end - link.start) * p.fraction + p.offset - d.pose.distance;
        if (gap >= 0) return gap;
      }
      return Infinity;
    }
    const station = lane.start + (lane.end - lane.start) * p.fraction + p.offset;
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
  committed(node:string){return this.active.some(a=>a?.state==='committed'&&a.movement.id===node);}

  private hold(a:Approach,id:number,kind:'stop'|'yield'|'signal',reason:string){
    a.held=true;a.state='yielding';
    this.controls!.junctionWait(a.i,{id,kind,reason});
  }

  decide(tick: number, traffic?: FleetTraffic) {
    this.positions = this.drivers.map(locate);
    for (const list of this.occupants.values()) list.length = 0;
    for (let i = 0; i < this.positions.length; i++) this.occupants.get(this.positions[i].link.id)!.push(i);
    const granted = new Set<number>(), candidates: Approach[] = [], prospects: Approach[]=[];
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
        const rule=this.controls?.rule(movement);
        if(rule?.kind==='signal'){
          const color=this.controls!.color(rule);
          if(color==='red'||color==='amber'&&(d.speed<=.05||gap>=stopping-.02)){
            this.hold(a,rule.id,rule.kind,color+' light');
            break;
          }
        }
        if(rule?.kind==='stop'){
          let state=this.stopDwell[i];
          if(!state||state.movement!==movement)state=this.stopDwell[i]={movement,since:-1,done:false};
          if(!state.done){
            if(gap<=.03&&d.speed<.001){
              if(state.since<0)state.since=tick;
              if(tick-state.since>=HZ){state.done=true;this.controls!.stopped();}
            }else state.since=-1;
          }
          if(!state.done){this.hold(a,rule.id,rule.kind,'full stop required');break;}
        }
        if(rule?.kind==='yield')a.priority=1;
        if(rule?.kind==='stop')a.priority=2;
        const obstacle=traffic?.obstacle(i)?.gap??Infinity;
        if(this.controls?.signedNode(movement)&&gap<=stopping+Math.max(3,d.speed*3)&&
          obstacle>gap+.001&&!this.blockedExit(a))prospects.push(a);
        // A pedestrian holding this approach can finish crossing while
        // other movements proceed. Never reserve a junction from a queue.
        if (gap > stopping + 1 || obstacle <= gap + .001) {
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
    candidates.sort((a, b) => (a.priority??0)-(b.priority??0) || a.arrived - b.arrived ||
      Number(!!a.movement.weave)-Number(!!b.movement.weave) || rank[a.movement.turn] - rank[b.movement.turn] || a.i - b.i);
    for (const a of candidates) {
      const d = this.drivers[a.i];
      // A signed side street must yield to conflicting priority traffic
      // approaching within its reaction horizon, not just cars already
      // on the entry line. A blocked exit never gets this priority.
      const priority=a.priority&&prospects.find(b=>b.i!==a.i&&(b.priority??0)<a.priority!&&this.incompatible(a,b));
      if(priority){
        const rule=this.controls!.rule(a.movement)!;
        this.hold(a,rule.id,rule.kind as 'stop'|'yield','yield to priority traffic');
        a.blocker=priority.i+1;
        continue;
      }
      const other = d.plan.journey
        ? [...granted].find(i => this.incompatible(a, this.active[i]!))
        : d.plan.conflicts.find(c => c.here === a.movement && granted.has(c.other) &&
          this.active[c.other]?.movement === c.there)?.other;
      if (other !== undefined) {
        a.state = 'yielding';
        a.blocker = other + 1;
      } else granted.add(a.i);
    }
  }

  limit(i: number) {
    const a = this.active[i];
    if (a?.blocker||a?.held) return { gap: a.gap < 1e-6 ? 0 : a.gap, entity: a.blocker ?? CONTROL_WAIT };
  }

  // Claim only after an accepted step takes the vehicle beyond its last
  // service-braking point. Release when the tail clears the rounded kerb.
  moved(i: number, distance: number) {
    const a = this.active[i];
    if (!a) return;
    const d = this.drivers[i], m = a.movement, v = vehicles[d.plan.profile];
    if (a.state !== 'committed') {
      a.gap -= distance;
      if (a.blocker || a.held || a.gap >= d.speed ** 2 / (2 * d.plan.deceleration) - 1e-7) return;
      this.leaveAt[i] = d.odometer + a.gap + v.wheelbase + v.front +
        (m.end - m.start) - (m.inset ?? 0) + v.rear;
      a.state = 'committed';
    }
    if (d.odometer >= this.leaveAt[i]) {
      this.active[i] = undefined;
      this.stopDwell[i]=undefined;
      this.leaveAt[i] = 0;
      if(m.weave) this.laneChanges++;
      else if(m.weave===undefined) this.passed++;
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
    return { passed: this.passed, yielding, committed, blockedExits, ...(this.multilane&&{laneChanges:this.laneChanges}) };
  }

  decisions() {
    const active=this.active.map((a, i) => a && [a.movement.id, a.state, a.arrived, a.blocker, this.leaveAt[i]]);
    return this.controls?[active,this.stopDwell.map(s=>s&&[s.movement.key,s.since,s.done])]:active;
  }
}
