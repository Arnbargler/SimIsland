import { parkingLayouts } from '../src/parkingLayout.js';
import { originalControlLabMap } from './controlFixture.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateArena, type Scenario } from '../src/arena.js';
import { lanePiece, roadGraph, sampleCourse, turnPiece } from '../src/driveCourse.js';
import { validateMap } from '../src/map.js';
import { compileNetwork } from '../src/network.js';
import { Session, verifyIncident } from '../src/session.js';
import { Traffic } from '../src/traffic.js';
import { addTurnarounds } from '../src/turnaround.js';
import { vehicleBody, vehicles } from '../src/turns.js';

import { controlLabMap, controlProposal, resolveControls, pruneControls } from '../src/controls.js';
import { TrafficControls } from '../src/signals.js';
import { HZ } from '../src/protocol.js';
import { Fleet } from '../src/fleet.js';
import type { TripPlan } from '../src/drive.js';
import type { DriveCourse } from '../src/driveCourse.js';
import { footprint } from '../src/drive.js';
import { overlaps } from '../src/geometry.js';
test('all five vehicle models sweep legal mixed-width junctions, right and left turns, width transitions and turnarounds',()=>{
  const map=validateMap(originalControlLabMap()),net=compileNetwork(map.roads),ends=addTurnarounds(map,net);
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
        if((leg.road.lanes??2)!==(next.road.lanes??2))kinds.add('mixed-'+movement.turn);
      }
    }
    for(const key of ['weave','left','right','mixed-straight','mixed-left','mixed-right','turnaround'])assert.ok(kinds.has(key),key);
  }
});


test('controls attach to real approaches and crossings; edits, save/load, replacement and deletion preserve correct anchors',()=>{
  const map=validateMap(originalControlLabMap()), net=compileNetwork(map.roads);
  assert.deepEqual(validateMap(JSON.parse(JSON.stringify(map))),map);
  const resolved=resolveControls(map,net);
  assert.equal(resolved[0].approaches.length,4);
  assert.equal(resolved[1].approaches.length,1);
  assert.equal(resolved[2].approaches.length,1);
  assert.ok(resolved[3].crossing);
  const arm=resolved[1].approaches[0];
  const changed=validateMap(controlProposal(map,net,'yield',arm.position).map);
  assert.equal(changed.controls!.length,4);
  assert.ok(changed.controls!.some(c=>c.kind==='yield'&&c.x===-175));
  const toggled=validateMap(controlProposal(changed,net,'yield',arm.position).map);
  assert.equal(toggled.controls!.length,3);
  const lit=validateMap(controlProposal(map,net,'signal',arm.node).map);
  assert.equal(lit.controls!.filter(c=>c.kind==='signal').length,2);
  assert.throws(()=>controlProposal(lit,net,'stop',arm.position),/Erase/);
  assert.throws(()=>validateMap({...map,controls:[{id:19,kind:'stop',x:400,z:400,road:1,sign:1}]}));
  const roads=map.roads.filter(r=>r.id!==4);
  assert.equal(pruneControls({...map,roads}).controls!.length,3);
});

test('lights pair opposite arms, use fixed phase timing and service pedestrian calls',()=>{
  const map=validateMap(originalControlLabMap()), c=new TrafficControls(map);
  const site=resolveControls(map)[3].crossing!;
  const head=()=>c.stats().heads.find(h=>h.key==='ped:4')!;
  const cars=()=>c.stats().heads.filter(h=>h.key!=='ped:4');
  const run=(t:number,occupied=false)=>c.advance(t*HZ,[],()=>occupied);
  assert.equal(cars().filter(h=>h.color==='green').length,2);
  const green=cars().filter(h=>h.color==='green').map(h=>h.key);
  const point={x:site.centre.x,z:site.centre.z+8.1};
  assert.equal(c.waitForWalk(1,point,0,-1,.35),true);
  assert.equal(c.waitForWalk(2,point,0,-1,.35),true);
  assert.equal(c.stats().requests,1);
  run(8);assert.equal(head().vehicleColor,'amber');
  run(11);assert.equal(head().vehicleColor,'red');
  run(13);assert.equal(head().color,'walk');
  assert.equal(c.waitForWalk(1,point,0,-1,.35),false);
  run(18);assert.equal(cars().filter(h=>h.color==='amber').length,2);
  run(21);assert.ok(cars().every(h=>h.color==='red'));
  run(23-1/HZ);assert.ok(cars().every(h=>h.color==='red'));
  run(23);assert.equal(cars().filter(h=>h.color==='green').length,2);
  assert.ok(cars().filter(h=>h.color==='green').every(h=>!green.includes(h.key)));
  run(30,true);assert.equal(head().color,'wait');
  run(31,true);assert.equal(head().vehicleColor,'green');
  run(32,false);assert.equal(head().vehicleColor,'green');
  assert.equal(c.stats().walkPhases,1);
});

