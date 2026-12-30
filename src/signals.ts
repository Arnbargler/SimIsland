import { resolveControls, type ControlApproach, type CrossingSite } from './controls.js';
import { ahead, type TripPlan } from './drive.js';
import type { DriveCourse } from './driveCourse.js';
import type { DriveCrossing } from './roadSpace.js';
import type { IslandMap } from './map.js';
import { crossingWidth, roadAsphalt, streetPoint } from './network.js';
import { HZ, type ControlStats, type ControlStatus, type SignalColor } from './protocol.js';
import type { Point, Rect } from './world.js';

type Movement=NonNullable<DriveCourse['junctions']>[number];
interface Driver {
  plan:TripPlan; pose:Point & {distance:number}; speed:number;
}
type Stage='green'|'amber'|'red';
interface Light {
  id:number; groups:ControlApproach[][]; group:number; stage:Stage; since:number;
}
interface Gate {
  id:number; site:CrossingSite; stage:Stage|'walk'|'clear'; since:number;
  pending:boolean; nx:number; nz:number; width:number; walkTicks:number;
}
interface Passage { gate:Gate; crossing:DriveCrossing }
interface Rule {id:number; kind:'stop'|'yield'|'signal'; light?:Light; group?:number}
const areaKey=(r:Rect)=>[r.minX,r.minZ,r.maxX,r.maxZ].join(':');
const movementKey=(m:Movement)=>m.id+':'+m.from.split('/')[0];

// Pair truly opposing approaches, including across different road IDs.
// A T or angled/multi-way junction gets additional phases as needed.
// All turns within a green phase still require swept-movement priority.
function phaseGroups(arms:ControlApproach[]) {
  const remaining=[...arms], groups:ControlApproach[][]=[];
  while(remaining.length){
    const a=remaining.shift()!;
    const opposite=remaining.findIndex(b=>a.heading.x*b.heading.x+a.heading.z*b.heading.z<-.96);
    groups.push(opposite<0?[a]:[a,remaining.splice(opposite,1)[0]]);
  }
  return groups;
}

export class TrafficControls {
  private readonly lights:Light[]=[];
  private readonly gates:Gate[]=[];
  private readonly rules=new Map<string,Rule>();
  private readonly byArea=new Map<string,Gate>();
  private readonly courses=new WeakMap<DriveCourse,Passage[]>();
  private readonly passing=new Map<number,number>(); // driver -> crossing control ID
  private readonly holds=new Map<number,{gap:number;status:ControlStatus}>();
  private readonly waiters=new Set<number>();
  private readonly junctionWaiters=new Map<number,ControlStatus>();
  private readonly signed=new Set<string>();
  private stopCount=0;
  private requests=0;
  private walks=0;
  private switches=0;

  constructor(map:IslandMap,private readonly archivedPedestrianTiming=false) {
    for(const {control,approaches,crossing} of resolveControls(map)){
      if(control.kind==='signal'){
        const groups=phaseGroups(approaches);
        const light:Light={id:control.id,groups,group:0,stage:'green',since:0};
        this.lights.push(light);
        for(const [group,arms] of groups.entries())for(const a of arms)this.rules.set(a.key,{id:control.id,kind:'signal',light,group});
      }else if(control.kind==='pedestrian'&&crossing){
        const normal=streetPoint(crossing.road,crossing.crossing.offset,1);
        const width=roadAsphalt(crossing.road);
        const gate:Gate={id:control.id,site:crossing,stage:'green',since:0,pending:false,
          nx:normal.x-crossing.centre.x,nz:normal.z-crossing.centre.z,width,
          walkTicks:Math.ceil((2*width/1.2+3)*HZ)};
        this.gates.push(gate);this.byArea.set(areaKey(crossing.crossing.area),gate);
      }else if(control.kind==='stop'||control.kind==='yield'){
        const a=approaches[0];this.rules.set(a.key,{id:control.id,kind:control.kind});
        this.signed.add(a.node.id);
      }
    }
  }

  rule(m:Movement){return this.rules.get(movementKey(m));}
  signedNode(m:Movement){return this.signed.has(m.id);}
  color(rule:Rule):SignalColor {
    return rule.light && rule.group===rule.light.group?rule.light.stage:'red';
  }
  stopped(){this.stopCount++;}
  junctionWait(i:number,status:ControlStatus){this.junctionWaiters.set(i,status);}
  status(i:number){return this.junctionWaiters.get(i)??this.holds.get(i)?.status;}
  limit(i:number){return this.holds.get(i);}

  private passages(plan:TripPlan){
    let list=this.courses.get(plan.course);
    if(!list){
      list=(plan.crossings??[]).flatMap(c=>{
        const gate=this.byArea.get(areaKey(c.area));return gate?[{gate,crossing:c}]:[];
      });
      this.courses.set(plan.course,list);
    }
    return list;
  }

