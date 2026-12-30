import { controlLabMap } from '../src/controls.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateArena, type Scenario } from '../src/arena.js';
import { avenueLabMap, busLayouts } from '../src/busLayout.js';
import { lanePiece, roadGraph, sampleCourse, turnPiece } from '../src/driveCourse.js';
import { lotGeometry, validateMap } from '../src/map.js';
import { compileNetwork, roadGeometry, roadHalf } from '../src/network.js';
import { roadProposal } from '../src/roadTools.js';
import { parkingLayouts } from '../src/parkingLayout.js';
import { Fleet } from '../src/fleet.js';
import { redirectJourney } from '../src/destinations.js';
import type { TripPlan } from '../src/drive.js';
import { Session, verifyIncident } from '../src/session.js';
import { Traffic } from '../src/traffic.js';
import { addTurnarounds } from '../src/turnaround.js';
import { vehicles } from '../src/turns.js';

test('four-lane editor preserves profile, physical widths, lot setback, crossings and mixed-width connections',()=>{
  const map=validateMap(avenueLabMap()),road=map.roads[0];
  assert.equal(roadHalf(road),11);
  const g=roadGeometry(road);
  assert.equal(g.surface.maxZ-g.surface.minZ,16);
  assert.equal(g.footprint.maxZ-g.footprint.minZ,22);
  const net=compileNetwork(map.roads);
  assert.equal(map.roads.length,7);
  assert.equal(net.nodes.filter(n=>n.arms>=3).length,9);
  assert.equal(map.lots.length,50);
  assert.equal(net.crossings.length,18);
  assert.equal(map.busStops!.length,14);
  assert.equal(map.busRoutes!.length,2);
  assert.equal(map.busRoutes!.reduce((n,r)=>n+r.buses,0),5);
  assert.equal(new Set(map.busRoutes!.flatMap(r=>r.stops)).size,map.busStops!.length);
  assert.equal(parkingLayouts(map).size,map.lots.length);
  assert.deepEqual(validateMap(JSON.parse(JSON.stringify(map))),map);
  assert.ok(net.laneDashes.length>0);
  assert.equal(net.crossings[0].stripes.length,8);
  assert.equal(net.crossings[0].area.maxZ-net.crossings[0].area.minZ,16);
  assert.equal(lotGeometry(road,map.lots[0]).footprint.minZ,11);
  assert.equal(busLayouts(map)[0].world(0,4).z,8);
  assert.equal(parkingLayouts(map).get(map.lots[0].id)!.origin.z,4);
  assert.equal(net.pathJoins.find(j=>j.kind==='continuation')!.reach,28);
  const empty={version:1 as const,roads:[],lots:[]};
  for(const piece of ['straight','angled','diagonal','curve','left','right'] as const){
    const proposal=roadProposal(empty,compileNetwork([]),piece,{point:{x:-200,z:-200}}, {x:0,z:0},0,{x:-40,z:-160},4);
    assert.equal(validateMap(proposal.map).roads[0].lanes,4);
  }
  const narrow=validateMap({version:1,lots:[],roads:[{id:1,x:0,z:0,axis:'x',length:200,crossing:0,crossings:[]}]});
  const seam=roadProposal(narrow,compileNetwork(narrow.roads),'straight',{point:{x:100,z:0},road:narrow.roads[0],end:true},{x:300,z:0},0,undefined,4);
  assert.equal(validateMap(seam.map).roads.length,2);
  assert.equal(validateMap(seam.map).roads[1].lanes,4);
});

