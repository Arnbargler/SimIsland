import type { Hash } from 'node:crypto';
import { busCapacity, busLayouts, type BusLayout, type BusRoute } from './busLayout.js';
import { Crowd } from './crowd.js';
import { Fleet } from './fleet.js';
import { footprint } from './drive.js';
import { clearSegment, clearTiles } from './navigation.js';
import { chooseVisit, walkRoute } from './walking.js';
import { HZ, type TransitStats, type TransitRider, type TransitVehicle } from './protocol.js';
import { vehicles } from './turns.js';
import { vehicleGap } from './vehicleObstacles.js';
import type { Point } from './world.js';

interface Leg { route:number; from:number; to:number }
type Phase = TransitRider['phase'];
interface Rider { person:number; legs:Leg[]; leg:number; phase:Phase; goal:Point; slot?:number; stage?:number; bus?:number; seat?:number; since:number; lot?:number }
interface Service { car:number; route:BusRoute; passengers:Rider[]; gathering:Rider[]; nextDoor:number; stop?:number; boarding?:Rider }
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.z-b.z);
const seats=24;
const doorInterval=HZ/2;

// Route-to-route graph. A ride can reach any other stop on the same cyclic
// service. Only the actual shared stop permits a transfer.
export function itinerary(routes: BusRoute[], origin:number,destination:number):Leg[]|undefined {
  const todo=[origin], paths=new Map<number,Leg[]>([[origin,[]]]);
  for(let k=0;k<todo.length;k++){
    const from=todo[k];
    if(from===destination)return paths.get(from);
    for(const route of routes) if(route.stops.includes(from)) for(const to of route.stops){
      if(paths.has(to))continue;
      paths.set(to,[...paths.get(from)!,{route:route.id,from,to}]);todo.push(to);
    }
  }
}

