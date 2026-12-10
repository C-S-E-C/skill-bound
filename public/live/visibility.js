// Units use continuous tile coordinates. terrainAt and cellFlattenedUntil use integer tile indices.
(function(root){
'use strict';
const eps=1e-8;
const good=(n)=>typeof n==='number'&&Number.isFinite(n);
const real=(p)=>p&&good(p.x)&&good(p.y);
const living=u=>!!u&&u.alive!==false&&!(good(u.hp)&&u.hp<=0);
const grass=(t)=>t==='grass'||t==='g',wall=(t)=>t==='wall'||t==='#';
const inTime=(t,r)=>!!r&&good(t)&&good(r.until)&&t<r.until&&(r.from===undefined||(good(r.from)&&r.from<=t));
const own=(a,b)=>a!=null&&b!=null&&a.team!=null&&a.team===b.team;
const ranks=(i,arr)=>arr[Math.max(1,Math.min(4,Math.trunc(i)||1))-1];
function cover(unit,world={}){
 if(!real(unit))return {grass:false,canopy:false,flattened:false,hidden:false};
 const x=Math.floor(unit.x),y=Math.floor(unit.y),t=world.time??0;
 const inGrass=grass(typeof world.terrainAt==='function'?world.terrainAt(x,y):unit.tile);
 const until=world.cellFlattenedUntil?.(x,y);
 const flat=(good(until)&&t<until)||(world.flattened||[]).some(r=>r.x===x&&r.y===y&&inTime(t,r));
 const canopy=unit.canopyHidden===true;
 return {grass:inGrass,canopy,flattened:inGrass&&flat,hidden:(inGrass&&!flat)||canopy};
}
function isVisible(viewer,unit,world={}){
 if(!viewer||viewer.team==null||!living(unit)||unit.team==null)return false;
 if(own(viewer,unit))return true;
 if(!real(unit)||world.hasSight?.(viewer,unit)===false)return false;
 if(!cover(unit,world).hidden)return true;
 return unit.id!=null&&(world.reveals||[]).some(r=>r.team===viewer.team&&r.targetId===unit.id&&inTime(world.time??0,r));
}
function canSelect(viewer,unit,world){return isVisible(viewer,unit,world)&&unit.targetable!==false;}
function captureVisibleEnemies(viewer,units,world={},area=()=>true,limit=3){
 const cap=Math.max(0,Math.floor(limit));
 return (units||[]).filter(u=>u&&u.id!=null&&!own(viewer,u)&&canSelect(viewer,u,world)&&area(u)).slice(0,cap).map(u=>({x:u.x,y:u.y}));
}
function canBlindHit(unit){return living(unit)&&unit.canBeHit!==false;}
function visibleLayer(viewer,units,world){return Array.isArray(units)&&units.every(u=>isVisible(viewer,u,world));}
// Traverse every crossed tile. A ray exactly crossing a solid corner does not reveal through that corner.
function clearGridLine(a,b,terrainAt){
 if(!real(a)||!real(b))return false;
 if(typeof terrainAt!=='function')return true;
 let x=Math.floor(a.x),y=Math.floor(a.y);const bx=Math.floor(b.x),by=Math.floor(b.y);
 const dx=b.x-a.x,dy=b.y-a.y,sx=Math.sign(dx),sy=Math.sign(dy);
 const ix=dx?1/Math.abs(dx):Infinity,iy=dy?1/Math.abs(dy):Infinity;
 let tx=dx?Math.abs(((sx>0?x+1:x)-a.x)/dx):Infinity,ty=dy?Math.abs(((sy>0?y+1:y)-a.y)/dy):Infinity;
 while(x!==bx||y!==by){
  if(Math.min(tx,ty)>=1-eps)return !wall(terrainAt(bx,by));
  if(Math.abs(tx-ty)<eps){if(wall(terrainAt(x+sx,y))||wall(terrainAt(x,y+sy)))return false;x+=sx;y+=sy;tx+=ix;ty+=iy;}
  else if(tx<ty){x+=sx;tx+=ix;}else{y+=sy;ty+=iy;}
  if(wall(terrainAt(x,y)))return false;
 }
 return true;
}
const clear=(o,p,cb,terrainAt)=>(typeof cb!=='function'||cb(o,p)!==false)&&clearGridLine(o,p,terrainAt);
function inFan(from,to,angle,length,halfAngle){
 if(!real(from)||!real(to)||!good(angle))return false;
 const dx=to.x-from.x,dy=to.y-from.y,d=Math.hypot(dx,dy);
 if(d>length+eps)return false;
 if(d<eps)return true;
 return (dx*Math.cos(angle)+dy*Math.sin(angle))/d + eps >= Math.cos(halfAngle);
}
function mirrorPulse({source,angle=0,rank=1,units=[],time=0,clearLine,terrainAt}={}){
 if(!real(source)||source.team==null||!living(source)||!good(time))return [];
 const distance=ranks(rank,[8,9,10,12]),duration=ranks(rank,[1.2,1.5,1.8,2.1]);
 return units.filter(u=>u.id!=null&&living(u)&&u.team!=null&&!own(source,u)&&inFan(source,u,angle,distance,Math.PI/4)&&clear(source,u,clearLine,terrainAt)).map(u=>({
  skillId:'mirror_elbow',sourceId:source.id,team:source.team,targetId:u.id,from:time,until:time+duration,decoy:u.decoy===true}));
}
function gustCells({source,angle=0,rank=1,time=0,terrainAt,clearLine}={}){
 if(!real(source)||!good(time)||typeof terrainAt!=='function')return [];
 const r=ranks(rank,[8,9,10,12]),out=[];
 for(let x=Math.floor(source.x-r);x<=Math.floor(source.x+r);x++)for(let y=Math.floor(source.y-r);y<=Math.floor(source.y+r);y++){
  if(x===Math.floor(source.x)&&y===Math.floor(source.y)||!grass(terrainAt(x,y)))continue;
  const p={x:x+.5,y:y+.5};if(inFan(source,p,angle,r,Math.PI/3)&&clear(source,p,clearLine,terrainAt))out.push({x,y,from:time,until:time+2,skillId:'sifting_gale'});
 }return out;
}
function lineCrossed(prev,next,a,b){
 if(![prev,next,a,b].every(real))return false;
 const s=(p)=>(b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x),v0=s(prev),v1=s(next);
 // Exactly touching from one side counts when the moving unit first reaches the paper. Starting on it does not retrigger.
 if(Math.abs(v0)<eps||v0*v1>eps)return false;
 const t=v0/(v0-v1),x=prev.x+(next.x-prev.x)*t,y=prev.y+(next.y-prev.y)*t,dx=b.x-a.x,dy=b.y-a.y,n=dx*dx+dy*dy;
 if(n<eps||t<0||t>1)return false;const u=((x-a.x)*dx+(y-a.y)*dy)/n;return u>=-eps&&u<=1+eps;
}
// Call with the active segment already clipped to the first blocking wall. crossed is per strip instance.
function stripCross({source,unit,prev,next,a,b,time=0,placedAt=0,crossed=[],hasGreen=false,rank=1,clearLine,terrainAt}={}){
 if(!source||source.team==null||source.alive===false||!living(unit)||!unit||unit.id==null||unit.team==null||own(source,unit)||!good(time)||time<placedAt||time>=placedAt+5||crossed.includes(unit.id)||!lineCrossed(prev,next,a,b)||!clear(prev,next,clearLine,terrainAt))return null;
 return {crossed:[...crossed,unit.id],consumeGreen:!!hasGreen,slowPercent:ranks(rank,[24,28,32,36]),slowUntil:time+(hasGreen?3:1.5),
  reveal:{skillId:'indicator_strip',sourceId:source.id,team:source.team,targetId:unit.id,from:time,until:time+3}};
}
// active=true is the skill's already-confirmed cover. Moving into grass does not require this step.
function canopyStep(state={},e={}){
 const consumed=state.consumed===true;
 const eligible=e.inRadius===true&&e.plantAlive!==false&&e.self!==true&&good(e.time)&&good(e.until)&&e.time<e.until&&(e.enemyDistance??Infinity)>1&&!e.attacked&&!e.cast&&!e.enemyHeroDamaged;
 const accepted=!consumed&&e.interacted===true&&eligible,active=eligible&&(state.active===true||accepted);
 return {active,consumed:consumed||accepted};
}
// Optional authoritative blind straight-shot fixture. It never queries visibility; normal collision and walls still apply.
function blindRay({source,angle=0,range=0,radius=.4,units=[],clearLine,terrainAt}={}){
 if(!real(source)||!good(angle)||!good(range)||range<0||!good(radius)||radius<0)return null;
 const ax=Math.cos(angle),ay=Math.sin(angle);let first=null;
 for(const unit of units){if(!real(unit)||!canBlindHit(unit)||own(source,unit))continue;
  const x=unit.x-source.x,y=unit.y-source.y,d=x*ax+y*ay,p2=x*x+y*y-d*d;
  const h2=radius*radius-Math.max(0,p2);if(h2 < -eps)continue;
  const c=Math.sqrt(Math.max(0,h2)),near=Math.max(0,d-c);if(d+c<0||near>range||first&&first.distance<=near)continue;
  const at={x:source.x+ax*near,y:source.y+ay*near};if(!clear(source,at,clearLine,terrainAt))continue;
  first={id:unit.id,distance:near,point:at};
 }return first;
}
const api={cover,isVisible,canSelect,captureVisibleEnemies,canBlindHit,visibleLayer,clearGridLine,inFan,mirrorPulse,gustCells,lineCrossed,stripCross,canopyStep,blindRay};
if(typeof module==='object'&&module.exports)module.exports=api;else root.GrassVision=api;
})(globalThis);
