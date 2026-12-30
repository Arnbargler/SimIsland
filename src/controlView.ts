import type { ControlKind } from './controls.js';
import type { SignalColor } from './protocol.js';

// Shared editor and live-plan symbols. Coordinates are normalised to a
// square; only the UI scale changes with zoom, not physical stop lines.
export function paintControl(ctx:CanvasRenderingContext2D,kind:ControlKind,color?:SignalColor,vehicleColor?:SignalColor){
  ctx.lineWidth=.10;ctx.strokeStyle='#f1f5f0';ctx.lineJoin='round';
  if(kind==='stop'){
    ctx.beginPath();
    for(let i=0;i<8;i++){
      const a=Math.PI*(i+.5)/4,x=.91*Math.cos(a),y=.91*Math.sin(a);
      i?ctx.lineTo(x,y):ctx.moveTo(x,y);
    }
    ctx.closePath();ctx.fillStyle='#b82735';ctx.fill();ctx.stroke();
    ctx.fillStyle='#fff';ctx.font='bold .45px sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText('STOP',0,.02);
  }else if(kind==='yield'){
    ctx.beginPath();ctx.moveTo(-.94,-.70);ctx.lineTo(.94,-.70);ctx.lineTo(0,.92);ctx.closePath();
    ctx.fillStyle='#fbefe9';ctx.fill();ctx.strokeStyle='#b82735';ctx.lineWidth=.20;ctx.stroke();
    ctx.fillStyle='#6d1520';ctx.font='bold .32px sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText('YIELD',0,-.24);
  }else{
    const active=kind==='pedestrian'?vehicleColor:color;
    ctx.beginPath();ctx.roundRect(-.53,-.94,kind==='pedestrian'?1.46:1.06,1.88,.18);
    ctx.fillStyle='#12202a';ctx.fill();ctx.strokeStyle='#bac5c7';ctx.stroke();
    for(const [i,c] of ['red','amber','green'].entries()){
      ctx.beginPath();ctx.arc(0,-.57+i*.57,.23,0,2*Math.PI);
      ctx.fillStyle=active===c?['#ff515e','#ffcd54','#58f49e'][i]:!active&&c==='amber'?'#cbb15e':['#5c252d','#514422','#21543e'][i];
      ctx.fill();
    }
    if(kind==='pedestrian'){
      ctx.strokeStyle=color==='walk'?'#7dffa7':'#ff7779';ctx.lineWidth=.12;ctx.lineCap='round';
      if(color==='walk'){
        ctx.beginPath();ctx.arc(.63,-.45,.095,0,2*Math.PI);ctx.stroke();
        ctx.beginPath();ctx.moveTo(.63,-.27);ctx.lineTo(.63,.12);ctx.lineTo(.48,.48);ctx.moveTo(.63,.12);ctx.lineTo(.78,.48);
        ctx.moveTo(.63,-.18);ctx.lineTo(.45,.03);ctx.moveTo(.63,-.18);ctx.lineTo(.81,.03);ctx.stroke();
      }else{
        ctx.beginPath();ctx.moveTo(.45,-.28);ctx.lineTo(.81,.28);ctx.moveTo(.81,-.28);ctx.lineTo(.45,.28);ctx.stroke();
      }
    }
  }
}
