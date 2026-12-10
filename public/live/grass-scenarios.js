// Event-driven demonstrations for four vision skills. Positions are in tiles; time in seconds.
// The host remains the authority for ordinary movement, damage, and team line of sight.
(function(root){'use strict';
const ids=['orchard_succession','indicator_strip','sifting_gale','mirror_elbow'],E=1e-8;
const pt=(x,y)=>({x,y}),pos=u=>pt(u.x,u.y),dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y),live=u=>u&&u.alive!==false&&u.hp>0;
function attach(sc,profile,sk,{vision:V,fx:FX,walls}){
 const id=profile.id;if(!ids.includes(id)||sc.grassCase)return;
 const u=sc.units,tier=sc.rank-1,clear=(a,b)=>!walls(a,b,sc.wall),roles=sc.participants;
 const moveTo=(k,x,y)=>Object.assign(u[k],{x,y}),obj=k=>u[sc.bindings[k].actor];
 const g=sc.grassCase={castAt:.4,openAt:.6,interactAt:1.05,used:new Set(),canopy:{},crossed:[],seen:[],flattened:[],hit:new Set(),pulses:0,lastPulse:-50,prev:{},plants:[]};
 const exposed=(k,team)=>sc.visible(team,k),dir=pt(1,0),start=pt(6.2,5.45),target=pt(11.5,5.45);
 const sampleTerrain=(x,y)=>sc.terrainAt(x,y);
 const enemies=()=>[...roles].map(k=>u[k]).filter(v=>v.team==='red'&&live(v));
 function stopAtWall(a,b){if(clear(a,b))return pos(b);let lo=0,hi=1;for(let i=0;i<24;i++){const m=(lo+hi)/2,p=pt(a.x+(b.x-a.x)*m,a.y+(b.y-a.y)*m);if(clear(a,p))lo=m;else hi=m;}
  return pt(a.x+(b.x-a.x)*lo,a.y+(b.y-a.y)*lo);}
 moveTo('caster',4.5,5.45);moveTo('enemy',target.x,target.y);roles.add('enemy');
 if(id==='orchard_succession'){
  roles.add('ally');roles.add('ally2');const plant=obj('plant');Object.assign(plant,{x:6.2,y:4.2});g.plants=[plant];
  const b={id:'demo_second_plant',x:6.3,y:7,team:'blue',alive:true,hp:1,worldObject:true};u[b.id]=b;g.plants.push(b);
  moveTo('ally',6.55,4.2);moveTo('ally2',6.7,7.1);moveTo('enemy',13.5,3.1);
  g.until=g.openAt+sk.stats[1].values[tier];
 }else if(id==='mirror_elbow'){
  const post=obj('postA');Object.assign(post,{x:start.x,y:start.y});sc.bindings.facingPoint={point:pt(start.x+1,start.y)};
 }else if(id==='indicator_strip'){
  moveTo('enemy',11.5,4.35);Object.assign(sc.bindings.fixedA,{point:pos(start)});g.lineMax=pt(start.x+sk.area.values[tier],start.y);sc.bindings.fixedB={point:pos(g.lineMax)};
 }else{
  roles.add('ally');moveTo('ally',11.4,6.2);moveTo('caster',5.8,5.4);Object.assign(sc.bindings.origin,{point:pos(u.caster)});sc.bindings.facingPoint={point:pt(u.caster.x+1,u.caster.y)};
 }
 for(const k of roles){sc.initial[k]=pos(u[k]);g.prev[k]=pos(u[k]);}
 function canopy(k,want=false,flags={}){
   if(id!=='orchard_succession'||!['ally','ally2'].includes(k)||!live(u[k]))return false;
   const a=u[k],old=g.canopy[k]||{},radius=sk.stats[0].values[tier];
   const chosen=old.plant||g.plants.filter(live).find(p=>dist(p,a)<=radius+E);
   const active=V.canopyStep(old,{time:sc.t,until:g.until,interacted:want,inRadius:!!chosen&&dist(chosen,a)<=radius+E&&sc.t+E>=g.openAt,
     plantAlive:live(chosen),enemyDistance:Math.min(Infinity,...enemies().map(e=>dist(e,a))),enemyHeroDamaged:old.hp!=null&&a.hp<old.hp,...flags});
   g.canopy[k]={...active,hp:a.hp,plant:active.consumed?chosen:null};a.canopyHidden=active.active;return active.active;
 }
 g.interact=k=>canopy(k,true);g.breakCover=(k,reason)=>canopy(k,false,{[({attack:'attacked',cast:'cast',damage:'enemyHeroDamaged'})[reason]||'attacked']:true});
 function update(){
  const t=sc.t;
  if(id==='orchard_succession'){
   for(const k of ['ally','ally2']){const want=!g.used.has(k)&&t+E>=g.interactAt;if(want)g.used.add(k);canopy(k,want);}
  }else if(id==='indicator_strip'){
   const a=sc.bindings.fixedA.point;
   if(!g.initialTip)g.initialTip=stopAtWall(a,g.lineMax);sc.bindings.fixedB.point=stopAtWall(a,g.initialTip);
   for(const en of enemies()){const prev=g.prev[en.id]||pos(en),curr=pos(en),r=V.stripCross({source:u.caster,unit:en,prev,next:curr,a,b:sc.bindings.fixedB.point,time:t,placedAt:0,crossed:g.crossed,rank:sc.rank,clearLine:clear,hasGreen:!!en.hasGreen});
    if(r){sc.revealList.push(r.reveal);g.seen.push(r.reveal);g.crossed=r.crossed;en.slowUntil=r.slowUntil;if(r.consumeGreen)en.hasGreen=false;}g.prev[en.id]=curr;}
  }else if(id==='mirror_elbow'){
    const m=obj('postA');while(g.pulses<7&&t+E>=g.pulses+1){const time=++g.pulses;if(!live(m))continue;g.lastPulse=time;
      const result=V.mirrorPulse({source:m,angle:0,rank:sc.rank,time,units:enemies(),clearLine:clear});sc.revealList.push(...result);g.seen.push(...result);}
  }else if(!g.didCast&&t+E>=g.castAt){
    g.didCast=true;const src=sc.bindings.origin.point;g.flattened=V.gustCells({source:src,angle:0,rank:sc.rank,time:g.castAt,terrainAt:sampleTerrain,clearLine:clear});sc.flattened.push(...g.flattened);
    for(const en of enemies())if(V.inFan(src,en,0,sk.area.values[tier],Math.PI/3)&&clear(src,en)){g.hit.add(en.id);en.hp=Math.max(0,en.hp-sk.stats[0].values[tier]);en.alive=en.hp>0;en.slowUntil=g.castAt+3;}
  }
 }
 function sampleMovement(t){if(id==='indicator_strip'){const a=u.enemy,y=4.35+Math.min(1,Math.max(0,t/1.65))*1.8,q=pt(11.5,y);if(clear(a,q))Object.assign(a,q);}}
 const tick=sc.tick,move=sc.move,blind=sc.blind;
 sc.tick=function(dt){if(!Number.isFinite(dt)||dt<=0)return;const n=Math.ceil(dt/.02);
  for(let i=0;i<n;i++){const amount=dt/n,manual=sc.manual;if(!manual)sampleMovement(sc.t+amount);sc.manual=true;try{tick(amount);}finally{sc.manual=manual;}update();}
 };
 sc.move=function(...args){const ret=move(...args);update();return ret;};
 sc.blind=function(p){const ret=blind(p);update();return ret;};
 function draw(ph,team,over={}){
  return FX.frame(profile,{phase:ph,actors:u,bindings:{...sc.bindings,...over},elapsed:sc.t,rank:sc.rank,viewerTeam:team,visibility:k=>exposed(k,team)});
 }
 function clipSector(commands,src,angle){return commands.map(c=>{if(c.kind!=='sector'||c.type!=='path')return c;
   // Sample the actual fan angles to preserve solid-wall silhouettes even when one output edge spans a tile.
   const n=96,r=sk.area.values[tier],p=[pos(src)];for(let i=0;i<=n;i++){const a=-angle/2+angle*i/n;p.push(stopAtWall(src,pt(src.x+r*Math.cos(a),src.y+r*Math.sin(a))));}p.push(pos(src));return {...c,points:p};
 });}
 sc.frame=function(team){
  const t=sc.t,ph=sc.phase();let out=[];
  if(id==='orchard_succession'){
   if(t+E<g.openAt||t>=g.until)return [];
   for(const p of g.plants.filter(live))out.push(...draw('canopy',team,{plant:{actor:p.id}}));
   if(ph==='hide')for(const k of ['ally','ally2'])if(u[k].canopyHidden&&exposed(k,team))out.push(...draw('hide',team,{ally:{actor:k}}));return out;
  }
  if(id==='indicator_strip'){
   // A wall newly inserted across a previously placed strip clips its reach immediately.
   if(t<5){const a=sc.bindings.fixedA.point,b=stopAtWall(a,g.initialTip||g.lineMax);out=draw('strip',team,{fixedB:{point:b}});}
  }else if(id==='mirror_elbow'){
   if(t<=7+.20&&live(obj('postA'))){const base=draw('scan',team);out=t-g.lastPulse>=-E&&t-g.lastPulse<.20?clipSector(base,obj('postA'),Math.PI/2):base.filter(c=>c.kind==='sprite');}
  }else{
   if(ph==='fan'&&t+E>=g.castAt&&t<g.castAt+.35)return clipSector(draw('fan',team),sc.bindings.origin.point,Math.PI*2/3);
   if(ph==='grass')for(const r of g.flattened){if(t+E>=r.from&&t<r.until)out.push(...draw('grass',team,{hit:{point:pt(r.x+.5,r.y+.5)}}));}
   if(ph==='slow')for(const k of g.hit)if(live(u[k])&&t<u[k].slowUntil)out.push(...draw('slow',team,{enemy:{actor:k}}));return out;
  }
  if(ph==='seen'&&team==='blue'){const shown=new Set(g.seen.filter(r=>r.from<=t+E&&t<r.until).map(r=>r.targetId));
   for(const k of shown)if(live(u[k])&&exposed(k,team))out.push(...draw('seen',team,{enemy:{actor:k}}));}
  return out;
 };
 g.help=team=>{
   if(id==='orchard_succession')return '起手后 0.6 秒张幕，两名队友在 1.05 秒各尝试互动一次。可拖出幕再回去，或从红方盲打。';
   if(id==='indicator_strip')return '试纸留在原地 5 秒。演练中一名红方角色走过纸线，蓝方能看见第一次跨线的人 3 秒。';
   if(id==='sifting_gale')return '蓝方朝右扫草。扫中的草格只压平 2 秒，双方站在其中都会失去草丛遮蔽。';
   return '蓝方的镜子朝右，第 1 至第 7 秒各扫描一次。切到「已显形」可检查蓝方实际看见的目标。';
 };
 return g;
}
const api={attach,ids};if(typeof module==='object'&&module.exports)module.exports=api;else root.GrassScenarios=api;
})(globalThis);
