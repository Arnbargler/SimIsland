import { corners, overlaps, planes, polygon } from './geometry.js';
import { compileNetwork, laneTrim, roadAsphalt, streetPoint, type Road } from './network.js';
import { lotGeometry } from './lots.js';
import type { IslandMap } from './map.js';
import type { Point, Rect } from './world.js';

export interface BusStop { id: number; road: number; side: 1 | -1; offset: number }
export interface BusRoute { id: number; stops: number[]; buses: number }
export const busCapacity = 9;
export const bayHalf = 22;
export const bayWidth = 3.5;
export function busLayout(road: Road, stop: BusStop) {
  const centre = streetPoint(road, stop.offset, 0), right = streetPoint(road, stop.offset, stop.side);
  const origin = streetPoint(road, stop.offset, stop.side * (roadAsphalt(road)-4));
  const nx = right.x - centre.x, nz = right.z - centre.z, tx = nz, tz = -nx;
  const world = (x: number, z: number) => ({ x: origin.x + tx*x + nx*z, z: origin.z + tz*x + nz*z });
  const local = (p: Point) => ({ x: (p.x-origin.x)*tx+(p.z-origin.z)*tz, z: (p.x-origin.x)*nx+(p.z-origin.z)*nz });
  const tile = (a:number,b:number,c:number,d:number,e:number,f:number) =>
    polygon([world(a,b),world(c,d),world(c,f),world(a,e)].filter((p,i,arr)=>!arr.slice(0,i).some(q=>Math.hypot(q.x-p.x,q.z-p.z)<1e-8)));
  const asphalt = [tile(-22,4,-10,4,4,7.5),tile(-10,4,10,4,7.5,7.5),tile(10,4,22,4,7.5,4)];
  const sidewalk = [tile(-22,4,-10,7.5,7,10.5),tile(-10,7.5,10,7.5,10.5,10.5),tile(10,7.5,22,4,10.5,7)];
  const shelter = tile(-7,10.5,7,10.5,15.4,15.4);
  return { stop, origin, heading: Math.atan2(tz,tx), world, local, asphalt, sidewalk, shelter,
    area: tile(-22,4,22,4,15.4,15.4), cut: tile(-22,3.9,22,3.9,7.1,7.1),
    anchor: world(0,9), benches: [tile(-5.8,14.4, -1.4,14.4,15,15), tile(1.4,14.4,5.8,14.4,15,15)],
    sign: road.axis === 'x' ? stop.side : -stop.side };
}
export type BusLayout = ReturnType<typeof busLayout>;
export function busLayouts(map: IslandMap) {
  return (map.busStops ?? []).map(s => busLayout(map.roads.find(r => r.id === s.road)!, s));
}

export function validateBusLayouts(map: IslandMap, network = compileNetwork(map.roads)) {
  const layouts: BusLayout[] = [];
  for (const stop of map.busStops ?? []) {
    const road = map.roads.find(r => r.id === stop.road);
    if (!road || road.bend || (road.path && road.path.kind !== 'line')) throw new Error('A bus bay needs a straight road.');
    if (Math.abs(stop.offset)+bayHalf+12 > road.length/2) throw new Error('Leave 34 m from the bus stop centre to the road end.');
    const link=network.links.find(l=>l.road===road.id&&stop.offset-l.start>=30+laneTrim(network,l.from)&&l.end-stop.offset>=30+laneTrim(network,l.to));
    if(!link || network.crossings.some(c=>c.road===road.id&&Math.abs(c.offset-stop.offset)<36)) throw new Error('Leave room for the bus approach and departure clear of junctions and crosswalks.');
    const site = busLayout(road, stop);
    const tiles = [...site.asphalt,...site.sidewalk,site.shelter];
    if (tiles.some(t => t.minX < -496 || t.maxX > 496 || t.minZ < -496 || t.maxZ > 496 ||
      network.junctions.some(j => overlaps(t,j.footprint,4)) ||
      network.crossings.some(c => overlaps(t,c.area,3)) ||
      map.lots.some(l => { const f = lotGeometry(map.roads.find(r => r.id === l.road)!,l); return overlaps(t,f.footprint,.1) || overlaps(t,f.walk,.1) || !!f.drive && overlaps(t,f.drive,.1); }) ||
      layouts.some(s => [...s.asphalt,...s.sidewalk,s.shelter].some(b => overlaps(t,b,1))))) {
      throw new Error('Bus bay needs clear space away from lots, roads, junctions, crossings and other stops.');
    }
    // The existing road surface must not belong to another road at the bay.
    for (const r of map.roads) if (r.id !== road.id) {
      const own = compileNetwork([r]);
      if (tiles.some(t=>[...own.surfaces,...own.sidewalks].some(b=>overlaps(t,b,.1)))) throw new Error('Bus bay overlaps another road.');
    }
    layouts.push(site);
  }
}

// Subtract a convex cut from a convex tile, returning nonoverlapping
// convex fragments. This also works for rotated straight roads.
function subtract(tile: Rect, cut: Rect): Rect[] {
  if (!overlaps(tile,cut)) return [tile];
  let remaining = corners(tile);
  const result: Rect[] = [];
  for (const plane of planes(cut)) {
    if (remaining.length < 3) break;
    const yes: Point[] = [], no: Point[] = [];
    for (let i=0;i<remaining.length;i++) {
      const a=remaining[i], b=remaining[(i+1)%remaining.length];
      const d=a.x*plane.x+a.z*plane.z-plane.d, e=b.x*plane.x+b.z*plane.z-plane.d;
      (d<=1e-8?yes:no).push(a);
      if ((d>1e-8)!==(e>1e-8)) {
        const t=d/(d-e), p={x:a.x+(b.x-a.x)*t,z:a.z+(b.z-a.z)*t};
        yes.push(p); no.push(p);
      }
    }
    if (no.length>=3) { const p=polygon(no.filter((p,i,arr)=>!arr.slice(0,i).some(q=>Math.hypot(q.x-p.x,q.z-p.z)<1e-8))); if (p.outline!.length>=3 && p.maxX-p.minX>1e-6 && p.maxZ-p.minZ>1e-6) result.push(p); }
    remaining=yes;
  }
  return result;
}