export class Transit {
  private sites:Map<number,BusLayout>;
  private services:Service[];
  private riders=new Map<number,Rider>();
  private slots=new Map<number,Map<number,number>>();
  readonly riding:Uint8Array;
  private boardings=0;
  private alightings=0;
  private transfers=0;
  private completed=0;
  private fullDepartures=0;
  private blockedDoors=0;
  private readonly routes:BusRoute[];
  constructor(private crowd:Crowd,private fleet:Fleet) {
    const map=crowd.arena.scenario.map!;
    this.sites=new Map(busLayouts(map).map(s=>[s.stop.id,s]));
    this.routes=map.busRoutes!;
    this.riding=new Uint8Array(crowd.x.length+fleet.x.length);
    this.services=fleet.drivers.flatMap((d,car)=>d.plan.journey?.service ? [{car,route:d.plan.journey.service.route,passengers:[],gathering:[],nextDoor:0}] : []);
    // The first resident associated with each public vehicle is its driver.
    // Private ownership already excluded service vehicles from its roster.
    for(const b of this.services){this.crowd.task(b.car,[this.point(b.car,2,-.48)],3);this.riding[this.id(b.car)-1]=1;}
    const active=[...this.sites.values()].filter(s=>this.routes.some(r=>r.stops.includes(s.stop.id)));
    const walks=crowd.arena.walks!;
    for(let i=0;i<crowd.x.length;i++){
      if(crowd.activity![i])continue;
      const origin=walks.origins[i];
      const ranked=active.filter(s=>walks.stops!.find(e=>e.id===-s.stop.id)!.next[origin.node]>=0)
        .sort((a,b)=>distance(a.anchor,this.pos(i))-distance(b.anchor,this.pos(i)));
      for(const start of ranked.slice(0,1)){
        const choices=ranked.filter(s=>s!==start && itinerary(this.routes,start.stop.id,s.stop.id)?.length);
        if(!choices.length || (this.slots.get(start.stop.id)?.size??0)>=Math.min(seats,Math.max(4,Math.floor(crowd.x.length/active.length/3))))continue;
        const end=choices[(i+crowd.arena.scenario.seed)%choices.length];
        const legs=itinerary(this.routes,start.stop.id,end.stop.id)!;
        const r:Rider={person:i,legs,leg:0,phase:'walking to stop',goal:start.anchor,since:0};
        if(this.walkToStop(r,origin))this.riders.set(i,r);
      }
    }
    this.sync();
  }
  private id(i:number){return this.fleet.x.length+i+1;}
  private pos(i:number){return {x:this.crowd.x[i],z:this.crowd.z[i]};}
  private point(car:number,along:number,across:number){
    const p=this.fleet.drivers[car].pose,c=Math.cos(p.heading),s=Math.sin(p.heading);
    return {x:p.x+along*c-across*s,z:p.z+along*s+across*c};
  }
  private seat(b:Service,r:Rider){
    const n=r.seat!;
    return this.point(b.car,1.25-Math.floor(n/2)*.57,n%2?.46:-.46);
  }
  private door(b:Service){
    return this.point(b.car,2.45,vehicles[3].width/2+this.crowd.arena.radius+vehicleGap+.18);
  }
  private clearDoor(b:Service,person:number,p:Point){
    const a=this.crowd.arena, r=a.radius+vehicleGap, hull=this.point(b.car,2.45,vehicles[3].width/2);
    if(!clearSegment(a,hull.x,hull.z,p.x,p.z))return false;
    for(const [j,d] of this.fleet.drivers.entries()){
      const box=footprint(d.pose,d.plan.profile);
      if(!clearTiles([box],p.x,p.z,p.x,p.z,r) ||
        (j!==b.car && !clearTiles([box],hull.x,hull.z,p.x,p.z,r)))return false;
    }
    for(let i=0;i<this.crowd.x.length;i++) if(i!==person&&!this.crowd.aboard(i)){
      const q=this.pos(i), dx=p.x-hull.x,dz=p.z-hull.z;
      const t=Math.max(0,Math.min(1,((q.x-hull.x)*dx+(q.z-hull.z)*dz)/(dx*dx+dz*dz)));
      // Use the same actual body diameter as the pedestrian sweep.
      // Extra clearance here can mutually lock someone beside the door
      // and the rider who would free the space by entering the bus.
      if(distance(q,{x:hull.x+dx*t,z:hull.z+dz*t})<2*a.radius)return false;
    }
    return true;
  }
  private walkToStop(r:Rider,origin:{node:number;lot?:number}){
    const id=r.legs[r.leg].from,site=this.sites.get(id)!,walks=this.crowd.arena.walks!;
    const target=walks.stops!.find(e=>e.id===-id)!;
    if(target.next[origin.node]<0)return false;
    const slots=this.slots.get(id)??new Map<number,number>();
    this.slots.set(id,slots);
    let slot=0;while(slots.has(slot))slot++;
    if(slot>=seats)return false;
    slots.set(slot,r.person);r.slot=slot;
    // Six marked bench places followed by standing places in the shelter,
    // never in the continuous 3 m through sidewalk.
    const x=slot<6?(slot<3?-5.1:2.1)+(slot%3)*1.5:-6+((slot-6)%9)*1.5;
    const z=slot<6?14.6:11.3+Math.floor((slot-6)/9)*1.55;
    r.goal=site.world(x,z);r.phase='walking to stop';
    const aisleX=x+.75, aisle=site.world(aisleX,9.1), turn=site.world(aisleX,z);
    const path=walkRoute(walks,this.pos(r.person),origin,-id,aisle,this.crowd.arena.scenario.seed,r.person+1);
    this.crowd.task(r.person,[...path,{...turn,passRadius:.15},r.goal],1);
    return true;
  }
  private release(r:Rider){if(r.slot!==undefined)this.slots.get(r.legs[r.leg].from)?.delete(r.slot);r.slot=undefined;}
  private onward(r:Rider,stop:number){
    const walks=this.crowd.arena.walks!, anchor=walks.stops!.find(e=>e.id===-stop)!;
    const origin={node:anchor.node,lot:-stop};
    if(r.leg+1<r.legs.length){
      r.leg++;
      if(this.walkToStop(r,origin)){this.transfers++;return;}
      // Wait off the door for shelter space rather than strand or teleport.
      r.phase='transfer';r.goal=this.sites.get(stop)!.world(8,9);this.crowd.task(r.person,[r.goal],1);return;
    }
    const trip=chooseVisit(walks,origin,this.crowd.arena.scenario.seed,r.person+1,this.crowd.trips[r.person]+1);
    r.phase='walking onward';r.goal=trip.goal;r.lot=trip.destination;
    this.crowd.task(r.person,walkRoute(walks,this.pos(r.person),origin,trip.destination,trip.goal,this.crowd.arena.scenario.seed,r.person+1),1);
  }
  update(){
    const tick=this.fleet.tick;
    for(const r of this.riders.values()){
      if(r.phase==='walking to stop'&&distance(this.pos(r.person),r.goal)<1e-7){
        r.phase='waiting';r.since=tick;this.crowd.task(r.person,[r.goal],2);
      }
      if(r.phase==='approaching bus'&&distance(this.pos(r.person),r.goal)<1e-7){
        r.phase='queued at door';this.crowd.task(r.person,[r.goal],2);
      }
      if(r.phase==='transfer'&&distance(this.pos(r.person),r.goal)<1e-7){
        const stop=r.legs[r.leg].from,anchor=this.crowd.arena.walks!.stops!.find(e=>e.id===-stop)!;
        if(this.walkToStop(r,{node:anchor.node,lot:-stop}))this.transfers++;
      }
      if(r.phase==='walking onward'&&distance(this.pos(r.person),r.goal)<1e-7){
        this.completed++;this.crowd.trips[r.person]++;this.crowd.completed++;this.crowd.visits!.destination[r.person]=r.lot!;
        r.phase='visiting lot';r.since=tick;this.crowd.task(r.person,[r.goal],2);
      }
      if(r.phase==='visiting lot'&&tick-r.since>=8*HZ){
        const walks=this.crowd.arena.walks!, origin={node:walks.entrances.find(e=>e.id===r.lot)!.node,lot:r.lot};
        const active=[...this.sites.values()].filter(s=>this.routes.some(line=>line.stops.includes(s.stop.id))&&walks.stops!.find(e=>e.id===-s.stop.id)!.next[origin.node]>=0)
          .sort((a,b)=>distance(a.anchor,this.pos(r.person))-distance(b.anchor,this.pos(r.person)));
        const start=active[0], choices=active.filter(s=>s!==start&&itinerary(this.routes,start.stop.id,s.stop.id)?.length);
        if(!choices.length || (this.slots.get(start.stop.id)?.size??0)>=seats)continue;
        const end=choices[(r.person+this.crowd.trips[r.person]+this.crowd.arena.scenario.seed)%choices.length];
        r.legs=itinerary(this.routes,start.stop.id,end.stop.id)!;r.leg=0;r.lot=undefined;
        this.walkToStop(r,origin);
      }
    }
    for(const b of this.services){
      const d=this.fleet.drivers[b.car];
      if(d.plan.manoeuvre!=='parked'){b.stop=undefined;continue;}
      const stop=d.plan.journey!.target.stop!;
      if(b.stop!==stop){
        b.stop=stop;b.nextDoor=tick+HZ;
        // People see the arriving service and leave their shelter positions
        // together. They can walk to the curb even while others alight.
        this.gather(b);
      }
      if(tick<b.nextDoor)continue;
      b.nextDoor=tick+doorInterval;
      this.gather(b);
      const door=this.door(b);
      const exiting=b.passengers.find(r=>r.legs[r.leg].to===stop);
      if(exiting){
        if(!this.clearDoor(b,exiting.person,door)){this.blockedDoors++;continue;}
        b.passengers.splice(b.passengers.indexOf(exiting),1);this.riding[this.id(exiting.person)-1]=0;
        this.crowd.x[exiting.person]=door.x;this.crowd.z[exiting.person]=door.z;
        exiting.bus=exiting.seat=undefined;this.alightings++;this.onward(exiting,stop);continue;
      }
      if(b.boarding){
        const r=b.boarding;
        if(distance(this.pos(r.person),door)>1e-7)continue;
        if(!this.clearDoor(b,r.person,door)){this.blockedDoors++;continue;}
        let seat=0;while(b.passengers.some(p=>p.seat===seat))seat++;
        r.seat=seat;r.bus=b.car;r.phase='riding';r.stage=undefined;this.release(r);
        b.passengers.push(r);this.crowd.task(r.person,[this.seat(b,r)],3);this.riding[this.id(r.person)-1]=1;
        this.boardings++;b.boarding=undefined;continue;
      }
      if(b.passengers.length>=busCapacity)continue;
      // The first available rider at the curb gets the single door.
      // Door order follows actual arrival instead of holding everyone
      // at the bench until the previously selected person has boarded.
      const next=b.gathering.filter(r=>r.phase==='queued at door')
        .sort((a,c)=>distance(this.pos(a.person),door)-distance(this.pos(c.person),door)||a.since-c.since||a.person-c.person)[0];
      if(next){
        b.gathering.splice(b.gathering.indexOf(next),1);
        next.phase='boarding';next.goal=door;b.boarding=next;
        const site=this.sites.get(stop)!;
        const pos=site.local(this.pos(next.person)), curb=site.local(door);
        // Pass the waiting line on its sidewalk side. Leave the path
        // immediately beside the door clear for exiting passengers.
        const approach=site.world(curb.x,8.9);
        this.crowd.task(next.person,[{...site.world(pos.x,8.9),passRadius:.15},{...approach,passRadius:.15},door],1);
      }
    }
  }