test('mixed-width controls lab: actual stops and signal calls, traffic progress and reproducible replay',()=>{
  const s:Scenario={version:2,layout:'island',seed:42,count:160,travel:'mixed',vehicleCount:45,map:originalControlLabMap(),
    drive:{profile:-1,speed:45,direction:0,destinations:true}};
  const run=new Session(generateArena(s)), t=run.actors as Traffic;
  for(let i=0;i<10800;i++)run.step();
  const stats=t.fleet.stats(),traffic=t.stats();
  assert.ok(stats.controls!.stops>0);
  assert.ok(stats.controls!.signalPhases>2);
  assert.ok(stats.controls!.requests>0&&stats.controls!.walkPhases>0);
  assert.ok(stats.junctions!.passed>75);
  assert.ok(stats.destinations!.arrivals>10);
  assert.equal(stats.safetyStops,0);
  assert.equal(traffic.impacts,0);
  assert.equal(traffic.overlaps,0);
  assert.equal(verifyIncident(run.capture()).tick,10800);
});

// A physical row of vehicles on the same inbound lane. Use actual journey
// connectors, not synthetic paths or forced poses during the simulation.
type ForkRoute={plan:TripPlan; movement:NonNullable<DriveCourse['junctions']>[number]};
function greenFork(lanes:2|4,profile:number){
  const map=originalControlLabMap();
  map.roads[0].lanes=lanes;
  const controls=new TrafficControls(map);
  const routes=generateArena({version:2,layout:'island',seed:42,count:120,travel:'vehicles',map,
    drive:{profile,speed:45,direction:0,destinations:true}}).fleet!;
  const pairs=new Map<string,{straight?:ForkRoute;right?:ForkRoute}>();
  for(const plan of routes)for(const movement of plan.course.junctions!){
    const r=controls.rule(movement);
    if(r?.kind!=='signal'||controls.color(r)!=='green'||!['straight','right'].includes(movement.turn))continue;
    const pair=pairs.get(movement.from)??{};
    pair[movement.turn as 'straight'|'right']={plan,movement};pairs.set(movement.from,pair);
  }
  const pair=[...pairs.values()].find(p=>p.straight&&p.right);
  assert.ok(pair?.straight&&pair.right,'expected through and right connectors on a common green approach');
  return {map,straight:pair.straight,right:pair.right};
}

test('green right turn follows two straight cars before either clears the junction',()=>{
  for(const lanes of [2,4] as const){
    const {map,straight,right}=greenFork(lanes,0);
    const nose=vehicles[0].wheelbase+vehicles[0].front;
    const plans=[straight,straight,right].map(({plan,movement},i)=>({...plan,start:movement.start-nose-i*9}));
    const f=new Fleet(plans,map);
    let early=false,started=false;
    for(let tick=0;tick<900;tick++){
      f.step();
      const turn=f.drivers[2];
      if(turn.speed>.1)started=true;
      if(started&&turn.pose.distance<=right.movement.start)assert.ok(turn.speed>0,'right turn should remain rolling after departure');
      if(turn.pose.distance>right.movement.start && f.stats().junctions!.passed===0)early=true;
      for(let i=0;i<3;i++)for(let j=0;j<i;j++)
        assert.ok(!overlaps(footprint(f.drivers[i].pose,0),footprint(f.drivers[j].pose,0)));
    }
    assert.ok(early,`${lanes} lanes: right turn waited for through cars to clear`);
    assert.equal(f.stats().junctions!.passed,3);
    assert.equal(f.stats().safetyStops,0);
    // Longer bodies and slower acceleration get realistic starting gaps.
    for(const profile of [1,2,3,4]){
      const {map,straight,right}=greenFork(lanes,profile);
      const v=vehicles[profile],nose=v.wheelbase+v.front;
      const fleet=new Fleet([straight,straight,right].map(({plan,movement},i)=>({
        ...plan,start:movement.start-nose-i*(nose+v.rear+5),
      })),map);
      let shared=false;
      for(let tick=0;tick<1080;tick++){
        fleet.step();
        if(fleet.status(3).junction?.state==='committed'&&fleet.stats().junctions!.passed<2)shared=true;
        for(let i=0;i<3;i++)for(let j=0;j<i;j++)
          assert.ok(!overlaps(footprint(fleet.drivers[i].pose,profile),footprint(fleet.drivers[j].pose,profile)));
      }
      assert.ok(shared,`${lanes} lanes: ${v.name} did not share the fork`);
      assert.equal(fleet.stats().junctions!.passed,3);
      assert.equal(fleet.stats().safetyStops,0);
    }
  }
});

