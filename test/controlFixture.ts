import type { IslandMap } from '../src/map.js';
import type { Road } from '../src/network.js';

export function originalControlLabMap():IslandMap {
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
