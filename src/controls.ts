import type { IslandMap } from './map.js';
import { compileNetwork, crossingWidth, laneTrim, roadAsphalt, streetPoint, strip, type Road } from './network.js';
import type { Point, Rect } from './world.js';

export type ControlKind = 'stop' | 'yield' | 'signal' | 'pedestrian';
export type TrafficControl = Point & { id: number } & (
  { kind: 'stop' | 'yield'; road: number; sign: 1 | -1 } |
  { kind: 'signal' } |
  { kind: 'pedestrian'; road: number }
);
type Network = ReturnType<typeof compileNetwork>;
type Crossing = Network['crossings'][number];
export const controlNames = { stop: 'Stop sign', yield: 'Yield sign', signal: 'Traffic lights', pedestrian: 'Pedestrian signal' };
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
const same = (a: Point, b: Point) => distance(a,b) < 1e-5;

// A junction is addressed by its world point, not the generated node ID.
// Adding an arm can change that ID without moving any existing approach.
export function controlApproaches(network: Network) {
  const nodes = [...network.junctions, ...network.pathJoins.filter(j=>j.kind!=='continuation')]
    .filter(j=>network.nodes.some(n=>n.arms>=3 && same(j,n)));
  const roads=new Map(network.passages.map(p=>[p.road.id,p.road]));
  return nodes.flatMap(node=>network.links.flatMap(link=>{
    if(link.from!==node.id && link.to!==node.id)return [];
    const road=roads.get(link.road)!;
    const sign:1|-1=link.to===node.id?1:-1;
    const at=sign===1?link.end:link.start;
    const station=at-sign*laneTrim(network,node.id);
    const side=(road.axis==='x'?1:-1)*sign;
    const centre=streetPoint(road,station,0);
    const normal=streetPoint(road,station,side);
    const heading={x:normal.z-centre.z,z:centre.x-normal.x};
    const position=streetPoint(road,station,side*(roadAsphalt(road)+1.5));
    return [{node,road,sign,station,centre,heading,position,
      key:node.id+':'+sign*road.id,
      line:strip(road,station-.20,station+.20,side*.25,side*(roadAsphalt(road)-.25))}];
  }));
}
export type ControlApproach = ReturnType<typeof controlApproaches>[number];

function crossingSite(network:Network,crossing:Crossing) {
  const road=network.passages.find(p=>p.road.id===crossing.road)!.road;
  return {crossing,road,centre:streetPoint(road,crossing.offset,0)};
}
export type CrossingSite = ReturnType<typeof crossingSite>;

export function resolveControls(map:IslandMap,network=compileNetwork(map.roads)) {
  if(!map.controls?.length)return [];
  const approaches=controlApproaches(network);
  const crossings=network.crossings.map(c=>crossingSite(network,c));
  return (map.controls??[]).map(control=>({
    control,
    approaches: control.kind==='pedestrian'?[]:approaches.filter(a=>same(a.node,control) &&
      (control.kind==='signal' || a.road.id===control.road && a.sign===control.sign)),
    crossing:control.kind==='pedestrian'?crossings.find(c=>c.road.id===control.road && same(c.centre,control)):undefined,
  }));
}
export type ResolvedControl = ReturnType<typeof resolveControls>[number];

// Match placements to actual arms and marked crossings. The editor and
// server share validation; a stale or ambiguous placement never controls
// a different road.
export function validateControls(input:unknown,map:IslandMap,network:Network):TrafficControl[] {
  if(!Array.isArray(input) || input.length>2000)throw new Error('Expected up to 2,000 traffic controls.');
  const controls:TrafficControl[]=input.map(value=>{
    if(!value || typeof value!=='object' || Array.isArray(value))throw new Error('Invalid traffic control.');
    const {id,kind,x,z,road,sign}=value;
    if(!Number.isSafeInteger(id)||id<1||id>2147483647||!Number.isFinite(x)||!Number.isFinite(z))throw new Error('Invalid traffic control ID or position.');
    if(kind==='signal')return {id,kind,x,z};
    if(!Number.isSafeInteger(road)||road<1)throw new Error('Traffic control needs a road.');
    if(kind==='pedestrian')return {id,kind,x,z,road};
    if((kind==='stop'||kind==='yield')&&(sign===1||sign===-1))return {id,kind,x,z,road,sign};
    throw new Error('Choose stop, yield, traffic lights or pedestrian signal.');
  });
  controls.sort((a,b)=>a.id-b.id);
  const ids=new Set<number>(), occupied=new Set<string>();
  const resolved=resolveControls({...map,controls},network);
  for(const {control:c,approaches,crossing} of resolved){
    if(ids.has(c.id))throw new Error('Duplicate traffic control ID.');
    ids.add(c.id);
    if(c.kind==='pedestrian'){
      if(!crossing)throw new Error('Place a pedestrian signal on an existing marked crosswalk.');
      c.x=crossing.centre.x;c.z=crossing.centre.z;
      const key='crossing:'+crossing.road.id+':'+crossing.crossing.offset;
      if(occupied.has(key))throw new Error('One pedestrian signal per crosswalk.');
      occupied.add(key);
    }else{
      if(!approaches.length)throw new Error('Place traffic controls on a three-or-more-arm junction.');
      c.x=approaches[0].node.x;c.z=approaches[0].node.z;
      for(const a of approaches){
        if(occupied.has(a.key))throw new Error('Only one traffic control per inbound approach.');
        occupied.add(a.key);
      }
    }
  }
  return controls;
}