for(const [name,preset] of [['avenue',avenueLabMap],['controls',controlLabMap]] as const) test('all five vehicle models sweep legal '+name+' lane changes, right and left turns, width transitions and turnarounds',()=>{
  const map=validateMap(preset()),net=compileNetwork(map.roads),ends=addTurnarounds(map,net);
  const {reverse,exits}=roadGraph(net,map);
  for(const profile of vehicles.keys()){
    const kinds=new Set<string>();
    for(const leg of reverse.keys()){
      const lane=lanePiece(net,leg,profile,42,1);
      assert.ok(lane.length>0);
      for(const next of exits.get(leg.lane.to)!){
        const back=reverse.get(leg)===next;
        if(leg.road===next.road&&leg.sign!==next.sign&&(!back||!ends.has(leg.lane.to)||leg.lane.index))continue;
        if(leg.lane.to.startsWith('weave-')&&leg.sign!==next.sign)continue;
        const a=leg.lane.endHeading,b=next.lane.heading;
        const angle=Math.atan2(a.x*b.z-a.z*b.x,a.x*b.x+a.z*b.z);
        if(!back&&!leg.lane.to.startsWith('weave-')){
          if(Math.abs(angle)>.20 && (leg.road.lanes===4 && leg.lane.index!==Number(angle<0) || next.road.lanes===4&&next.lane.index!==Number(angle<0)))continue;
          if(Math.abs(angle)<=.20&&leg.road.lanes===4&&next.road.lanes===4&&leg.lane.index!==next.lane.index)continue;
        }
        const {course,movement}=turnPiece(net,leg,next,profile,back);
        if(movement.weave){
          const start=sampleCourse(course,0),end=sampleCourse(course,course.length);
          assert.ok(Math.abs(Math.abs(start.z-end.z)-4)<1e-6 || Math.abs(Math.abs(start.x-end.x)-4)<1e-6);
          assert.ok(course.length>36);
          assert.ok(Math.cos(start.heading-end.heading)>.99999);
          kinds.add('weave');
        }
        if(!movement.id.startsWith('weave-'))kinds.add(movement.turn);
        if(leg.road.lanes!==next.road.lanes)kinds.add('taper');
      }
    }
    for(const key of ['weave','left','right','taper','turnaround'])assert.ok(kinds.has(key),key);
  }
});

test('avenue mixed run: lane changes, rerouting, crossings, bus boarding and replay',()=>{
  const s:Scenario={version:2,layout:'island',seed:42,count:100,travel:'mixed',vehicleCount:35,map:avenueLabMap(),
    drive:{profile:-1,speed:45,direction:0,destinations:true,transit:true}};
  const run=new Session(generateArena(s)),t=run.actors as Traffic;
  for(let i=0;i<18000;i++)run.step();
  const stats=t.fleet.stats(),traffic=t.stats();
  assert.ok(stats.junctions!.laneChanges!>25);
  assert.ok(stats.laneReplans!>0);
  assert.ok(stats.destinations!.arrivals>20);
  assert.ok(traffic.transit!.boardings>0&&traffic.transit!.alightings>0);
  assert.equal(traffic.impacts,0);
  assert.equal(traffic.overlaps,0);
  assert.equal(stats.safetyStops,0);
  assert.ok(stats.minClearance>0);
  // Replay verification uses the same graph choices and gap checks.
  const replay=run.capture();
  assert.equal(verifyIncident(replay).tick,18000);
});


test('a faster car passes a slow car, changes back to the curb lane and keeps its original destination',()=>{
  const map={version:1 as const,roads:[{id:1,x:0,z:0,axis:'x' as const,length:740,lanes:4 as const,crossing:0,crossings:[]}],lots:[]};
  const plans=generateArena({version:2,layout:'island',seed:42,count:30,travel:'vehicles',map,
    drive:{profile:0,speed:60,direction:0,destinations:true}}).fleet!;
  let selected:TripPlan|undefined;
  for(const plan of plans){
    const link=plan.course.links![0],j=plan.course.junctions![0];
    if(!j?.id.startsWith('weave-')||link.id.endsWith('/inner')||link.end<30)continue;
    const p=sampleCourse(plan.course,10),target={x:p.z>0?320:-320,z:p.z};
    if(Math.abs(target.x-p.x)<180||Math.sign(target.x-p.x)!==Math.sign(p.z))continue;
    const route=redirectJourney(plan,3,0,target,new Map());
    if(route.course.junctions![0]?.weave!==false)continue;
    selected={...plan,...route,start:3};break;
  }
  assert.ok(selected);
  const f=new Fleet([{...selected,cruise:16.6},{...selected,start:20,cruise:4}]);
  const goal=f.goal(1);
  let passed=false;
  for(let i=0;i<3000;i++){
    const before={x:f.x[0],z:f.z[0]};
    f.step();
    assert.ok(Math.hypot(f.x[0]-before.x,f.z[0]-before.z)<=16.6/60+1e-6);
    if((f.x[0]-f.x[1])*Math.sign(f.z[0])>12&&Math.abs(f.z[0]-f.z[1])>3)passed=true;
  }
  assert.ok(passed);
  assert.equal(f.stats().junctions!.laneChanges,2);
  assert.equal(f.stats().laneReplans,2);
  assert.ok(Math.abs(f.z[0])>5);
  assert.deepEqual(f.goal(1),goal);
  assert.equal(f.stats().safetyStops,0);
});