test('a right turn still waits for a stopped vehicle in the shared space, then proceeds safely',()=>{
  const {map,straight,right}=greenFork(4,0);
  const nose=vehicles[0].wheelbase+vehicles[0].front;
  const f=new Fleet([{...straight.plan,start:straight.movement.start-nose},
    {...right.plan,start:right.movement.start-nose-9}],map);
  for(let tick=0;tick<100;tick++)f.step();
  // The leader has entered its connector but not cleared the shared fork.
  assert.equal(f.status(1).junction?.state,'committed');
  for(let tick=0;tick<600;tick++)f.step({obstacle:i=>i===0?{gap:0,entity:3}:undefined,sweep:()=>0});
  assert.ok(f.drivers[1].pose.distance<right.movement.start);
  assert.ok(f.drivers[1].speed<.05);
  for(let tick=0;tick<600;tick++)f.step();
  assert.ok(f.drivers[1].pose.distance>right.movement.start);
  assert.equal(f.stats().safetyStops,0);
});

// A real committed vehicle is held inside the connector. Signals must
// advance at their fixed tick boundaries; no driver state is changed.
test('a stalled committed vehicle cannot extend junction all-red',()=>{
  const {map,straight}=greenFork(4,0);
  const v=vehicles[0],nose=v.wheelbase+v.front;
  const f=new Fleet([{...straight.plan,start:straight.movement.start-nose}],map);
  for(let i=0;i<120;i++)f.step();
  assert.equal(f.status(1).junction?.state,'committed');
  assert.ok(f.drivers[0].pose.distance>straight.movement.start);
  const heads=()=>f.controls!.stats().heads.filter(h=>h.key!=='ped:4');
  const initial=heads().filter(h=>h.color==='green').map(h=>h.key);
  const stopped={obstacle:()=>({gap:0,entity:2}),sweep:()=>0};
  const through=(tick:number)=>{while(f.tick<=tick)f.step(stopped);};
  through(18*HZ);assert.equal(heads().filter(h=>h.color==='amber').length,2);
  through(21*HZ);assert.ok(heads().every(h=>h.color==='red'));
  through(23*HZ-1);assert.ok(heads().every(h=>h.color==='red'));
  through(23*HZ);assert.equal(heads().filter(h=>h.color==='green').length,2);
  assert.ok(heads().filter(h=>h.color==='green').every(h=>!initial.includes(h.key)));
  assert.equal(f.status(1).junction?.state,'committed');
  assert.equal(f.drivers[0].speed,0);
  through(46*HZ);assert.deepEqual(heads().filter(h=>h.color==='green').map(h=>h.key),initial);
  assert.equal(f.status(1).junction?.state,'committed');
  assert.equal(f.controls!.stats().signalPhases,2);
});