// Only walking/render geometry is modified: the two through lanes keep
// their original stations. Transit manoeuvres are compiled separately.
export function busNetwork(map: IslandMap, network = compileNetwork(map.roads)) {
  for (const site of busLayouts(map)) {
    network.sidewalks = network.sidewalks.flatMap(t=>subtract(t,site.cut));
    network.kerbs = network.kerbs.flatMap(t=>subtract(t,site.cut));
    network.sidewalks.push(...site.sidewalk,site.shelter);
    network.surfaces.push(...site.asphalt);
  }
  return network;
}
export function busLabMap(): IslandMap {
  const road: Road = {id:1,axis:'x',x:0,z:0,length:740,crossing:0,crossings:[-300,-100,100,300]};
  const map: IslandMap={version:1,roads:[road],lots:[],busStops:[],busRoutes:[{id:1,stops:[1,2,3,4],buses:2}]};
  for (const side of [1,-1] as const) {
    for (const at of [-330,-145,-55,55,145,330]) map.lots.push({id:map.lots.length+1,road:1,side,offset:at,width:28,depth:26,driveway:true});
    for (const at of side===1?[-220,220]:[220,-220]) map.busStops!.push({id:map.busStops!.length+1,road:1,side,offset:at});
  }
  return map;
}

// A compact 3-by-3 street grid with wide arterials, local two-lane
// streets, a tapered seam, a perimeter bus loop and a cross-district loop.
export function avenueLabMap(): IslandMap {
  const map: IslandMap={version:1,roads:[
    {id:1,axis:'x',x:-60,z:0,length:740,lanes:4,crossing:0,crossings:[5,230]},
    {id:2,axis:'x',x:370,z:0,length:120,crossing:0,crossings:[]},
    {id:3,axis:'z',x:0,z:0,length:740,lanes:4,crossing:0,crossings:[-320,-55,55,320]},
    {id:4,axis:'x',x:0,z:-245,length:760,lanes:4,crossing:0,crossings:[-320,320]},
    {id:5,axis:'x',x:0,z:245,length:760,crossing:0,crossings:[-320,-55,55,320]},
    {id:6,axis:'z',x:-245,z:0,length:760,lanes:4,crossing:0,crossings:[-320,320]},
    {id:7,axis:'z',x:220,z:0,length:760,crossing:0,crossings:[-320,-55,55,320]},
  ],lots:[],busStops:[],busRoutes:[]};
  const stop=(road:number,side:1|-1,at:number)=>{
    const r=map.roads.find(r=>r.id===road)!;
    const id=map.busStops!.length+1;
    map.busStops!.push({id,road,side,offset:at-(r.axis==='x'?r.x:r.z)});
    return id;
  };
  // Keep the first stop on the main avenue; the routes meet at two shared
  // curbside stops to make transfers possible without a separate depot.
  const centralWest=stop(1,1,-125),centralEast=stop(1,1,110);
  const northWest=stop(4,1,-179),northEast=stop(4,1,-66);
  const eastNorth=stop(7,-1,-123),eastSouth=stop(7,-1,123);
  const southEast=stop(5,-1,110),southWest=stop(5,-1,-125);
  const westSouth=stop(6,1,-66),westNorth=stop(6,1,-179);
  const centreSouth=stop(3,1,123),centreNorth=stop(3,1,-123);
  const northReturn=stop(4,-1,-125),westReturn=stop(6,-1,-123);
  map.busRoutes=[
    {id:1,stops:[northWest,northEast,eastNorth,eastSouth,southEast,southWest,westSouth,westNorth],buses:3},
    {id:2,stops:[centralWest,centralEast,eastSouth,southEast,centreSouth,centreNorth,northReturn,westReturn],buses:2},
  ];
  populateLabLots(map,link=>(link.road===1&&link.end<=-185+1e-6)||
    (link.road===4&&link.start>=0&&link.end<=220+1e-6)||(link.road===6&&link.start>=0&&link.end<=245+1e-6));
  return map;
}

// Shared deterministic frontage allocation for the stress-test presets.
export function populateLabLots(map:IslandMap,passing:(link:ReturnType<typeof compileNetwork>['links'][number])=>boolean){
  const network=compileNetwork(map.roads);
  const widths=[20,24,28],depths=[22,26,30];
  for(const road of map.roads){
    for(const side of [1,-1] as const){
      for(const link of network.links.filter(l=>l.road===road.id)){
        // Preserve uninterrupted avenue links for passing and lane changes.
        if(passing(link))continue;
        for(let at=Math.ceil((link.start+57-1e-7)*2)/2;at<=link.end-57;at+=36){
          const k=(map.lots.length+road.id)%widths.length,width=widths[k],depth=depths[(k+road.id)%depths.length];
          if((road.crossings??[]).some(c=>Math.abs(c-at)<width/2+10))continue;
          if(map.busStops!.some(s=>s.road===road.id&&s.side===side&&Math.abs(s.offset-at)<width/2+25))continue;
          map.lots.push({id:map.lots.length+1,road:road.id,side,offset:at,width,depth,driveway:true});
        }
      }
    }
  }
  return map;
}