  private gather(b:Service){
    // Count seats released by passengers alighting here even before they
    // reach the door. Only the group that can fit on this bus approaches;
    // the overflow stays at the shelter for the next service. No seat is
    // assigned until a passenger physically enters through the door.
    const staying=b.passengers.filter(r=>r.legs[r.leg].to!==b.stop).length;
    const available=busCapacity-staying-b.gathering.length-Number(!!b.boarding);
    if(available<=0)return;
    const site=this.sites.get(b.stop!)!,curb=site.local(this.door(b));
    const used=new Set(b.gathering.map(r=>r.stage));
    if(b.boarding)used.add(b.boarding.stage);
    // Independent waiting points along the curb, downstream of the door.
    // The continuous sidewalk and alighting corridor are still traversable
    // by the ordinary collision solver; these aren't barriers.
    const group=this.queue(b).slice(0,available);
    for(const r of group){
      let stage=0;while(used.has(stage))stage++;used.add(stage);
      r.stage=stage;r.bus=b.car;r.phase='approaching bus';b.gathering.push(r);
      const pos=site.local(this.pos(r.person)),aisleX=pos.x+.75;
      const x=curb.x+1.35+stage*.85;
      r.goal=site.world(x,8.1);
      this.crowd.task(r.person,[
        {...site.world(aisleX,pos.z),passRadius:.1},
        {...site.world(aisleX,9.2),passRadius:.15},
        {...site.world(x,9.2),passRadius:.15},
        r.goal
      ],1);
    }
  }
  private queue(b:Service){return [...this.riders.values()].filter(r=>r.phase==='waiting'&&r.legs[r.leg].from===b.stop&&r.legs[r.leg].route===b.route.id).sort((a,c)=>a.since-c.since||a.person-c.person);}
  ready(i:number){
    const b=this.services.find(s=>s.car===i)!;
    return b.stop!==undefined && this.fleet.tick>=b.nextDoor-doorInterval &&
      !b.boarding && !b.gathering.length && !b.passengers.some(r=>r.legs[r.leg].to===b.stop) &&
      (b.passengers.length===busCapacity||!this.queue(b).length);
  }
  sync(){
    for(const b of this.services){
      let p=this.point(b.car,2,-.48);this.crowd.x[b.car]=p.x;this.crowd.z[b.car]=p.z;
      for(const r of b.passengers){p=this.seat(b,r);this.crowd.x[r.person]=p.x;this.crowd.z[r.person]=p.z;}
      if(b.stop!==undefined && this.fleet.drivers[b.car].plan.manoeuvre==='leaving'){
        if(b.passengers.length===busCapacity&&this.queue(b).length)this.fullDepartures++;
        b.stop=undefined;
      }
    }
  }
  person(id:number):TransitRider|undefined{
    const person=id-this.fleet.x.length-1;
    const r=this.riders.get(person),driver=this.services.find(b=>b.car===person);
    if(driver)return {phase:'driving',route:driver.route.id,vehicle:driver.car+1};
    if(!r)return;
    const leg=r.legs[r.leg];
    return {phase:r.phase,route:leg.route,from:leg.from,to:leg.to,...(r.bus!==undefined&&{vehicle:r.bus+1}),...(r.seat!==undefined&&{seat:r.seat+1}),...(r.lot&&{lot:r.lot})};
  }
  vehicle(id:number):TransitVehicle|undefined{
    const b=this.services.find(b=>b.car===id-1);
    if(!b)return;
    const p=this.fleet.drivers[b.car].plan;
    return {route:b.route.id,stop:p.journey!.target.stop!,phase:p.manoeuvre??'approach',capacity:busCapacity,driver:this.id(b.car),passengers:b.passengers.map(r=>this.id(r.person)),waiting:this.queue(b).length+b.gathering.length+Number(!!b.boarding)};
  }
  stats():TransitStats{
    const r=[...this.riders.values()];
    return {buses:this.services.length,waiting:r.filter(r=>r.phase==='waiting'||r.phase==='queued at door').length,
      walking:r.filter(r=>r.phase==='walking to stop'||r.phase==='walking onward'||r.phase==='transfer'||r.phase==='approaching bus'||r.phase==='boarding').length,
      aboard:this.services.reduce((n,b)=>n+b.passengers.length,0),boardings:this.boardings,alightings:this.alightings,transfers:this.transfers,completed:this.completed,
      fullDepartures:this.fullDepartures,blockedDoors:this.blockedDoors,arrivals:this.fleet.busBays!.arrivals,departures:this.fleet.busBays!.departures};
  }
  capture(){return {stats:this.stats(),vehicles:this.services.map(b=>this.vehicle(b.car+1)!),residents:[...this.riders.keys(),...this.services.map(b=>b.car)].map(i=>({id:this.id(i),state:this.person(this.id(i))!}))};}
  hashInto(hash:Hash){hash.update(JSON.stringify([this.capture(),[...this.riders],this.services.map(b=>[b.car,b.stop,b.nextDoor,b.gathering.map(r=>r.person),b.boarding?.person]),[...this.slots].map(([id,s])=>[id,[...s]])]));}
}
