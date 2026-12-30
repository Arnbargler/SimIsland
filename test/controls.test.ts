import assert from 'node:assert/strict';
import test from 'node:test';
import { generateArena, type Scenario } from '../src/arena.js';
import { lanePiece, roadGraph, sampleCourse, turnPiece } from '../src/driveCourse.js';
import { validateMap } from '../src/map.js';
import { compileNetwork } from '../src/network.js';
import { Session, verifyIncident } from '../src/session.js';
import { Traffic } from '../src/traffic.js';
import { addTurnarounds } from '../src/turnaround.js';
import { vehicles } from '../src/turns.js';

import { controlLabMap, controlProposal, resolveControls, pruneControls } from '../src/controls.js';
import { TrafficControls } from '../src/signals.js';
import { HZ } from '../src/protocol.js';
test('all five vehicle models sweep legal mixed-width junctions, right and left turns, width transitions and turnarounds',()=>{
  const map=validateMap(controlLabMap()),net=compileNetwork(map.roads),ends=addTurnarounds(map,net);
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
  const map=validateMap(controlLabMap()), net=compileNetwork(map.roads);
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

test('lights pair opposite arms, hold all-red until clear and service pedestrian calls',()=>{
  const map=validateMap(controlLabMap()), c=new TrafficControls(map);
  const site=resolveControls(map)[3].crossing!;
  const head=()=>c.stats().heads.find(h=>h.key==='ped:4')!;
  const cars=()=>c.stats().heads.filter(h=>h.key!=='ped:4');
  const run=(t:number,busy=false,occupied=false)=>c.advance(t*HZ,[],()=>busy,()=>occupied);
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
  run(23,true);assert.ok(cars().every(h=>h.color==='red'));
  run(24);assert.equal(cars().filter(h=>h.color==='green').length,2);
  assert.ok(cars().filter(h=>h.color==='green').every(h=>!green.includes(h.key)));
  run(30,false,true);assert.equal(head().color,'wait');
  run(31,false,true);assert.equal(head().vehicleColor,'red');
  run(32,false,false);assert.equal(head().vehicleColor,'green');
  assert.equal(c.stats().walkPhases,1);
});

test('mixed-width controls lab: actual stops and signal calls, traffic progress and reproducible replay',()=>{
  const s:Scenario={version:2,layout:'island',seed:42,count:160,travel:'mixed',vehicleCount:45,map:controlLabMap(),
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
