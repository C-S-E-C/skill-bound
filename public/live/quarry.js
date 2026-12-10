// Ground fissure geometry in tile coordinates. render() accepts the two world points
// from the combat engine. Its visual variation is deterministic for a given cast.
(function(root){'use strict';
const E=1e-7,OPEN=.8,END=4.8,FLASH=.50;
const pt=(x,y)=>({x,y}),cp=p=>pt(p.x,p.y),valid=p=>p&&Number.isFinite(p.x)&&Number.isFinite(p.y),dist=(a,b)=>Math.hypot(b.x-a.x,b.y-a.y),mix=(a,b,t)=>pt(a.x+(b.x-a.x)*t,a.y+(b.y-a.y)*t),clamp=(n,l,h)=>Math.max(l,Math.min(h,n)),step=(a,b,t)=>clamp((t-a)/(b-a),0,1);
function basis(a,b){const d=dist(a,b);if(d<E)return null;const x=(b.x-a.x)/d,y=(b.y-a.y)/d;
return {d,at:(s,n)=>pt(a.x+x*s-y*n,a.y+y*s+x*n),along:p=>(p.x-a.x)*x+(p.y-a.y)*y,normal:p=>(p.x-a.x)*-y+(p.y-a.y)*x};}
function render(base,a,b,phase,time=0,phaseAge){
 if(!valid(a))return [];const out=[];const t=Number.isFinite(time)?Math.max(0,time):0,add=(points,col,w,part,fill=false)=>{if(points.length>1)out.push({...base,type:'path',points,tint:col,width:w,part,...(fill?{fillAlpha:1}:{})})},poly=(ps,col,part)=>add([...ps,ps[0]],col,.035,part,true);
 if(phase==='cross'){
   const u=clamp((Number.isFinite(phaseAge)?phaseAge:0)/FLASH,0,1);if(u>=1)return out;
   for(let i=0;i<8;i++){const angle=(i+.16)*Math.PI/4,dx=Math.cos(angle),dy=Math.sin(angle)*.8,start=.10+u*.49,tip=.56+u*.41,sw=(1-u)*.08+.02;
    const p=pt(a.x+dx*start,a.y+dy*start),q=pt(a.x+dx*tip,a.y+dy*tip),m=mix(p,q,.55);poly([p,pt(m.x-dy*sw,m.y+dx*sw),q,pt(m.x+dy*sw,m.y-dx*sw)],i%2?'#fff0bb':'#ffab69','cross-burst');}return out;
 }
 if(!valid(b))return [];const line=basis(a,b);if(!line)return [];const {d,at}=line;
 if(phase==='warn'){
   const age=Number.isFinite(phaseAge)?phaseAge:t;
   add([a,b],'#8e724d',.11,'warn-base');
   const n=Math.max(1,Math.ceil(d/.75));for(let j=0;j<n;j++){const x=j*d/n;
    add([at(x,0),at(Math.min(d,x+.37),0)],Math.floor(age*6+j)%3?'#ffda8e':'#fff7cb',.075,'warn-dash');}
   for(const s of [0,d]){const sign=s===0?1:-1,w=Math.min(.32,d*.23);
    add([at(s+sign*w,-.25),at(s,0),at(s+sign*w,.25)],'#fff1bf',.09,'tip');}
   return out;
 }
 if(phase!=='rift')return out;
 const age=Math.max(0,Number.isFinite(phaseAge)?phaseAge:t-OPEN),stretch=Math.min(1,age/.24),n=Math.max(4,Math.ceil(d/.41)),cells=[];
 // Near and far lip follow the same knots. A varying mouth width and loose
 // slivers give the fixed ground cut a readable silhouette even on grass.
 const frac=n=>n-Math.floor(n),rand=(k,s)=>frac(Math.sin(k*93.73+35.69*s)*43758.545);
 for(let i=0;i<=n;i++){const u=i/n,s=d*u,taper=Math.min(1,s/.80,(d-s)/.86),enlarge=.35+.65*clamp((stretch-u)*5+1,0,1);
  const z=(rand(i,2)-.5)*.23*taper,h=(.08+.15*rand(i,3)+.055*Math.sin(u*Math.PI))*taper*enlarge;
  cells.push({s,z,h,near:at(s,z+h),far:at(s,z-h),nTop:at(s,z+h+(i===0||i===n?0:.12+.14*rand(i,7))),fTop:at(s,z-h-(i===0||i===n?0:.14+.21*rand(i,9)))});
 }
 // Branches fork away from the centre and taper back to undisturbed terrain.
 for(let i=2;i<n-1;i+=3){const k=cells[i],sign=(Math.floor(i/3)%2)?-1:1,len=Math.min(d-k.s,.28+.76*rand(i,11));
  const pts=[at(k.s,k.z),at(k.s+.16*len,k.z+sign*.28),at(k.s+len*.52,k.z+sign*.39),at(k.s+len*.65,k.z+sign*.60),at(k.s+len,k.z+sign*(.59+.16*rand(i,17)))];
  add(pts,'#25282a',.12,'branch');add(pts.slice(1,3).map(p=>pt(p.x,p.y-.075)),'#d6b387',.06,'branch-lip');
  if(i%2===0)add([pts[2],at(k.s+len*.24,k.z+sign*.56),at(k.s+len*.27,k.z+sign*.71)],'#41434a',.055,'branch-fork');}
 // Opaque chasm followed by the raised near and far stone lips.
 poly([...cells.map(v=>v.far),...cells.slice().reverse().map(v=>v.near)],'#191c24','rift-mouth');
 poly([...cells.map(k=>k.far),...cells.slice().reverse().map(k=>k.fTop)],'#b39875','far-bank');
 poly([...cells.map(k=>k.near),...cells.slice().reverse().map(k=>k.nTop)],'#87705c','near-bank');
 for(let i=1;i<n-1;i+=3){const k=cells[i],j=cells[i+1],m=cells[i+2];poly([k.fTop,j.fTop,m.far,k.far],i%2?'#c7a77d':'#a48a6b','far-facet');}
 for(let i=1;i<n-1;i+=3){const k=cells[i],j=cells[i+1];add([k.fTop,j.fTop],'#f6d49e',.085,'lit-edge');if(i%2===1)add([k.near,j.near],'#b69270',.055,'near-edge');}
 // Pale rubble hops once as the fissure tears open, then rests in place.
 for(let i=2;i<n-1;i+=4){const k=cells[i],sign=i%3===0?1:-1,u=clamp((age-(k.s/d)*.24)/.46,0,1),n=k.z+sign*(k.h+.30+.16*rand(i,23)+.29*Math.sin(Math.PI*u)),s=k.s,w=.130+.045*rand(i,25);
   poly([at(s-w,n),at(s-.03,n-w*.77),at(s+w,n-w*.30),at(s+w*.67,n+w*.64),at(s-w*.62,n+w*.55)],i%3?'#bba080':'#d7bc96','rubble');}
 return out;
}
function limitAtWall(a,b,walls){if(!walls||!walls(a,b))return cp(b);let lo=0,hi=1;for(let i=0;i<36;i++){const f=(lo+hi)/2;if(walls(a,mix(a,b,f)))hi=f;else lo=f;}return mix(a,b,lo);}
const side=v=>v>E?1:v<-E?-1:0;
// Per-target contact state remembers which bank a character came from when
// they pause on, or walk along, the line. Going around an end clears contact.
function crossed(a,b,from,to,memo={}){
 const basisVal=basis(a,b);if(!basisVal||!valid(from)||!valid(to))return null;
 const l=basisVal,n0=l.normal(from),n1=l.normal(to),s0=side(n0),s1=side(n1),inSpan=p=>{const n=l.along(p);return n>E&&n<l.d-E;};
 const prev=memo.side||s0;
 if(!s1){
   if(!inSpan(to)){memo.side=0;memo.touch=null;return null;}
   if(s0){memo.side=s0;memo.touch=cp(to);}else if(memo.side){memo.touch=cp(to);}return null;
 }
 let cross=null;
 if(s0&&s0!==s1){const f=n0/(n0-n1),p=mix(from,to,f);if(inSpan(p))cross={point:p,f};}
 else if(!s0&&prev&&prev!==s1&&memo.touch&&inSpan(from)){cross={point:cp(from),f:0};}
 memo.side=s1;memo.touch=null;return cross;
}
function attach(sc,profile,sk,{walls}){
 if(!sc||profile.id!=='quarry_split'||sc.quarryCase)return;
 const caster=sc.units.caster,enemy=sc.units.enemy,tier=sc.rank-1,origin=pt(2.85,5.3),max=pt(origin.x+sk.area.values[tier],origin.y),dmg=sk.stats[0].values[tier];
 Object.assign(caster,origin,{facing:0});Object.assign(enemy,{x:9.35,y:3.6,facing:Math.PI/2});
 sc.participants.add('enemy');sc.initial.caster=cp(caster);sc.initial.enemy=cp(enemy);
 const records=new Map(),hits=[],paid=new Set(),q=sc.quarryCase={origin:cp(origin),end:cp(max),paid,hits,damage:dmg};
 const clip=()=>{q.end=limitAtWall(q.origin,q.end,(a,b)=>walls(a,b,sc.wall));sc.bindings.fixedA={point:cp(q.origin)};sc.bindings.fixedB={point:cp(q.end)};};
 let wall=sc.wall;Object.defineProperty(sc,'wall',{enumerable:true,configurable:true,get:()=>wall,set:v=>{wall=!!v;if(wall)clip();}});clip();
 const latest=()=>hits.at(-1),activeHit=()=>latest()&&sc.t-latest().time<FLASH-E;
 function phase(team){if(sc.t+E<OPEN)return 'warn';if(sc.t+E>=END)return 'ended';const h=latest();return activeHit()&&(!team||(h.visibleTo.includes(team)&&sc.visible(team,h.id)))?'cross':'rift';}
 sc.phase=()=>phase();q.phase=team=>phase(team);
 function base(p){const layer=profile.layers.findIndex(l=>l.phase===p);return {layer,kind:profile.layers[layer].kind,skill:profile.id,element:profile.element,rank:sc.rank};}
 sc.frame=team=>{const p=phase(team);if(p==='ended')return [];if(p==='warn')return render(base(p),q.origin,q.end,p,sc.t,sc.t);let out=render(base('rift'),q.origin,q.end,'rift',sc.t,sc.t-OPEN);
  for(const h of hits)if(sc.t+E>=h.time&&sc.t-h.time<FLASH-E&&h.visibleTo.includes(team)&&sc.visible(team,h.id))out.push(...render(base('cross'),h.point,null,'cross',sc.t,sc.t-h.time));return out;};
 const atEnemy=t=>{const y=3.6+3.4*step(1,2.6,t)-3.4*step(3.02,4.42,t);return pt(9.35,y);};
 function remember(){const sample={};for(const id of sc.participants){const u=sc.units[id];if(u&&u.team!==caster.team&&u.alive!==false&&u.hp>0)sample[id]=cp(u);}return sample;}
 function settle(before,t0,t1){if(t1+E<OPEN||t0>=END-E)return;
  for(const [id,p0] of Object.entries(before)){const u=sc.units[id];if(!u||u.hp<=0||paid.has(id))continue;
   const duration=t1-t0,start=Math.max(OPEN,t0),end=Math.min(END,t1),p1=cp(u);
   const p=duration>E?mix(p0,p1,clamp((start-t0)/duration,0,1)):p0,v=duration>E?mix(p0,p1,clamp((end-t0)/duration,0,1)):p1;
   let memo=records.get(id);if(!memo){memo={};records.set(id,memo);}
   const cross=crossed(q.origin,q.end,p,v,memo);if(!cross)continue;const hitTime=start+(end-start)*cross.f;if(hitTime>=END-E)continue;
   const vision=root.GrassVision||(typeof require==='function'?require('./visibility.js'):null),visibleTo=['blue','red'].filter(team=>vision?vision.isVisible({team},{...u,...cross.point},sc.world()):sc.visible(team,id)),loss=Math.min(u.hp,dmg);u.hp-=loss;u.alive=u.hp>0;paid.add(id);hits.push({id,time:hitTime,point:cross.point,loss,visibleTo});sc.bindings.hit={point:cp(cross.point),visibleTo};
  }}
 const tick=sc.tick,move=sc.move;
 sc.tick=dt=>{if(!Number.isFinite(dt)||dt<=0)return;const n=Math.ceil(dt/.025);for(let i=0;i<n;i++){const t0=sc.t,prev=remember(),manual=sc.manual,delta=dt/n;
   if(!manual&&enemy.alive){const p=atEnemy(t0+delta);if(!walls(enemy,p,sc.wall)){if(dist(p,enemy)>E)enemy.facing=Math.atan2(p.y-enemy.y,p.x-enemy.x);Object.assign(enemy,p);}}
   sc.manual=true;try{tick(delta);}finally{sc.manual=manual;}settle(prev,t0,sc.t);}};
 sc.move=(...args)=>{const old=remember(),out=move(...args);settle(old,sc.t,sc.t);return out;};
 sc.setPhase=i=>{if(i>0&&i<3){const want=i===1?1.05:1.95;if(sc.t+E<want)sc.tick(want-sc.t);}};
 q.help=team=>{const ph=phase(team);if(ph==='ended')return '地缝已合拢，再经过这里不会受伤。';if(ph==='warn')return '金色虚线标出裂缝的位置。起手 0.8 秒后地面开裂。';
   const h=hits.filter(v=>v.visibleTo.includes(team)&&sc.visible(team,v.id)).at(-1);
   if(h)return (ph==='cross'?'敌人横跨地裂线，':'敌人已经跨过这条缝，')+'实际损失 '+h.loss+' 点生命。同一人再次横跨不会再扣血。';return '地缝已打开，可自由通行。敌人需从一侧走到另一侧才会受伤。';};
 return q;
}
const api={attach,render,crossed,limitAtWall,openAt:OPEN,endAt:END,flashSeconds:FLASH};
if(typeof module==='object'&&module.exports)module.exports=api;else root.QuarryFX=api;
})(globalThis);
