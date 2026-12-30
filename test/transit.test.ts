import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { generateArena, type Scenario } from '../src/arena.js';
import { busLayout, busLabMap, busLayouts, busNetwork } from '../src/busLayout.js';
import { validateMap } from '../src/map.js';
import { compileNetwork } from '../src/network.js';
import { Session, verifyIncident } from '../src/session.js';
import { Traffic } from '../src/traffic.js';
import { itinerary } from '../src/transit.js';
import { indexSurface, inside } from '../src/walkSurface.js';
import { footprint } from '../src/drive.js';
import { overlaps } from '../src/geometry.js';

function scenario():Scenario {
  return {version:2,layout:'island',seed:42,count:100,travel:'mixed',vehicleCount:6,
    map:busLabMap(),drive:{profile:0,speed:40,direction:0,destinations:true,transit:true}};
}

test('recessed bus bay replaces kerb and sidewalk, preserves a continuous sidewalk and rejects obstructions',()=>{
  const map=validateMap(busLabMap()),sites=busLayouts(map);
  const network=busNetwork(map,compileNetwork(map.roads));
  const sidewalk=indexSurface(network.sidewalks), asphalt=indexSurface(network.surfaces);
  for(const site of sites){
    for(let x=-22;x<=22;x+=.25){
      const z=5.5+3.5*Math.min(1,(22-Math.abs(x))/12), p=site.world(x,z);
      assert(inside(sidewalk,p.x,p.z));
    }
    const p=site.world(0,5.5);
    assert(inside(asphalt,p.x,p.z));assert(!inside(sidewalk,p.x,p.z));
  }
  const site=sites[0], broken=structuredClone(map);
  broken.lots.push({id:999,road:1,side:site.stop.side,offset:site.stop.offset,width:15,depth:20});
  assert.throws(()=>validateMap(broken),/Bus bay needs clear space/);
  const invalid=structuredClone(map);invalid.busRoutes![0].stops.push(999);
  assert.throws(()=>validateMap(invalid),/distinct existing stops/);
  const road=map.roads[0], rotated={...road,axis:'z' as const};
  const turn=busLayout(rotated,{id:1,road:1,side:-1,offset:0});
  assert(Math.abs(turn.heading-Math.PI/2)<1e-8);
});

test('transfers use a shared stop and disconnected services are not a journey',()=>{
  const routes=[{id:1,stops:[1,2],buses:1},{id:2,stops:[2,3],buses:1},{id:3,stops:[4,5],buses:1}];
  assert.deepEqual(itinerary(routes,1,3),[{route:1,from:1,to:2},{route:2,from:2,to:3}]);
  assert.equal(itinerary(routes,1,5),undefined);
});

test('two buses and through traffic: physical entry, full departure, onward walk, no impacts and deterministic replay',()=>{
  const run=new Session(structuredClone(generateArena(scenario()))), t=run.actors as Traffic;
  let sawParked=false, simultaneous=0, maxMovingGroup=0, approachDuringUnload=false, walkedDuringExit=false;
  const phases=new Map<number,string>();
  const lastBoarding=new Map<number,number>();
  const previousPassengers=new Map<number,number[]>();
  for(let tick=0;tick<36000;tick++){
    run.step();
    // Observe the real manager and walker state every tick, not just
    // the eventual passenger count. A group must move in parallel while
    // the door continues to admit people individually after unloading.
    const residents=t.transit!.capture().residents;
    for(const b of [1,2]){
      const service=t.transit!.vehicle(b)!;
      const approaching=residents.filter(r=>r.state.vehicle===b&&r.state.phase==='approaching bus');
      simultaneous=Math.max(simultaneous,approaching.filter(r=>phases.get(r.id)!=='approaching bus').length);
      const moving=approaching.filter(r=>{
        const p=t.crowd.displacement(r.id-t.vehicleCount-1);
        return Math.hypot(p.x,p.z)>0;
      }).length;
      maxMovingGroup=Math.max(maxMovingGroup,moving);
      if(service.phase==='parked'&&approaching.length&&service.passengers.some(id=>t.transit!.person(id)!.to===service.stop))approachDuringUnload=true;
      if(moving&&previousPassengers.get(b)?.some(id=>!service.passengers.includes(id)))walkedDuringExit=true;
      previousPassengers.set(b,service.passengers);
      const boarded=service.passengers.filter(id=>phases.get(id)!=='riding');
      assert(boarded.length<=1,'one physical door per bus');
      if(boarded.length){
        assert(!service.passengers.some(id=>t.transit!.person(id)!.to===service.stop),'unload before boarding');
        assert(tick-(lastBoarding.get(b)??-60)>=30,'one transfer per door service interval');
        lastBoarding.set(b,tick);
      }
    }
    for(const r of residents)phases.set(r.id,r.state.phase);
    if(tick%60!==0)continue;
    for(const [i,d] of t.fleet.drivers.entries()){
      const b=t.transit!.vehicle(i+1);
      if(!b)continue;
      assert(b.passengers.length<=9);
      if(b.phase==='parked'){
        sawParked=true;
        const site=busLayouts(t.crowd.arena.scenario.map!).find(s=>s.stop.id===b.stop)!;
        assert(Math.abs(site.local(d.pose).z-5.75)<1e-7);
        assert(!overlaps(footprint(d.pose,d.plan.profile),{minX:site.origin.x-10,maxX:site.origin.x+10,minZ:-4,maxZ:4}));
      }
    }
  }
  const s=t.transit!.stats();
  assert(sawParked);assert(simultaneous>=2);assert(maxMovingGroup>=2);assert(approachDuringUnload);assert(walkedDuringExit);assert(s.boardings>18);assert(s.alightings>10);assert(s.completed>0);assert(s.fullDepartures>0);assert(s.departures>=8);
  assert.equal(t.stats().impacts,0);assert.equal(t.stats().overlaps,0);
  assert.equal(s.boardings-s.alightings,s.aboard);
  const capture=run.capture();assert.deepEqual(capture.transit,t.transit!.capture());
  // A short separate replay exercises the entire service roster and hash.
  const short=new Session(generateArena(scenario()));for(let k=0;k<7200;k++)short.step();
  assert.equal(verifyIncident(short.capture()).tick,7200);
});

test('two services transfer residents at a shared stop alongside private owners',()=>{
  const s=scenario();
  s.map!.busRoutes=[{id:1,stops:[1,2],buses:1},{id:2,stops:[2,3,4],buses:1}];
  s.drive!.parking=true;s.drive!.occupants=true;
  const t=new Traffic(generateArena(s));
  for(let k=0;k<36000;k++)t.step();
  const stats=t.transit!.stats();
  assert(stats.transfers>0);
  assert(stats.completed>0);
  assert.equal(t.occupants!.stats().owners,4);
  assert.equal(t.stats().impacts,0);assert.equal(t.stats().overlaps,0);
  const privateResidents=new Set(t.occupants!.capture().residents.map(r=>r.id));
  assert(t.transit!.capture().residents.every(r=>!privateResidents.has(r.id)));
});