  // Called once from the fleet's tick, before any proposed motion. The
  // light clock is simulation time, not wall time or browser FPS.
  advance(tick:number,drivers:Driver[],
          occupied?:(site:CrossingSite)=>boolean){
    this.junctionWaiters.clear();this.waiters.clear();this.holds.clear();
    for(const light of this.lights){
      const elapsed=tick-light.since;
      if(light.stage==='green'&&elapsed>=18*HZ){light.stage='amber';light.since=tick;}
      else if(light.stage==='amber'&&elapsed>=3*HZ){light.stage='red';light.since=tick;}
      // Junction signals run on their clock even when a driver is stranded.
      // The junction movement and physical collision checks remain separate.
      else if(light.stage==='red'&&elapsed>=2*HZ){
        light.group=(light.group+1)%light.groups.length;light.stage='green';light.since=tick;this.switches++;
      }
    }
    if(!this.gates.length)return;

    // Crossing amber grants passage only when braking normally would
    // overshoot the line. Keep a commitment until the entire body clears,
    // including across a route replacement that preserves its crossing.
    const busy=new Set<number>();
    const visits: {i:number;d:Driver;p:Passage;gap:number;on:boolean}[]=[];
    for(const [i,d] of drivers.entries()){
      const {plan,pose}=d;
      const braking=d.speed**2/(2*plan.deceleration);
      let retained=false;
      for(const p of this.passages(plan)){
        const {gate,crossing:c}=p;
        const on=pose.distance>=c.entry-1e-5&&pose.distance<c.exit;
        const gap=ahead(plan.course,pose.distance,c.entry)-1;
        if(!on && (gap< -1.00001||gap>Math.max(45,braking+3)))continue;
        const previous=this.passing.get(i)===gate.id;
        const tooClose=gate.stage==='amber'&&d.speed>.05&&gap<braking-.02;
        if(on||previous||tooClose){
          this.passing.set(i,gate.id);busy.add(gate.id);retained=true;
        }
        visits.push({i,d,p,gap,on});
      }
      if(!retained)this.passing.delete(i);
    }
    // Like junction lights, pedestrian phases use the simulation clock.
    // An amber commitment permits a driver to finish clearing the crossing;
    // it does not hold the phase. WALK can coexist with a stranded body,
    // and green with someone finishing a crossing. The mixed traffic solver
    // still enforces pedestrian priority, yielding and actual swept clearance.
    // Occupancy-dependent extensions exist only for older replay revisions.
    for(const g of this.gates){
      const elapsed=tick-g.since;
      let next:Gate['stage']|undefined;
      if(g.stage==='green'&&g.pending&&elapsed>=8*HZ)next='amber';
      else if(g.stage==='amber'&&elapsed>=3*HZ)next='red';
      else if(g.stage==='red'&&elapsed>=2*HZ&&(!this.archivedPedestrianTiming||!busy.has(g.id))){
        next='walk';g.pending=false;this.walks++;
      }else if(g.stage==='walk'&&elapsed>=g.walkTicks)next='clear';
      else if(g.stage==='clear'&&elapsed>=HZ&&(!this.archivedPedestrianTiming||(!occupied?.(g.site)&&!busy.has(g.id))))next='green';
      if(next){g.stage=next;g.since=tick;}
    }
    for(const {i,d,p,gap,on} of visits){
      const g=p.gate;
      if(on||this.passing.get(i)===g.id||g.stage==='green')continue;
      if(g.stage==='amber'&&d.speed>.05&&gap<d.speed**2/(2*d.plan.deceleration)-.02){
        this.passing.set(i,g.id);continue;
      }
      const line=Math.max(0,gap);
      if(line>=(this.holds.get(i)?.gap??Infinity))continue;
      this.holds.set(i,{gap:line,status:{id:g.id,kind:'pedestrian',reason:g.stage==='amber'?'amber light':'pedestrian red light'}});
    }
  }

  // A sim approaching an authored crossing presses the button, waits at
  // the kerb and may enter during WALK. Someone already on the roadway
  // can always finish or retreat. Other sidewalks and jaywalking remain
  // physically open, with the ordinary vehicle collision solver.
  waitForWalk(i:number,point:Point,ux:number,uz:number,radius:number,routeX=ux,routeZ=uz){
    for(const g of this.gates){
      const dx=point.x-g.site.centre.x,dz=point.z-g.site.centre.z;
      const across=dx*g.nx+dz*g.nz,along=dx*g.nz-dz*g.nx;
      if(Math.abs(along)>crossingWidth/2+radius ||
        Math.abs(across)<g.width || Math.abs(across)>g.width+radius+.65 ||
        Math.min(Math.sign(across)*(ux*g.nx+uz*g.nz),Math.sign(across)*(routeX*g.nx+routeZ*g.nz))>-.25 || g.stage==='walk')continue;
      if(!g.pending&&g.stage!=='amber'&&g.stage!=='red'){
        g.pending=true;this.requests++;
      }
      this.waiters.add(i);return true;
    }
    return false;
  }

  stats():ControlStats {
    return {stops:this.stopCount,requests:this.requests,walkPhases:this.walks,signalPhases:this.switches,
      waitingDrivers:this.holds.size+this.junctionWaiters.size,waitingWalkers:this.waiters.size,
      heads:[...this.lights.flatMap(l=>l.groups.flatMap((arms,group)=>arms.map(a=>({
        key:a.key,color:(group===l.group?l.stage:'red') as SignalColor,
      })))),...this.gates.map(g=>({key:'ped:'+g.id,color:(g.stage==='walk'?'walk':'wait') as SignalColor,
        vehicleColor:(g.stage==='green'?'green':g.stage==='amber'?'amber':'red') as SignalColor}))]};
  }
  decisions(){
    return [this.lights.map(l=>[l.id,l.group,l.stage,l.since]),
      this.gates.map(g=>[g.id,g.stage,g.since,g.pending]),[...this.passing],this.stats()];
  }
}
