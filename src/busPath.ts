import { pack, sampleCourse, type DriveCourse, type DriveSample } from './driveCourse.js';
import type { BusLayout } from './busLayout.js';
import { corners, overlaps, polygon } from './geometry.js';
import { footprint } from './roadSpace.js';
import { vehicles } from './turns.js';
import { indexSurface, inside } from './walkSurface.js';

export const busModel = 3;
export interface BusPath {
  site: Pick<BusLayout,"stop"|"origin"|"heading">;
  entry: DriveCourse;
  exit: DriveCourse;
  station: number;
  departure: number;
}
function atX(site: BusLayout, lane: DriveCourse, x: number) {
  const s=lane.samples;
  for(let i=1;i<s.length;i++) {
    const a=site.local({x:s.x[i-1],z:s.z[i-1]}), b=site.local({x:s.x[i],z:s.z[i]});
    if(a.x<=x && b.x>=x && b.x>a.x) return s.distance[i-1]+(s.distance[i]-s.distance[i-1])*(x-a.x)/(b.x-a.x);
  }
}
function angle(a:number){return Math.atan2(Math.sin(a),Math.cos(a));}
export function busPath(site: BusLayout, lane: DriveCourse): BusPath | undefined {
  const station=atX(site,lane,-24), departure=atX(site,lane,24);
  if(station===undefined || departure===undefined || station<3 || departure+6>lane.length) return;
  const entryPose=sampleCourse(lane,station), exitPose=sampleCourse(lane,departure);
  const stop={x:-1.4,z:5.75,h:0};
  const a={...site.local(entryPose),h:angle(entryPose.heading-site.heading)}, b={...site.local(exitPose),h:angle(exitPose.heading-site.heading)};
  if(Math.abs(a.h)>.3 || Math.abs(b.h)>.3) return;
  const id='bus/'+site.stop.id;
  const v=vehicles[busModel];
  function course(segments: {x:number;z:number;h:number}[], exactStart?:DriveSample, exactEnd?:DriveSample) {
    const points:DriveSample[]=[];
    let length=0;
    for(let k=1;k<segments.length;k++){
      const p=segments[k-1], q=segments[k], span=q.x-p.x;
      const m=Math.tan(p.h), n=Math.tan(q.h);
      const steps=Math.ceil(span/.1);
      for(let j=k===1?0:1;j<=steps;j++){
        const t=j/steps, z=(2*t**3-3*t*t+1)*p.z+(t**3-2*t*t+t)*span*m+(-2*t**3+3*t*t)*q.z+(t**3-t*t)*span*n;
        const dz=((6*t*t-6*t)*p.z+(3*t*t-4*t+1)*span*m+(-6*t*t+6*t)*q.z+(3*t*t-2*t)*span*n)/span;
        const pose={...site.world(p.x+span*t,z),heading:site.heading+Math.atan(dz),distance:0,curvature:0,offset:0,clearance:0};
        if(k===1 && !j && exactStart) Object.assign(pose,exactStart,{distance:0,curvature:0});
        if(k===segments.length-1 && j===steps && exactEnd) Object.assign(pose,exactEnd,{distance:0,curvature:0});
        const last=points.at(-1);
        if(last){const d=Math.hypot(pose.x-last.x,pose.z-last.z);last.curvature=angle(pose.heading-last.heading)/d;length+=d;}
        pose.distance=length; points.push(pose);
      }
    }
    return {open:true,samples:pack(points),length,links:[{id,start:0,end:length}],junctions:[],turns:[],stops:[length]} satisfies DriveCourse;
  }
  const entry=course([a,{x:-7,z:stop.z,h:0},stop],entryPose), exit=course([stop,{x:2,z:stop.z,h:0},b],undefined,exitPose);
  const pad = indexSurface([...site.asphalt, polygon([
    site.world(-32,-4),site.world(32,-4),site.world(32,4),site.world(-32,4),
  ])]);
  const kerb = [{x:-32,z:4},{x:-22,z:4},{x:-10,z:7.5},{x:10,z:7.5},{x:22,z:4},{x:32,z:4}];
  function gap(p:{x:number;z:number},a:{x:number;z:number},b:{x:number;z:number}) {
    const dx=b.x-a.x,dz=b.z-a.z;
    const t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.z-a.z)*dz)/(dx*dx+dz*dz)));
    return Math.hypot(p.x-a.x-t*dx,p.z-a.z-t*dz);
  }
  for(const c of [entry,exit]) for(let i=0;i<c.samples.length;i++){
    const s=c.samples, p={x:s.x[i],z:s.z[i],heading:s.heading[i]};
    const body=footprint(p,busModel), ring=corners(body), local=ring.map(site.local);
    if(Math.abs(s.curvature[i])>Math.tan(v.lock*Math.PI/180)/v.wheelbase ||
      ring.some(q=>!inside(pad,q.x,q.z)) || site.sidewalk.some(t=>overlaps(body,t))) return;
    // The actual moving body must clear both the centreline and the
    // displaced kerb. Record a measured value, not a synthetic allowance.
    let clearance=Math.min(...local.map(q=>q.z));
    for(let j=1;j<kerb.length;j++) for(let k=0;k<local.length;k++){
      clearance=Math.min(clearance,gap(local[k],kerb[j-1],kerb[j]),gap(kerb[j],local[k],local[(k+1)%local.length]));
    }
    if(clearance<.06)return;
    s.clearance[i]=clearance;
  }
  return {site:{stop:site.stop,origin:site.origin,heading:site.heading},entry,exit,station,departure};
}