export interface ControlMarker extends Point {
  key:string; id:number; kind:ControlKind; line?:Rect;
}
export function controlMarkers(map:IslandMap,network=compileNetwork(map.roads)):ControlMarker[] {
  return resolveControls(map,network).flatMap(({control,approaches,crossing})=>{
    if(crossing){
      const {road,crossing:c}=crossing;
      return [-1,1].map(side=>{
        const sign=side*(road.axis==='x'?1:-1),station=c.offset-sign*(crossingWidth/2+1);
        return {...streetPoint(road,c.offset,side*(roadAsphalt(road)+1.5)),
          key:'ped:'+control.id,id:control.id,kind:control.kind,
          line:strip(road,station-.2,station+.2,side*.25,side*(roadAsphalt(road)-.25))};
      });
    }
    return approaches.map(a=>({...a.position,key:a.key,id:control.id,kind:control.kind,line:a.line}));
  });
}

export function removeControl(map:IslandMap,id:number):IslandMap {
  const controls=(map.controls??[]).filter(c=>c.id!==id);
  const {controls:_,...rest}=map;
  return controls.length?{...rest,controls}:rest;
}

// Only used after intentional deletion of a road or crossing.
export function pruneControls(map:IslandMap,network=compileNetwork(map.roads)):IslandMap {
  if(!map.controls?.length)return map;
  const controls=resolveControls(map,network).filter(r=>r.approaches.length||r.crossing).map(r=>r.control);
  const {controls:_,...rest}=map;
  return controls.length?{...rest,controls}:rest;
}

export function controlProposal(map:IslandMap,network:Network,kind:ControlKind,p:Point) {
  const old=map.controls??[];
  let id=1;while(old.some(c=>c.id===id))id++;
  let control:TrafficControl,position:Point;
  if(kind==='pedestrian'){
    const nearest=network.crossings.map(c=>crossingSite(network,c)).sort((a,b)=>distance(a.centre,p)-distance(b.centre,p))[0];
    if(!nearest || distance(nearest.centre,p)>roadAsphalt(nearest.road)+12)throw new Error('Click an existing marked crosswalk.');
    control={id,kind,road:nearest.road.id,...nearest.centre};position=nearest.centre;
  }else{
    const approaches=controlApproaches(network);
    const candidates=approaches.map(a=>({a,d:kind==='signal'?distance(a.node,p):Math.min(distance(a.position,p),distance(a.centre,p))}))
      .sort((a,b)=>a.d-b.d);
    const hit=candidates[0];
    if(!hit||hit.d>(kind==='signal'?35:24))throw new Error(kind==='signal'?'Click near the centre of a junction.':'Click an inbound approach near its stop line.');
    const {a}=hit;
    const {x,z}=a.node;
    control=kind==='signal'?{id,kind,x,z}:{id,kind,x,z,road:a.road.id,sign:a.sign};
    position=kind==='signal'?{x,z}:a.position;
    if(kind!=='signal'&&old.some(c=>c.kind==='signal'&&same(c,control)))throw new Error('Erase the junction traffic lights before placing an individual sign.');
  }
  const replacing=old.filter(c=>same(c,control)&&(
    control.kind==='signal'?c.kind!=='pedestrian':
      control.kind==='pedestrian'?c.kind==='pedestrian'&&c.road===control.road:
      (c.kind==='stop'||c.kind==='yield')&&c.road===control.road&&c.sign===control.sign));
  const identical=replacing.find(c=>c.kind===control.kind);
  const controls=old.filter(c=>!replacing.includes(c));
  if(!identical)controls.push(control);
  const {controls:_,...rest}=map;
  const next=controls.length?{...rest,controls}:rest;
  return {map:next,erase:!!identical,label:(identical?'Remove ':replacing.length?'Replace with ':'Place ')+controlNames[kind],
    area:{minX:position.x-3,minZ:position.z-3,maxX:position.x+3,maxZ:position.z+3}};
}

// A mixed-width intersection, a taper, a signed side road and a
// pedestrian-actuated midblock crossing. No changes to the other labs.
export function controlLabMap():IslandMap {
  const roads:Road[]=[
    {id:1,x:-50,z:0,axis:'x',length:700,lanes:4,crossing:0,crossings:[-220,180]},
    {id:2,x:365,z:0,axis:'x',length:130,crossing:0,crossings:[]},
    {id:3,x:0,z:0,axis:'z',length:700,crossing:0,crossings:[-80,120]},
    {id:4,x:-175,z:-140,axis:'z',length:280,crossing:0,crossings:[]},
    {id:5,x:175,z:-180,axis:'x',length:350,crossing:0,crossings:[]},
  ];
  const lots:IslandMap['lots']=[];
  for(const side of [-1,1] as const){
    for(const offset of [-300,-185,120,220,300])lots.push({id:lots.length+1,road:1,side,offset,width:24,depth:25,driveway:true});
    for(const offset of [-290,65,190,285])lots.push({id:lots.length+1,road:3,side,offset,width:24,depth:25,driveway:true});
  }
  return {version:1,roads,lots,controls:[
    {id:1,kind:'signal',x:0,z:0},
    {id:2,kind:'stop',x:-175,z:0,road:4,sign:1},
    {id:3,kind:'yield',x:0,z:-180,road:5,sign:-1},
    {id:4,kind:'pedestrian',x:130,z:0,road:1},
  ]};
}
