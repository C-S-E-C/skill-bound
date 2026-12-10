// Small offline demonstration host for effect-specific event geometry. This module does not decide live match outcomes.
(function(root){'use strict';
const pos=(x,y)=>({x,y}),copy=p=>pos(p.x,p.y),real=p=>p&&Number.isFinite(p.x)&&Number.isFinite(p.y),clamp=(n,a,b)=>Math.max(a,Math.min(b,n)),lerp=(a,b,t)=>pos(a.x+(b.x-a.x)*t,a.y+(b.y-a.y)*t),d=(a,b)=>Math.hypot(b.x-a.x,b.y-a.y),angle=(a,b)=>Math.atan2(b.y-a.y,b.x-a.x),advance=(p,ang,len)=>pos(p.x+Math.cos(ang)*len,p.y+Math.sin(ang)*len);
const specs=['sluice_bridge','hinged_bridge','lock_chamber','ice_shutter','kite_tack','return_fletch','bearing_arch','axis_mirror','pole_reverse','mirror_prism','bank_shot','forward_warrant','one_sided_gate','triangle_seam','skate_carve','kiln_run','path_reel','path_tithe','clinker_grate','grafting_tape','monsoon_loom','paired_tiles','quadrant_rotation','split_spectrum','delta_breaker'];
function at(sc,key){const b=sc.bindings[key];return b?.point||(b?.actor!=null&&sc.units[b.actor])||sc.units[key];}
function put(sc,k,p){const g=at(sc,k);if(g&&real(p)){g.x=p.x;g.y=p.y;}return g;}
function row(skill,k,rank,def){return Number(skill.stats[k]?.values?.[rank-1])||def;}
function atDistance(poly,count,sp=.24){const arr=[];for(let i=1;i<poly.length;i++){const a=poly[i-1],b=poly[i],len=d(a,b);if(!i||!arr.length)arr.push(copy(a));const n=Math.ceil(len/sp);
 for(let j=1;j<=n&&count>1e-6;j++){const step=len/n,v=Math.min(1,count/step),m=(j-1+v)/n;arr.push(lerp(a,b,m));count-=Math.min(step,count)}
 if(count<=1e-6)break;}return arr;}
function lane(start,length,offset){const a=pos(start.x,start.y+offset);return [a,pos(a.x+length,a.y)]}
function movementPieces(path,key){ // For live samples, never invent a stretch of traversed terrain between teleport endpoints.
 if(!Array.isArray(path))return;let prev=null;
 for(const p of path){if(!real(p)){prev=null;continue;}if(p.teleport||p.discontinuity||prev&&d(prev,p)>2){p.breakBefore=true;}prev=p;}
}
function castVec(sc,a,b){const pa=at(sc,a),pb=at(sc,b);return real(pa)&&real(pb)?angle(pa,pb):0;}
function setup(sc,profile,skill){
 if(!sc||!skill||!profile)return;
 sc.geom={phase:null,phaseStart:sc.t,phaseOrigins:null,source:{...copy(sc.units.caster),facing:sc.units.caster.facing||0}};
 // Old recorded paths and explicit aim are single stored values, independent of the host's later moves.
 step(sc,profile,skill,0);
}
function step(sc,profile,skill,dt=0){
 if(!sc.geom||!skill)return;
 const id=profile.id,phase=sc.phase(),g=sc.geom,rank=sc.rank||1,range=skill.area.values[rank-1],u=sc.units;
 const before=g.phase,changed=before!==phase;
 if(changed){g.phase=phase;g.phaseStart=sc.t;g.phaseOrigins={};for(const [key,o] of Object.entries(u))g.phaseOrigins[key]=copy(o);}
 const t=Math.max(0,sc.t-g.phaseStart),p0=g.source;
 for(const [key,h] of Object.entries(sc.paths))movementPieces(h,key);
 const set=(k,x,y)=>put(sc,k,pos(x,y));
 const projectile=(key,p,f,active=true)=>{const a=put(sc,key,p);if(!a)return;a.facing=f;a.alive=active;a.hp=active?1:0;};
 const emitPath=(key,points)=>{if(sc.bindings[key]?.path!=null||Object.hasOwn(sc.paths,key))sc.paths[key]=points};
 const record=(key,pts,owner='caster')=>{const cache=(g.historyVisibility||(g.historyVisibility=new Map()));const tag=pts.map(q=>{
    const token=key+'@'+q.x.toFixed(5)+','+q.y.toFixed(5);let visibleTo=cache.get(token);
    if(!visibleTo){visibleTo=['blue','red'].filter(team=>{const realU=u[owner];if(!realU||typeof sc.world!=='function'||!root.GrassVision)return true;
       return root.GrassVision.isVisible({team},{...realU,...q},sc.world());});cache.set(token,visibleTo);}
    return {...q,visibleTo};
  });emitPath(key,tag)};
 const ground=(a,b,len)=>atDistance([a,b],len);
 if(id==='bearing_arch'){set('fixedA',8.5,3);set('fixedB',8.5,6);set('hit',8.5,4.5);sc.fixtureEnded=phase==='wall'&&t+1e-8>=skill.barrier.duration_s;return;}
 if(id==='sluice_bridge'||id==='hinged_bridge'){
   const ttl=skill.stats[id==='sluice_bridge'?1:0]?.values[rank-1]||5,exp=t+1e-8>=ttl;
   const start=pos(p0.x,p0.y),end=pos(start.x+range,start.y),old=sc.road;
   // The two banks are fixed at placement. A wall in the crossing invalidates both lanes.
   if(sc.wall)sc.roadRemoved=true;const active=!exp&&!sc.roadRemoved;
   sc.road={from:start,to:end,active};
   sc.removeRoad=()=>{sc.roadRemoved=true;step(sc,profile,skill,0);};
   if(old?.active&&!active){for(const a of Object.values(u)){
    if(a.worldObject||a.waterWalk||sc.terrainAt(a.x,a.y)!=='water'||a.x<start.x||a.x>end.x||Math.abs(a.y-start.y)>1)continue;
    const left=Math.abs(a.x-4.5),right=Math.abs(a.x-10.5);a.x=(Math.abs(left-right)<1e-6?a.entryBank!=='right':left<right)?4.5:10.5;
   }}
   // Width is exactly two traversable lanes, not two trails following the two actors.
   for(const [i,k] of ['trail','trail2'].entries())emitPath(k,active?lane(start,range,i-.5):[]);
   return;
 }
 if(id==='lock_chamber'){
   const y=5;for(const [i,kk] of [['fixedA','fixedB'],['fixedC','fixedD']].entries()){const yy=y+(i?1:-1)*(range/2);set(kk[0],5,yy);set(kk[1],11,yy);}
   const f=phase==='close'?clamp(t/.65,0,1):0;
   for(const [i,kk] of [['postA','postB'],['postC','postD']].entries()){const yy=y+(i?1:-1)*(range/2)*(1-f);set(kk[0],5,yy);set(kk[1],11,yy);}
   return;
 }
 if(id==='ice_shutter'){
   const pivot=pos(5.7,8.9),ori=phase==='turn'?-Math.PI/2*clamp(t/.65,0,1):0;
   put(sc,'postA',pivot);put(sc,'tip',advance(pivot,ori,range));return;
 }
 if(id==='mirror_prism'){
   const m=at(sc,'postA');if(m)m.facing=phase==='mirror'?(t<1.3?0:t<2.2?Math.PI/4:Math.PI/2):0;return;
 }
 if(id==='split_spectrum'){
   const origin=pos(3,5.7),mirror=pos(7,5.7),end=pos(7,1.7);
   put(sc,'origin',origin);put(sc,'postA',mirror);put(sc,'end',end);set('hit',10.5,5.7);return;
 }
 if(id==='clinker_grate'||id==='one_sided_gate'){
   const height=id==='one_sided_gate'?range:3;set('fixedA',8,5-height/2);set('fixedB',8,5+height/2);
   if(id==='one_sided_gate'&&phase==='reflect'){const a=pos(8,5),v=advance(a,Math.PI,Math.min(5,t*7));projectile('shot',v,Math.PI,t<5/7);}return;
 }
 if(id==='return_fletch'){
   const launch=pos(3.4,5.2),turn=pos(launch.x+range,launch.y); 
   if(changed){g.returnPoint=phase==='back'?copy(u.caster):null;const saved=at(sc,'returnPoint');if(saved&&g.returnPoint)Object.assign(saved,g.returnPoint);}
   const from=phase==='back'?turn:launch,to=phase==='back'?g.returnPoint:turn,length=d(from,to),duration=length/9;
   projectile('shot',lerp(from,to,duration?clamp(t/duration,0,1):1),angle(from,to),t<=duration);return;
 }
 if(id==='bank_shot'){
   const a=pos(2.8,3.3),k=advance(a,0,range/2),ang=35*Math.PI/180,z=Math.min(t*8,range),p=z<=range/2?advance(a,0,z):advance(k,ang,z-range/2);
   projectile('shot',p,z<range/2?0:ang,t*8<=range);return;
 }
 if(id==='forward_warrant'){const a=pos(2.5,5.3),b=pos(a.x+range,a.y);put(sc,'fixedA',a);put(sc,'fixedB',b);projectile('shot',lerp(b,a,clamp(t/.95,0,1)),Math.PI,t<=.95);return;}
 if(id==='kite_tack'){
   const a=pos(4,5.2),ang=0,speed=row(skill,0,rank,6),m=advance(a,ang,Math.min(range,t*speed));
   if(phase==='board'){put(sc,'caster',a);if(!sc.manual)put(sc,'ally',lerp(pos(5.7,5.3),pos(4.45,5.3),clamp(t/.6,0,1)));return;}
   if(phase==='duo'||phase==='solo'){put(sc,'caster',m);u.caster.facing=ang;if(phase==='duo'){put(sc,'ally',pos(m.x,m.y+.38));u.ally.facing=ang;}}return;
 }
 if(id==='axis_mirror'&&phase==='swap'){
   const beforeA=g.phaseOrigins.ally,beforeB=g.phaseOrigins.ally2;put(sc,'fixedA',beforeA);put(sc,'fixedB',beforeB);
   if(!sc.manual||changed){put(sc,'ally',beforeB);put(sc,'ally2',beforeA);}return;
 }
 if(id==='paired_tiles'){
   const a=pos(5.5,6.2),b=pos(10.5,6.2);put(sc,'fixedA',a);put(sc,'fixedB',b);
   const offset=pos(.4,-.25);set('landing',b.x+offset.x,b.y+offset.y);
   if(phase==='arrive'&&(!sc.manual||changed))put(sc,'enemy',pos(b.x+offset.x,b.y+offset.y));
   if(phase==='warn'&&(!sc.manual||changed))put(sc,'enemy',pos(a.x+offset.x,a.y+offset.y));return;
 }
 if(id==='pole_reverse'){
   const a=pos(6,4),b=pos(11,6.5);put(sc,'redOld',a);put(sc,'blueOld',b);put(sc,'red',phase==='swap'?b:a);put(sc,'blue',phase==='swap'?a:b);return;
 }
 if(id==='triangle_seam'){set('fixedA',4.5,4);set('fixedB',8,6.8);set('fixedC',10,4);return;}
 if(id==='delta_breaker'){put(sc,'oldCaster',p0);set('red',7.2,2.8);set('blue',9.7,6.7);return;}
 if(id==='monsoon_loom'){
   // One selected wave with a direction captured before the warning. Future waves open separate instances.
   const a=pos(4.5,5.3),b=pos(13.5,5.3);put(sc,'fixedA',a);put(sc,'fixedB',b);return;
 }
 if(id==='grafting_tape'){set('plant',5,5);set('plantB',10,4);sc.fixtureEnded=phase==='vine'&&t+1e-8>=7;return;}
 if(id==='skate_carve'||id==='kiln_run'||id==='path_reel'||id==='path_tithe'){
   const keys=profile.layers.filter(l=>l.kind==='trail'&&l.phase===phase).map(l=>l.path);if(!keys.length)return;
   const frozen=['path','ready','hold'].includes(phase);
   if(sc.manual){
     const ext=(sc.paths[keys[0]]||[]).map(p=>({...p}));if(ext.length===1)ext.length=0;
     const state=g.manualPath||(g.manualPath={phase,anchor:copy(u.caster),points:ext,last:null,length:ext.reduce((v,q,i)=>v+(i&&!q.breakBefore?d(ext[i-1],q):0),0)});
     if(state.phase!==phase){state.phase=phase;state.anchor=copy(u.caster);}
     const now=copy(u.caster),last=state.last||state.anchor,n=d(now,last);
     if(!frozen&&!(id==='path_reel'&&t>2.5)&&state.length<range&&n>.025){
       const br=n>2,a=state.points,mark=p=>({...copy(p),visibleTo:['blue','red'].filter(tm=>!root.GrassVision||root.GrassVision.isVisible({team:tm},{...u.caster,...p},sc.world()))});
       if(!a.length)a.push(mark(last));if(br)a.push({...mark(now),breakBefore:true});else {const used=Math.min(n,range-state.length);a.push(mark(lerp(last,now,used/n)));state.length+=used;}state.last=now;
     }
     const expires=frozen&&(id==='path_reel'?t+1e-8>=3:id==='path_tithe'?t+1e-8>=7:id==='kiln_run'?t+1e-8>=row(skill,2,rank,3):false);
     keys.forEach((key,j)=>emitPath(key,expires||!state.points.length?[]:state.points.map(q=>({...q,y:q.y+(keys.length>1?(j-.5)*.76:0)}))));
     const tail=state.points.at(-1);if(tail){put(sc,'landing',tail);put(sc,'end',tail);}return;
   }
   const start=pos(4.5,5),length=range,curve=id==='skate_carve'?[start,pos(start.x+length*.45,5),advance(pos(start.x+length*.45,5),-.5,length*.55)]:id==='kiln_run'?[start,advance(start,0,length)]:[start,pos(6,3.6),pos(8.1,3.6),pos(9.2,5.5),pos(11.9,5.5)];
   const dist=frozen?length:Math.min(length,(id==='path_reel'?Math.min(t,2.5):t)*(id==='path_reel'?4.8:6));
   if(id==='path_reel'&&phase==='ready'&&t>=3){emitPath('trail',[]);return;}
   const main=atDistance(curve,dist);if(!frozen&&main.length)put(sc,'caster',main.at(-1));
   if(phase==='path'&&main.length)put(sc,'landing',main.at(-1));if(main.length&&id==='path_tithe')put(sc,'end',main.at(-1));
   if((id==='kiln_run'&&phase==='path'&&t+1e-8>=row(skill,2,rank,3))||(id==='path_tithe'&&phase==='hold'&&t+1e-8>=7)){keys.forEach(key=>emitPath(key,[]));return;}
   // Footsteps from a hidden unit cannot be reconstructed for the opponent. Public traversable ice/fire cells are terrain events.
   keys.forEach((key,j)=>{let a=main.map(q=>pos(q.x,q.y+(keys.length>1?(j-.5)*.76:0)));if(id==='path_reel'&&a.length<2)a=[];if(id==='path_reel'||id==='path_tithe')record(key,a);else emitPath(key,a)});return;
 }
 if(id==='quadrant_rotation'){
   const center=pos(9,4.8),start=pos(center.x,center.y-Math.min(range-.4,3.2));
   put(sc,'aim',center);
   if(phase==='warn'){
     if(!sc.manual||!g.dialPlaced)put(sc,'enemy',start);
     g.dialPlaced=true;return;
   }
   if(phase==='rotate'){
    // Capture the occupant at the two-second boundary. Inner disk and exterior are both safe.
    if(changed){const orig=copy(u.enemy),rr=d(orig,center),to=pos(center.x-(orig.y-center.y),center.y+orig.x-center.x);
      const blocked=sc.wall&&sc.units&&typeof root.ArenaFixtures?.walls==='function'&&root.ArenaFixtures.walls(to,to,true);
      g.dial={eligible:rr>2.5+1e-7&&rr<=range+1e-7&&!blocked,rr,orig,to,ang:angle(center,orig)};
      if(g.dial.eligible)put(sc,'enemy',to);
    }
    const m=g.dial;if(!m?.eligible){emitPath('trail',[]);return;}
    if(!sc.manual)put(sc,'enemy',m.to);
    // This arc describes the instantaneous relocation. It does not move the victim through intervening cells.
    const f=clamp(t/.45,0,1),count=Math.max(2,Math.ceil(f*22)),steps=[];
    for(let i=0;i<=count;i++)steps.push(advance(center,m.ang+Math.PI*.5*f*i/count,m.rr));
    emitPath('trail',steps);return;
   }
 }
}
const api={setup,step,specs};if(typeof module==='object'&&module.exports)module.exports=api;else root.FixtureGeometry=api;
})(globalThis);
