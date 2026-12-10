/* Local demonstration host. Engine coordinates and time are in tiles and seconds.
   The rendering/visibility modules are the same as those shipped for game integration. */
(function(global){'use strict';
const W=20,H=10,PI=Math.PI, dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y), cp=p=>({x:p.x,y:p.y}),clamp=(n,a,b)=>Math.max(a,Math.min(b,n)),lerp=(a,b,t)=>a+(b-a)*t;
const BASE={caster:[4.4,5.2],ally:[10,4.3],ally2:[7.4,7.1],enemy:[9.4,5.6],enemy2:[12.2,3.9],enemy3:[14.5,6.4],origin:[4.4,5.2],point:[6.2,5.4],point2:[12.4,4.1],point3:[10,7.3],point4:[8.2,2.8],point5:[14.4,6.4],impact:[9.4,5.6],projectile:[4.4,5.2],projectile2:[8.2,3.5],projectile3:[7,6],trail:[4.4,5.2],trail2:[8,6.3]};
const roleKeys=['caster','ally','ally2','enemy','enemy2','enemy3'];
function unit(role,p){return {id:role,team:role.startsWith('enemy')?'red':'blue',x:p[0],y:p[1],facing:0,hp:1000,alive:true}}
function points(s,t){const arr=s;const n=clamp(t,0,1)*(arr.length-1),i=Math.min(arr.length-2,Math.floor(n)),f=n-i;return {x:lerp(arr[i][0],arr[i+1][0],f),y:lerp(arr[i][1],arr[i+1][1],f)}}
function terrainAt(x,y){x=Math.floor(x);y=Math.floor(y);return (x>=10&&x<=13&&y>=4&&y<=6)||(x>=2&&x<=4&&y>=7&&y<=8)?'grass':'ground'}
function walls(a,b,wall){if(!wall)return false;const dx=b.x-a.x,dy=b.y-a.y;for(let k=0,n=Math.ceil(Math.hypot(dx,dy)*15);k<=n;k++){const t=n?k/n:0,x=Math.floor(a.x+dx*t),y=Math.floor(a.y+dy*t);if(x===8&&y>=3&&y<=6)return true}return false}
function simulator(profile,skills,rank=1,mode='wander'){
 const chain=profile.id==='lamp_contract',scene={profile,rank,mode,t:0,units:{},bindings:{},paths:{},ph:0,wall:false,mirror:false,scans:[],flattened:[],revealList:[],manual:false,pulse:0,blast:null,life:chain?4.85:5,chain:null};
 const u=scene.units,kind=profile.id,road=['hinged_bridge','sluice_bridge'].includes(kind),delivery=['tithe_wisp','escorted_purse'].includes(kind);
 const roles=new Set(['caster',...Object.values(profile.bindings||{}).filter(b=>b.type==='entity'||b.captureFrom).map(b=>b.fixture).filter(k=>roleKeys.includes(k))]);if(!chain)roles.add('enemy');if(road){roles.add('ally');roles.add('ally2');}
 scene.participants=roles;scene.terrainAt=(x,y)=>road&&Math.floor(x)>=5&&Math.floor(x)<10?'water':terrainAt(x,y);
 for(const k of roleKeys)u[k]=unit(k,BASE[k]);
 if(road){Object.assign(u.ally,{x:4.4,y:4.7});Object.assign(u.ally2,{x:10.4,y:5.7});u.caster.waterWalk=kind==='sluice_bridge';}
 if(delivery){const lamp=kind==='tithe_wisp';Object.assign(u.caster,{y:3.3,hp:lamp?61:1000,chips:1});Object.assign(u.ally,{x:u.caster.x+(lamp?6:4),y:3.3,hp:lamp?800:750});Object.assign(u.enemy,{x:12,y:8});}
 if(kind==='edit_deadline')Object.assign(u.enemy2,{x:11.5,y:5.5}); // One unobservable enemy at cast.
 if(chain){if(mode==='cover'){u.ally.x=8.9;u.ally.y=5.2;}else if(mode==='grasslab'){u.ally.x=11.5;u.ally.y=5.5;}}
 const castSkill=skills[profile.id],sk=castSkill;
 if(chain)scene.chain=TeamActions.startChain({caster:u.caster,ally:u.ally,range:sk.area.values[rank-1],budget:sk.stats[0].values[rank-1]});
 for(const [key,b] of Object.entries(profile.bindings||{})){
   const f=b.fixture||'point',p=BASE[f]||BASE.point;
   if(b.type==='entity'){const id=roleKeys.includes(f)?f:'enemy';scene.bindings[key]={actor:id};}
   else if(b.type==='object'||b.type==='projectile'){const id='obj_'+key;u[id]={id,team:'blue',x:p[0],y:p[1],facing:0,hp:1,alive:true,worldObject:true,fixture:f};scene.bindings[key]={actor:id};}
   else if(b.type==='trajectory'){scene.paths[key]=[];scene.bindings[key]={path:key};}
   else scene.bindings[key]={point:roleKeys.includes(f)?cp(u[f]):{x:p[0],y:p[1]}};
 }
 scene.initial={};for(const [k,v] of Object.entries(u))scene.initial[k]=cp(v);
 scene.phase=()=>scene.delivery?(scene.delivery.outcome==='delivered'?'heal':scene.delivery.outcome==='flying'?'travel':'ended'):profile.phases?.[scene.ph]?.id;
 scene.world=()=>({time:scene.t,terrainAt:scene.terrainAt,flattened:scene.flattened,reveals:scene.revealList,hasSight:(v,a)=>[...roles].some(k=>u[k].team===v.team&&u[k].alive&&!walls(u[k],a,scene.wall))||(v.team==='red'&&![...roles].some(k=>u[k].team==='red')&&!walls(scene.windPos,a,scene.wall))});
 scene.visible=(team,id)=>{const a=u[id];return !!a&&(a.worldObject?true:GrassVision.isVisible({id:'observer-'+team,team},a,scene.world()))};
 scene.mirrorPos={id:'red-mirror',team:'red',x:15.5,y:5.4};scene.windPos={id:'red-sand',team:'red',x:15.5,y:5.4};
 scene.setMode=m=>{scene.mode=m;scene.manual=m==='free'||m==='grasslab'};
 scene.setMode(mode);
 scene.setPhase=(index)=>{scene.ph=clamp(index,0,(profile.phases||[]).length-1);if(scene.geomReady)FixtureGeometry.step(scene,profile,sk,0);if(delivery&&index===1&&scene.delivery?.outcome==='flying')for(let i=0;i<=200&&scene.delivery.outcome==='flying';i++)scene.tick(.02);};
 scene.sand=()=>{const c=GrassVision.gustCells({source:scene.windPos,angle:PI,rank:scene.rank,time:scene.t,terrainAt,clearLine:(a,b)=>!walls(a,b,scene.wall)});scene.flattened.push(...c);scene.sandAt=scene.t;return c};
 scene.blind=p=>{
   if(!p||!Number.isFinite(p.x)||!Number.isFinite(p.y))return 0;scene.blast={...cp(p),time:scene.t};
   if(kind==='tithe_wisp'&&scene.delivery?.outcome==='flying'){const lamp=u[scene.bindings.chaseAlly.actor];if(dist(p,lamp)<=.75&&!walls(scene.windPos,lamp,scene.wall))scene.stopDelivery('intercepted');}
   let hits=0;for(const k of roles){const a=u[k];if(a.team!=='blue'||!GrassVision.canBlindHit(a)||dist(p,a)>.75||walls(scene.windPos,a,scene.wall))continue;
    if(scene.chain?.active&&scene.chain.ids.includes(k)){const b=u[scene.chain.ids.find(id=>id!==k)],r=TeamActions.share({hit:a.hp,partner:b.hp,incoming:100,shield:a.shield||0,chain:scene.chain,receiverId:k,partnerId:b.id});a.hp=r.receiverHp;a.shield=r.shieldLeft;b.hp=r.otherHp;b.alive=b.hp>0;scene.chain=r.nextChain;if(r.otherLoss)scene.lastTransfer={time:scene.t,from:k,amount:r.otherLoss};}
    else a.hp=Math.max(0,a.hp-100);a.alive=a.hp>0;hits++;
   }scene.updateChain(0);return hits;};
 scene.roadPass=(a,p)=>{if(!road||scene.terrainAt(p.x,p.y)!=='water'||a.waterWalk)return true;const b=scene.road;return !!(b?.active&&a.team==='blue'&&p.x>=b.from.x-.01&&p.x<=b.to.x+.01&&Math.abs(p.y-b.from.y)<=1);};
 const pass=(a,p)=>{if(walls(a,p,scene.wall))return false;if(!road)return true;const n=Math.max(1,Math.ceil(dist(a,p)*8));for(let i=1;i<=n;i++)if(!scene.roadPass(a,{x:lerp(a.x,p.x,i/n),y:lerp(a.y,p.y,i/n)}))return false;return true;};
 const noteEntry=(a,p)=>{if(road&&scene.terrainAt(a.x,a.y)!=='water'&&scene.terrainAt(p.x,p.y)==='water')a.entryBank=a.x<5?'left':'right';};
 scene.move=(id,x,y)=>{const a=u[id];if(!a||!a.alive||!Number.isFinite(x)||!Number.isFinite(y))return;const nx=clamp(x,.6,W-.6),ny=clamp(y,.6,H-.6);if(!pass(a,{x:nx,y:ny}))return;noteEntry(a,{x:nx,y:ny});scene.manual=true;if(scene.geomReady)FixtureGeometry.step(scene,profile,sk,0);a.facing=Math.atan2(ny-a.y,nx-a.x);a.x=nx;a.y=ny;scene.updateChain(0);if(scene.geomReady)FixtureGeometry.step(scene,profile,sk,0);};
 scene.updateChain=(dt)=>{if(scene.chain?.active)scene.chain=TeamActions.advanceChain(scene.chain,{dt,distance:dist(u.caster,u.ally),wall:walls(u.caster,u.ally,scene.wall),bothAlive:u.caster.alive&&u.ally.alive});};
 if(delivery){const lamp=kind==='tithe_wisp',a=u.caster,b=u.ally,spent=lamp?Math.max(0,Math.min(a.hp-1,sk.stats[1].values[rank-1])):1,obj=u[scene.bindings.chaseAlly.actor];Object.assign(obj,cp(a));a.hp-=lamp?spent:0;a.chips-=lamp?0:1;
   scene.delivery={outcome:'flying',paid:spent,healed:0,started:scene.t,ttl:lamp?2:4,speed:lamp?12:8};
   scene.stopDelivery=why=>{const r=scene.delivery;if(r.outcome!=='flying')return;r.outcome=why;r.ended=scene.t;obj.alive=false;obj.hp=0;if(why==='delivered'){const want=lamp?Math.floor(sk.stats[0].values[rank-1]*spent/sk.stats[1].values[rank-1]):sk.stats[0].values[rank-1];r.healed=Math.min(want,1000-b.hp);b.hp+=r.healed;if(!lamp)a.chips+=2;}};
   function nextWalk(p,to){if(!walls(p,to,scene.wall))return to;
     // This fixture map has a single four-cell vertical wall. Route around its nearer free end.
     const side=p.x<8?7.6:9.4,other=side===7.6?9.4:7.6;
     const routes=[2.6,7.4].map(y=>[{x:side,y},{x:other,y},to]);
     const valid=routes.map(r=>{while(r.length>1&&!walls(p,r[1],scene.wall))r.shift();const q=[p,...r];return {r,ok:q.every((v,i)=>!i||!walls(q[i-1],v,scene.wall)),len:q.reduce((n,v,i)=>n+(i?dist(v,q[i-1]):0),0)}}).filter(v=>v.ok).sort((a,b)=>a.len-b.len);
     return valid[0]?.r[0]||null;
   }
   scene.advanceDelivery=dt=>{const r=scene.delivery;if(r.outcome!=='flying')return;if(!b.alive||b.hp<=0){scene.stopDelivery('target_lost');return;}if(obj.alive===false){scene.stopDelivery('intercepted');return;}
     const left=Math.max(0,r.ttl-(scene.t-dt-r.started)),dest=lamp?b:nextWalk(obj,b),move=r.speed*Math.min(dt,left);
     if(dest){const len=dist(obj,dest),f=len?Math.min(1,move/len):1,n={x:lerp(obj.x,dest.x,f),y:lerp(obj.y,dest.y,f)};
       if(walls(obj,n,scene.wall)){scene.stopDelivery('wall');return;}if(len>.0001)obj.facing=Math.atan2(dest.y-obj.y,dest.x-obj.x);Object.assign(obj,n);
       if(!lamp&&[...roles].some(k=>u[k].team==='red'&&u[k].alive&&dist(u[k],obj)<=.45)){scene.stopDelivery('intercepted');return;}
       if(dist(obj,b)<1e-6){scene.stopDelivery('delivered');return;}
     }if(scene.t-r.started+1e-8>=r.ttl)scene.stopDelivery('expired');
   };
 }
 scene.tick=dt=>{
   if(dt<=0)return;const steps=Math.ceil(dt/(1/50));for(let step=0;step<steps;step++){const delta=dt/steps;scene.t+=delta;const t=scene.t,f=Math.min(t/3.8,1);
   if(!scene.manual){for(const k of roleKeys){const a=u[k],initial=scene.initial[k];let pos;
    if(road&&['ally','ally2'].includes(k))pos={x:initial.x+(k==='ally'?1:-1)*Math.min(6,t*4),y:initial.y};
    else if(road&&k==='caster')pos=initial;
    else if(k==='caster'&&chain)pos=points(scene.mode==='range'?[[initial.x,initial.y],[2.8,5.2],[1.6,5.4]]:scene.mode==='cover'?[[initial.x,initial.y],[5.5,6.3],[6.2,5.4],[5.3,4]]:[[initial.x,initial.y],[5.9,3.6],[7.2,4.2],[6.3,6.0],[5.3,6.4]],f);
    else if(k==='ally'&&chain)pos=points(scene.mode==='range'?[[initial.x,initial.y],[13.8,4.9],[17.4,5.4]]:scene.mode==='cover'?[[initial.x,initial.y],[10.6,5.1],[12.4,5.7],[14.4,5.2]]:[[initial.x,initial.y],[10.2,6.1],[9.3,6.8],[6.4,6.1],[8.7,3.6]],f);
    else{const i=roleKeys.indexOf(k),dir=i%2?-1:1;pos={x:initial.x+Math.sin(t*.98+i*.3)*dir*(k==='enemy'?1.75:1.1)-Math.sin(i*.3)*dir*(k==='enemy'?1.75:1.1),y:initial.y+(Math.cos(t*.96+i*.5)-Math.cos(i*.5))*.96};}
    if(pass(a,pos)){noteEntry(a,pos);if(dist(a,pos)>.001)a.facing=Math.atan2(pos.y-a.y,pos.x-a.x);Object.assign(a,pos);}
   }}
   if(scene.mirror&&scene.t-scene.lastPulse>=1-1e-7&&scene.t-scene.mirrorAt<=7.00001){scene.lastPulse+=1;scene.pulse=scene.t;
    scene.revealList.push(...GrassVision.mirrorPulse({source:scene.mirrorPos,angle:PI,rank:scene.rank,units:Object.values(u).filter(a=>!a.worldObject),time:scene.t,clearLine:(a,b)=>!walls(a,b,scene.wall)}));}
   for(const [key,b] of Object.entries(profile.bindings||{})){const bind=scene.bindings[key];if(b.type==='projectile'&&!delivery){
    const a=u[bind.actor],trg=scene.bindings[b.target],g=trg?(trg.point||u[trg.actor]):null,initial=scene.initial[bind.actor];if(g){const d=dist(a,g),inc=delta*(profile.id==='tithe_wisp'?12:6);
      if(d>.001){a.facing=Math.atan2(g.y-a.y,g.x-a.x);if(!a.arrived){a.x+=(g.x-a.x)*Math.min(1,inc/d);a.y+=(g.y-a.y)*Math.min(1,inc/d);if(d<=inc)a.arrived=true;}}}
    else{const target=BASE.impact;const n=clamp(scene.t/1.2,0,1);a.facing=Math.atan2(target[1]-initial.y,target[0]-initial.x);a.x=lerp(initial.x,target[0],n);a.y=lerp(initial.y,target[1],n);}}
    if(b.type==='trajectory'&&!road&&!['skate_carve','kiln_run','path_reel','path_tithe','quadrant_rotation'].includes(kind)){if(kind==='mourning_ribbon'&&t>3)continue;const a=u[b.fixture==='trail2'?'ally':'caster'],path=scene.paths[key];if(!path.length||dist(path.at(-1),a)>.15){path.push({...cp(a),...(kind==='mourning_ribbon'?{until:scene.t+3}:{}),visibleTo:['blue','red'].filter(f=>scene.visible(f,a.id))});if(path.length>160)path.shift();}}
   }
   if(delivery)scene.advanceDelivery(delta);FixtureGeometry.step(scene,profile,sk,delta);scene.updateChain(delta);
   }}
 scene.setMirror=on=>{scene.mirror=on;scene.lastPulse=scene.t;scene.mirrorAt=scene.t;if(!on)scene.pulse=-100;};
 scene.setMirror(false);
 scene.frame=(team)=>{const visibility=(id,actor)=>scene.visible(team,id);
   if(scene.fixtureEnded||delivery&&scene.delivery.outcome==='delivered'&&scene.t-scene.delivery.ended>.55)return [];
   const transfer=scene.lastTransfer&&{from:scene.lastTransfer.from,progress:(scene.t-scene.lastTransfer.time)/.4};
   return PixelFX.frame(profile,{transfer,active:chain?!!scene.chain?.active:true,phase:scene.phase(),actors:u,bindings:scene.bindings,paths:scene.paths,elapsed:scene.t,visibility,chain:scene.chain,rank:scene.rank,viewerTeam:team});};
 for(const [key,b] of Object.entries(profile.bindings||{})){
  if(b.type==='snapshot'&&b.captureFrom){const source=scene.bindings[b.captureFrom];const a=source?.actor?u[source.actor]:u[b.fixture];if(a&&!a.worldObject){
   if(b.requires_at_capture==='visible_and_targetable'&&!GrassVision.canSelect({team:'blue'},a,scene.world()))delete scene.bindings[key];
   else if(!b.public_after_creation&&scene.bindings[key]){scene.bindings[key].visibleTo=['blue','red'].filter(team=>scene.visible(team,a.id));}
  }}
 }
 FixtureGeometry.setup(scene,profile,sk);scene.geomReady=true;FixtureGeometry.step(scene,profile,sk,0);
 if(['orchard_succession','sifting_gale','mirror_elbow','indicator_strip'].includes(kind)){
  const specials=global.GrassScenarios||(typeof require==='function'&&require('./grass-scenarios.js'));
  if(specials)specials.attach(scene,profile,sk,{vision:GrassVision,fx:PixelFX,walls});
 }
 if(kind==='quarry_split'){const q=global.QuarryFX||(typeof require==='function'&&require('./quarry.js'));if(q)q.attach(scene,profile,sk,{walls});}
 return scene;
}
const api={simulator,terrainAt,walls,BASE,W,H};if(typeof module==='object'&&module.exports)module.exports=api;else global.ArenaFixtures=api;
})(globalThis)