// The stopped opposing engine from the seed-42 Stage 2.6.2 replay.
// Keep its original front bumper in place while testing the new 9 m
// turning engine. The previous model's full sweep met that bumper.
test('the 9 m fire engine clears the recorded opposing-engine standoff',()=>{
  const engine=vehicles[4];
  assert.ok(Math.abs(engine.wheelbase+engine.front+engine.rear-9)<1e-9);
  assert.equal(engine.front,1.10);
  assert.equal(engine.wheelbase,5.15);
  assert.equal(engine.rear,2.75);
  assert.equal(engine.width,2.50);
  const map=validateMap(originalControlLabMap()),net=compileNetwork(map.roads);
  addTurnarounds(map,net);
  const {reverse,exits}=roadGraph(net,map);
  const leg=[...reverse.keys()].find(l=>l.id==='-1/path-1-2'&&l.lane.to==='path-1-3')!;
  assert.ok(leg);
  const next=exits.get(leg.lane.to)!.find(l=>l.id==='-3/path-1-3')!;
  assert.ok(next);
  const {course,movement}=turnPiece(net,leg,next,4,false);
  assert.equal(movement.turn,'right');
  const heading=90.46731365900291*Math.PI/180;
  const opposing=vehicleBody({x:-1.9571335693051934,z:-32.51463769718725},
    {x:Math.cos(heading),z:Math.sin(heading)},{...engine,front:2.25});
  let oldConflict=false;
  for(let at=0;at<=course.length;at+=.001){
    const p=sampleCourse(course,at);
    const old=vehicleBody(p,{x:Math.cos(p.heading),z:Math.sin(p.heading)},{...engine,front:2.25});
    if(overlaps(old,opposing))oldConflict=true;
    assert.ok(!overlaps(footprint(p,4),opposing,.35),'shorter engine must leave clearance at the opposing bumper');
    assert.ok(p.clearance>0);
  }
  assert.ok(oldConflict,'reconstruct the original narrow conflict, not an unrelated open turn');
});

test('expanded Controls lab has sixteen junctions, both road widths, bus transfers and independently authored controls',()=>{
  const map=validateMap(controlLabMap()),net=compileNetwork(map.roads);
  assert.equal(map.roads.length,9);
  assert.equal(net.nodes.filter(n=>n.arms>=3).length,16);
  assert.equal(map.controls!.length,9);
  assert.equal(map.controls!.filter(c=>c.kind==='signal').length,3);
  assert.equal(map.controls!.filter(c=>c.kind==='pedestrian').length,2);
  assert.equal(map.busStops!.length,14);
  assert.equal(map.busRoutes!.length,2);
  assert.equal(map.lots.length,40);
  assert.equal(parkingLayouts(map).size,map.lots.length);
  assert.deepEqual(validateMap(JSON.parse(JSON.stringify(map))),map);
  assert.ok([...roadGraph(net,map).exits.keys()].filter(k=>k.startsWith('weave-')).length>=3);
});

test('pedestrian signals keep exact phase deadlines with a stranded vehicle and an occupied crossing',()=>{
  const map=validateMap(originalControlLabMap()),controls=new TrafficControls(map);
  const site=resolveControls(map)[3].crossing!;
  const head=()=>controls.stats().heads.find(h=>h.key==='ped:4')!;
  // Select a real connector that passes this crossing. One car is stuck
  // on the stripes; the other is behind the stop line.
  const world=generateArena({version:2,layout:'island',seed:42,count:45,travel:'vehicles',map,
    drive:{profile:4,speed:40,direction:0,destinations:true}});
  const plan=world.fleet!.find(p=>p.crossings?.some(c=>c.area.minX===site.crossing.area.minX&&c.area.minZ===site.crossing.area.minZ&&c.entry>12))!;
  assert.ok(plan);
  const c=plan.crossings!.find(c=>c.area.minX===site.crossing.area.minX&&c.area.minZ===site.crossing.area.minZ)!;
  const drivers=[{plan,pose:sampleCourse(plan.course,(c.entry+c.exit)/2),speed:0},
    {plan,pose:sampleCourse(plan.course,c.entry-10),speed:0}];
  const point={x:site.centre.x,z:site.centre.z+8.1};
  const call=()=>controls.waitForWalk(1,point,0,-1,.35);
  const tick=(t:number)=>controls.advance(t,drivers,()=>true);
  assert.ok(call());
  tick(8*HZ-1);assert.equal(head().vehicleColor,'green');
  tick(8*HZ);assert.equal(head().vehicleColor,'amber');
  tick(11*HZ);assert.equal(head().vehicleColor,'red');
  tick(13*HZ-1);assert.equal(head().color,'wait');
  tick(13*HZ);assert.equal(head().color,'walk');
  assert.equal(call(),false);
  assert.equal(controls.limit(0),undefined,'a stranded body is allowed to clear if physically safe');
  assert.ok(controls.limit(1),'an approaching driver must obey red');
  const end=13*HZ+Math.ceil((16/1.2+3)*HZ);
  tick(end-1);assert.equal(head().color,'walk');
  tick(end);assert.equal(head().color,'wait');
  assert.ok(call(),'a new request queues for the next cycle');
  tick(end+HZ-1);assert.equal(head().vehicleColor,'red');
  tick(end+HZ);assert.equal(head().vehicleColor,'green');
  assert.equal(controls.limit(1),undefined,'red-light hold ends even with occupied stripes');
  tick(end+9*HZ);assert.equal(head().vehicleColor,'amber');
});

