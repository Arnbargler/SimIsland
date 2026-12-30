import { busNext } from './destinations.js';
import type { TripPlan } from './drive.js';
import type { DriveSample } from './driveCourse.js';
import type { BusPath } from './busPath.js';
import { vehicles } from './turns.js';
interface Driver { plan:TripPlan; pose:DriveSample; speed:number }
interface Visit { road:TripPlan; path:BusPath }
function local(path:BusPath,p:{x:number;z:number}){
  const {origin,heading}=path.site,c=Math.cos(heading),s=Math.sin(heading);
  return {x:(p.x-origin.x)*c+(p.z-origin.z)*s,z:-(p.x-origin.x)*s+(p.z-origin.z)*c};
}
export class BusBays {
  private visits=new Map<number,Visit>();
  arrivals=0;
  departures=0;
  constructor(private drivers:Driver[]){}
  enter(i:number):TripPlan|number {
    const road=this.drivers[i].plan, {graph,variant,target}=road.journey!;
    const path=graph.busPaths![variant].get(target.stop!)!;
    for(const [j,v] of this.visits) if(v.path.site.stop.id===target.stop) return j+1;
    this.visits.set(i,{road,path});
    const link=road.course.links!.at(-1)!;
    return {...road,course:path.entry,start:0,crossings:[],cruise:2.5,manoeuvre:'entering',
      merge:{link,fraction:path.station/(link.end-link.start),holding:true}};
  }
  parked(i:number) {
    const d=this.drivers[i];
    d.plan.manoeuvre='parked';d.plan.merge!.holding=false;this.arrivals++;
  }
  exit(i:number):TripPlan|number {
    const {road,path}=this.visits.get(i)!;
    const link=road.course.links!.at(-1)!, fraction=(path.station+(path.departure-path.station)*(22.6/48))/(link.end-link.start);
    // Yield to all bodies approaching the downstream mouth under service braking.
    for(let j=0;j<this.drivers.length;j++){
      if(j===i)continue;
      const d=this.drivers[j], v=vehicles[d.plan.profile];
      const p=local(path,d.pose);
      const delta=p.x;
      if(p.z < -0.5 || p.z>4.3 || Math.cos(d.pose.heading-path.site.heading)<.8) continue;
      if(delta < 30+v.rear && delta > -8-v.wheelbase-v.front-d.speed*d.speed/(2*d.plan.deceleration)) return j+1;
    }
    return {...road,course:path.exit,start:0,crossings:[],cruise:2.5,manoeuvre:'leaving',merge:{link,fraction,holding:true}};
  }
  leave(i:number,queues:Map<string,number>) {
    const {road}=this.visits.get(i)!;this.visits.delete(i);this.departures++;
    return {...road,...busNext(road,queues)};
  }
  prepare(){
    for(const [i,{path}] of this.visits){
      const d=this.drivers[i], merge=d.plan.merge!;
      if(!merge.holding)continue;
      const x=local(path,d.pose).x;
      merge.fraction=(path.station+(path.departure-path.station)*Math.max(0,Math.min(1,(x+24)/48)))/(merge.link.end-merge.link.start);
    }
  }
  decisions(){return [...this.visits].map(([i,v])=>[i,v.path.site.stop.id,this.drivers[i].plan.manoeuvre]);}
}