test('pre-clock pedestrian signal replays retain the recorded Stage 2.6.2.3 digest',()=>{
  const s:Scenario={version:2,layout:'island',seed:42,count:160,travel:'mixed',vehicleCount:45,map:originalControlLabMap(),
    drive:{profile:-1,speed:45,direction:0,destinations:true}};
  const old=new Session(generateArena(s,undefined,false,true));
  const live=generateArena(s);
  assert.equal(live.revision,old.world.revision.replace(/-engine9$/,'-pedclock-engine9'));
  assert.equal(old.world.archivedPedestrianTiming,true);
  for(let i=0;i<2400;i++)old.step();
  const digest='d7fc301815a04d5de31a49e0728778e443de3fa56614fb17235d35403c5fc167';
  assert.equal(old.checkpoint().digest,digest);
  assert.equal(verifyIncident(old.capture()).digest,digest);
});

test('walkers use the timed phase to pass around two stationary fire engines across four lanes',()=>{
  const map=originalControlLabMap();
  map.lots=[];map.controls=map.controls!.filter(c=>c.kind==='pedestrian');
  const world=generateArena({version:2,layout:'island',seed:42,count:1,travel:'mixed',vehicleCount:45,map,
    drive:{profile:4,speed:40,direction:0,destinations:true}});
  const site=resolveControls(map)[0].crossing!;
  const matches=world.fleet!.flatMap(plan=>plan.crossings!.filter(c=>
    c.area.minX===site.crossing.area.minX&&c.area.minZ===site.crossing.area.minZ&&c.exit<plan.course.length)
    .map(c=>({plan,pose:sampleCourse(plan.course,(c.entry+c.exit)/2)})));
  const north=matches.find(m=>m.pose.z<-4),south=matches.find(m=>m.pose.z>4);
  assert.ok(north&&south);
  world.scenario.vehicleCount=2;
  for(const side of [1,-1]){
    world.fleet=[south,north].map(({plan,pose})=>({...plan,start:pose.distance}));
    world.starts=[{x:site.centre.x,z:side*8.1}];
    const run=new Traffic(world,[[{x:site.centre.x,z:-side*13}]]);
    // Hold both real bodies fixed for this fixture. They occupy the
    // crossing throughout the cycle; no teleport, altered clearance or
    // recovery behaviour is involved in the walker or signal solver.
    for(const d of run.fleet.drivers)d.dwell=60*HZ;
    let crossed=false,detour=0,sawWalk=false;
    for(let i=0;i<31*HZ;i++){
      run.step();
      assert.ok(run.fleet.drivers.every(d=>d.speed===0&&d.odometer===0));
      sawWalk ||= run.fleet.controls!.stats().heads[0].color==='walk';
      if(!sawWalk)assert.ok(run.crowd.z[0]*side>=8,'walker must wait for the timed WALK before entering');
      detour=Math.max(detour,Math.abs(run.crowd.x[0]-site.centre.x));
      crossed ||= run.crowd.z[0]*side<-8.35;
    }
    assert.ok(sawWalk&&crossed,'walker must cross while the engines remain stationary');
    assert.ok(detour>4,'walker must physically walk around a bumper');
    assert.equal(run.fleet.controls!.stats().heads[0].vehicleColor,'green');
    assert.equal(run.stats().impacts+run.stats().overlaps+run.fleet.stats().safetyStops,0);
  }
});
