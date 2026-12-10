// Pixel-world effect renderer. Coordinates are in tiles. Time in seconds. No authoritative combat state is mutated.
(function(root){'use strict';
const atlasInfo={"cell":32,"elements":["fire","ice","lightning","wind","water","shadow","beacon","rock","sand","forest","time","space","soul","poison","gold"],"glyphs":["ring","shield","arrow","nail","star","wisp","cross","clock","eye","foot","gate","leaf","hammer","coin","trap","vial","flame","frost","spark","flag","swirl","mask","lantern","seed","claw","rivet","hourglass","node","anchor","chainWide","chainEdge","chainEye"],"native":{"pitch_rivet":[0,"projectile",null],"red_terminal":[1,"projectile",null],"bank_shot":[2,"projectile",null],"pressure_valve":[3,"projectile",null],"eddy_buoy":[4,"projectile",null],"relay_lamp":[5,"marker|sprite","lantern"],"mirror_prism":[6,"marker|sprite",null],"thaw_cache":[7,"marker|sprite","wisp"],"shard_schedule":[8,"marker|sprite","shield"],"mass_anchor":[9,"marker|sprite","anchor"],"buried_cache":[10,"marker|sprite",null],"grit_rail":[11,"projectile",null],"nursery_node":[12,"marker|sprite","seed"],"burr_post":[13,"projectile",null],"pollen_clock":[14,"marker|sprite","seed"],"pocket_shelf":[15,"marker|sprite","gate"],"tithe_wisp":[16,"projectile",null],"verdant_sample":[17,"projectile",null],"fixed_deposit":[18,"marker|sprite",null],"escorted_purse":[19,"projectile",null],"weather_vane":[20,"marker|sprite","flag"],"tide_gauge":[21,"marker|sprite","flag"]}};
const TAU=Math.PI*2,E=1e-7,finite=Number.isFinite,cap=(n,low,high)=>Math.max(low,Math.min(high,n)),pt=p=>p&&finite(p.x)&&finite(p.y),P=p=>({x:p.x,y:p.y}),
 D=(a,b)=>Math.hypot(b.x-a.x,b.y-a.y),mix=(a,b,t)=>({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t}),dir=(a,b)=>Math.atan2(b.y-a.y,b.x-a.x),
 color={fire:'#ff975e',ice:'#8bddff',lightning:'#fedc82',wind:'#93e9c6',water:'#75ddeb',shadow:'#bc9de2',beacon:'#ffe5a6',rock:'#cdb592',sand:'#e8bd75',forest:'#acdc79',time:'#ffcf86',space:'#d0adfa',soul:'#c6d8ff',poison:'#b0df75',gold:'#fbce65'};
const get=(o,k)=>o instanceof Map?o.get(k):o&&o[k];
const sourceInfoTarget=(l,p)=>p.bindings?.[l.anchors?.[0]]?.target;
const phaseOk=(rule,value)=>!rule||(Array.isArray(rule)?rule.includes(value):rule===value);
const viewerMay=(rec,team)=>!!rec&&rec.visible!==false&&rec.public!==false&&(!Array.isArray(rec.visibleTo)||rec.visibleTo.includes(team));
function stamp(glyph,p,size,extra={}){return {type:'stamp',glyph,x:p.x,y:p.y,size,...extra}}
function path(points,extra={}){return {type:'path',points:points.map(P),...extra}}
function geom(radius,center,angle=0,span=TAU){
 const n=cap(Math.ceil(radius*8*Math.abs(span)/TAU),8,112);return Array.from({length:n+1},(_,i)=>{const a=angle+span*i/n;return {x:center.x+Math.cos(a)*radius,y:center.y+Math.sin(a)*radius}});
}
function repeated(points,step,cb){
 const pieces=[];let total=0;
 for(let j=1;j<points.length;j++){const a=points[j-1],b=points[j],d=D(a,b);if(d>E){pieces.push({a,b,d,start:total});total+=d;}}
 if(total<E)return;
 const n=cap(Math.floor(total/step),1,192);let k=0;
 for(let i=0;i<n;i++){const at=total*(i+.5)/n;while(k+1<pieces.length&&at>=pieces[k].start+pieces[k].d)k++;const q=pieces[k];cb(mix(q.a,q.b,(at-q.start)/q.d),dir(q.a,q.b),i,n);}
}
function chainSegment(a,b,t,base,progress){
 const d=D(a,b),dx=b.x-a.x,dy=b.y-a.y,out=[],loose=Math.min(.4,d*.07),nCurve=18,curve=[];
 if(d>E){let sign=dx<0?-1:1;
  for(let i=0;i<=nCurve;i++){const f=i/nCurve,p=mix(a,b,f),s=Math.sin(Math.PI*f),w=loose*s*(.85+.15*Math.sin(t*3+f*5));p.x+=-dy/d*w*sign;p.y+=dx/d*w*sign;curve.push(p)}}
 const mk=(glyph,p,size,extra={})=>out.push({...base,...stamp(glyph,p,size,extra)});
 if(d>.32){repeated(curve,.46,(p,ang,i,k)=>mk(i%2?'chainEdge':'chainWide',p,.84,{rotation:ang,part:'link',index:i}));}
 mk('chainEye',a,.73,{part:'endA',rotation:0});if(d>E)mk('chainEye',b,.73,{part:'endB',rotation:0});
 // Optional real damage transaction pulse. Animation is never an imaginary transfer.
 if(finite(progress)&&progress>=0&&progress<=1&&d>.3&&curve.length){const z=progress*(curve.length-1),j=Math.min(curve.length-2,Math.floor(z));mk('star',mix(curve[j],curve[j+1],z-j),.38,{part:'paid'})}
 return out;
}
function frame(profile,state={},options={}){
 if(!profile||!Array.isArray(profile.layers)||state.active===false||state.disposed)return [];
 const rank=cap(Math.floor(state.rank||1),1,4),t=Math.max(0,finite(state.elapsed)?state.elapsed:0),ph=state.phase??profile.phases?.[0]?.id,
 now=state.time??t,viewer=state.viewerTeam,actors=state.actors||{},bind=state.bindings||{},out=[];
 if(profile.id==='lamp_contract'&&(state.chain?.active===false||(!state.chain&&state.active!==true)))return out;
 function usable(actor,id){return actor&&actor.alive!==false&&!(finite(actor.hp)&&actor.hp<=0)&&viewerMay(actor,viewer)&&(!state.visibility||state.visibility(id,actor)===true);}
 function lookup(key,visited=new Set()){
  if(typeof key!=='string'||visited.has(key)||visited.size>12)return null;visited.add(key);
  const entry=get(bind,key);if(!entry||!viewerMay(entry,viewer))return null;
  const sourceInfo=get(profile.bindings,key)||{};
  // A homing actor's current position may disclose the hidden recipient. Authority may also attach guards.
  const guards=[...(Array.isArray(entry.guards)?entry.guards:[])];if(sourceInfo.target)guards.push(sourceInfo.target);
  for(const guard of guards)if(!lookup(guard,new Set(visited)))return null;
  const id=entry.actor;
  if(id!==undefined&&id!==null){const a=get(actors,id);if(!pt(a)||!usable(a,id))return null;return {x:a.x,y:a.y,facing:finite(a.facing)?a.facing:0,actorId:id};}
  const q=entry.point;if(!pt(q)||!viewerMay(q,viewer))return null;return {x:q.x,y:q.y,facing:finite(q.facing)?q.facing:0};
 }
 for(const [index,l] of profile.layers.entries()){
  if(!l||!phaseOk(l.phase,ph))continue;
  const keys=Array.isArray(l.anchors)?l.anchors:[],pts=keys.map(k=>lookup(k));
  if(pts.some(q=>!q)||(l.guards||[]).some(k=>!lookup(k)))continue;
  const a=pts[0],b=pts[1],glyph=l.glyph||'node',k=l.kind;
  const face=l.facing?lookup(l.facing):null;if(l.facing&&!face)continue;
  const angle=face&&a?(l.facing===keys[0]||D(a,face)<E?a.facing:dir(a,face)):b&&a?dir(a,b):a?.facing??0;
  const base={layer:index,skill:profile.id,element:profile.element||'soul',rank,kind:k,tint:color[profile.element]||'#d2d8d5'};
  const add=cmd=>out.push({...base,...cmd});
  if(profile.id==='quarry_split'){const q=root.QuarryFX||(typeof require==='function'&&require('./quarry.js'));if(q){out.push(...q.render(base,a,b,ph,t,state.phaseElapsed));continue;}}
  const emit=(g,p,size,extra)=>add(stamp(g,p,size,extra));
  const rad=cap(Number(l.radiusByLevel?.[rank-1]??l.radius??1.15)||1.15,0,128),size=cap(Number(l.size)||1, .12,10),w=cap(Number(l.width)||.10,.035,8);
  const highlighted=(arr,extra={})=>add(path(arr,{width:w,ticks:!!l.ticks,...extra}));
  if(k==='chain'&&a&&b){
    const ch=state.chain;
    if(ch && (ch.active!==true||ch.budget<=0||ch.age>=4||ch.wallTime>=1||finite(ch.range)&&D(a,b)>ch.range+2))continue;
    if(ch?.ids&&(!ch.ids.includes(a.actorId)||!ch.ids.includes(b.actorId)))continue;
    if(a.actorId!=null&&a.actorId===b.actorId)continue;
    const pulse=state.transfer?.progress,progress=state.transfer?.from===b.actorId?1-pulse:pulse;
    out.push(...chainSegment(a,b,t,base,progress));continue;
  }
  if(k==='link'||k==='polygon'||k==='barrier'){
    const isPoly=k==='polygon';if(pts.length<(isPoly?3:2))continue;
    const line=isPoly&&l.closed!==false?[...pts,pts[0]]:pts;
    if(k==='barrier'&&profile.id==='bearing_arch'){
      // Real local slab colours sampled from the original stone strip. The edge coordinates delimit three cells.
      const n=3,vx=b.x-a.x,vy=b.y-a.y,dd=Math.hypot(vx,vy);if(dd<E)continue;
      const nx=-vy/dd*.5,ny=vx/dd*.5;
      for(let cell=0;cell<n;cell++){const u=mix(a,b,(cell+.035)/n),v=mix(a,b,(cell+.965)/n);
       const quad=[{x:u.x-nx,y:u.y-ny},{x:v.x-nx,y:v.y-ny},{x:v.x+nx,y:v.y+ny},{x:u.x+nx,y:u.y+ny}];
       add({...path([...quad,quad[0]],{width:.045,fillAlpha:1,style:'stone',part:'slab'}),tint:cell%2?'#bba186':'#cbb093'});
       add({...path([quad[0],quad[1]],{width:.075,style:'stone',part:'edge'}),tint:'#f0d7b5'});
       const c0=mix(quad[0],quad[3],.3),c1=mix(quad[0],quad[2],.5);add({...path([c0,c1],{width:.035,part:'crack'}),tint:'#9d7e6b'});
      }continue;
    }
    if(k==='barrier'){
      // The rail spans exactly the two resolved endpoints. Never scale an end decoration with its length.
      if(glyph==='gate'||glyph==='frost'||glyph==='shield'||glyph==='nail'){
       highlighted(line,{width:Math.max(.15,w),style:'rail'});repeated(line,.65,(p,ang)=>emit(glyph==='frost'?'frost':'rivet',p,.53,{rotation:ang+Math.PI/2,part:'slat'}));
      }else highlighted(line,{width:Math.max(.23,w),style:'rail'});
    }else if(profile.element==='lightning'){
      for(let z=1;z<line.length;z++){const u=line[z-1],v=line[z],d=D(u,v),n=cap(Math.ceil(d*2),2,96),c=[];if(d<E)continue;
       for(let i=0;i<=n;i++){const ratio=i/n,p=mix(u,v,ratio),r=(i===0||i===n)?0:.10*Math.sin(i*7.13+Math.floor(t*12)*2.37);p.x-=(v.y-u.y)*r/d;p.y+=(v.x-u.x)*r/d;c.push(p)}highlighted(c,{width:.08});}
    }else if(profile.element==='forest'){
      highlighted(line,{width:.09});repeated(line,.83,(p,ang,i)=>emit('leaf',p,.38,{rotation:ang+(i%2?.5:-.5),part:'vineLeaf'}));
    }else highlighted(line,{width:k==='link'&&glyph==='arrow'?.075:Math.max(.065,w)});
    pts.forEach((p,j)=>emit(glyph,p,.5,{part:'post',index:j,rotation:0}));continue;
  }
  if(k==='trail'){
    const key=l.path||keys[0]||'trail',history=get(state.paths,key);
    const owner=get(bind,key);if(owner&&!viewerMay(owner,viewer))continue;
    const pList=Array.isArray(history)?history:history?.points;if(!Array.isArray(pList))continue;
    let segment=[];
    const commit=()=>{if(!segment.length)return;
      if(segment.length>=2&&['sluice_bridge','hinged_bridge'].includes(profile.id)){
       add({...path(segment,{width:.96,style:'waterLane'}),tint:profile.element==='space'?'#716191':'#4a8491'});add({...path(segment,{width:.76,style:'waterLane'}),tint:profile.element==='space'?'#54456f':'#345e71'});
       repeated(segment,.54,(p,ang)=>{const dx=Math.sin(ang)*.35,dy=-Math.cos(ang)*.35;add({...path([{x:p.x-dx,y:p.y-dy},{x:p.x+dx,y:p.y+dy}],{width:.075,style:'slat'}),tint:profile.element==='space'?'#ddc1ff':'#92e1dd'})});
       segment=[];return;
      }
      if(segment.length>=2)highlighted(segment,{width:Math.max(.05,w),style:'trail'});repeated(segment,.63,(p,ang,i)=>emit(glyph,p,.52,{rotation:ang,part:'track',index:i}));if(segment.length===1)emit(glyph,segment[0],.48,{part:'track'});segment=[]};
    for(const q of pList){if(!pt(q)||!viewerMay(q,viewer)||finite(q.until)&&now>=q.until){commit();continue}if(q.breakBefore||q.teleport||q.discontinuity)commit();segment.push(q)}
    commit();continue;
  }
  if(!a)continue;
  if(k==='area'||k==='sector'){const sector=k==='sector',arc=sector?cap(finite(l.angle)?l.angle:Math.PI/2,.01,TAU):TAU;
    if(!sector&&rad<E)continue;
    const r=geom(rad,a,sector?angle-arc/2:0,arc);
    highlighted(sector?[a,...r,a]:r,{width:.072,style:k,fillAlpha:sector?.08:.055});
    emit(glyph,a,.68,{part:'hub',rotation:0});continue;
  }
  if(k==='marker'||k==='sprite'||k==='projectile'){
   const rot=k==='projectile'?angle:(l.facing?angle:0), info=atlasInfo.native[profile.id];
   const original=info&&info[1].split('|').includes(k)&&(!info[2]||info[2]===glyph)?info[0]:null;
   // Stamps live on 32px tiles with transparent borders. At map scale narrow shafts need a readable silhouette.
   const enlarged=['pitch_rivet','red_terminal','bank_shot','return_fletch','eddy_buoy','grit_rail','thorn_clasp','verdant_sample'].includes(profile.id);
   const emphasis=['wick_fuse','weather_vane','mass_anchor','pollen_clock','coordinate_tack'].includes(profile.id);
   const scale=l.size?size:(k==='projectile'?(enlarged?1.53:1.14):emphasis?1.40:1.08);
   const trailStyles={rivet:'streak',nail:'streak',arrow:'fletch',spark:'streak',claw:'hook',swirl:'wake',ring:'wake',vial:'drops'};
   const trailStyle=k==='projectile'&&!sourceInfoTarget(l,profile)&&trailStyles[glyph];
   if(l.texture&&l.texture!=='local'&&!Array.isArray(l.texture.crop))continue;
   emit(glyph,a,l.texture==='local'?(l.size||2.65):scale,{rotation:rot,part:k,native:original,texture:l.texture||null,
        flightArt:trailStyle||null,detail:emphasis?profile.id:null,frame:Math.floor(t/.08)%6});continue;
  }
 }
 return out;
}
function draw(ctx,commands,opt={}){
 const pixels=opt.pixelsPerTile||24,ox=opt.originX||0,oy=opt.originY||0;
 if(!ctx||!Array.isArray(commands)||!finite(pixels)||pixels<=0)return 0;
 const xy=p=>[Math.round(ox+p.x*pixels),Math.round(oy+p.y*pixels)];
 const validImage=im=>im&&im.complete!==false&&(im.width>0||im.naturalWidth>0);
 let count=0;ctx.save();ctx.imageSmoothingEnabled=false;
 // Rectangle rasterisation keeps even the diagonal one-pixel lines crisp, including curves reconstructed every frame.
 function pixelLine(A,B,col,sw,dash=false){let [x,y]=A,[X,Y]=B;const dx=Math.abs(X-x),sx=x<X?1:-1,dy=-Math.abs(Y-y),sy=y<Y?1:-1;let err=dx+dy,n=0;const r=Math.floor(sw/2);
   ctx.fillStyle=col;while(n<16384){if(!dash||(n%8)<5)ctx.fillRect(x-r,y-r,sw,sw);if(x===X&&y===Y)break;const e=2*err;if(e>=dy){err+=dy;x+=sx}if(e<=dx){err+=dx;y+=sy}n++}}
 for(const c of commands){if(c.type==='path'){
    const ps=c.points.map(xy),width=cap(Math.round(c.width*pixels),1,80);
    if(c.fillAlpha&&ps.length>2){ctx.save();ctx.globalAlpha=c.fillAlpha;ctx.fillStyle=c.tint;ctx.beginPath();ps.forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));ctx.closePath();ctx.fill();ctx.restore();}
    for(let i=1;i<ps.length;i++)pixelLine(ps[i-1],ps[i],'#293645',width+2,c.ticks);
    for(let i=1;i<ps.length;i++)pixelLine(ps[i-1],ps[i],c.tint,width,c.ticks);count++;continue;
  }
  if(c.type!=='stamp')continue;
  const [x,y]=xy(c);ctx.save();ctx.translate(x,y);if(c.rotation)ctx.rotate(c.rotation);
  const size=Math.max(2,Math.round(c.size*pixels)),tex=c.texture;
  let painted=false;
  // All accents below inherit the stamp's visibility, direction and lifetime. Widths are display pixels, never collision.
  const px=(dx,dy,w,h,col)=>{ctx.fillStyle=col;ctx.fillRect(Math.round(dx*pixels),Math.round(dy*pixels),Math.max(1,Math.round(w*pixels)),Math.max(1,Math.round(h*pixels)));};
  if(c.flightArt){const f=c.frame||0,q=(f%3)*.055,ink='#27323b',light=c.tint;
    if(c.flightArt==='drops'){for(let i=0;i<3;i++){const xx=-.26-i*.18-q,yy=(i%2?.12:-.04);px(xx,yy,.10,.10,ink);px(xx,yy,.07,.06,light);}}
    else if(c.flightArt==='wake'){for(const side of [-1,1]){px(-.53-q,side*.12,.34,.07,ink);px(-.50-q,side*.12,.27,.043,light);px(-.78-q,side*.18,.15,.05,light);}}
    else {px(-.83-q,-.073,.77,.15,ink);px(-.72-q,-.032,.66,.078,light);px(-.94-q,.085,.23,.052,light);
      if(c.flightArt==='fletch'){px(-.47,.085,.16,.062,light);px(-.47,-.13,.16,.062,light);} }
  }
  if(c.detail){const f=c.frame||0,col=c.tint;
   if(c.detail==='pollen_clock'){for(let j=0;j<3;j++){const ang=(j*2+f/3)*Math.PI/3;px(.36*Math.cos(ang),.30*Math.sin(ang),.093,.105,'#f5dc87');}}
   if(c.detail==='weather_vane'&&c.glyph==='flag'){px(-.68+.055*f,-.21,.29,.065,col);px(.17+.045*f,-.34,.23,.055,'#cdf5d9');}
   if(c.detail==='mass_anchor'&&c.glyph==='nail'){px(-.43,.24,.22,.08,col);px(.24,.23,.20,.08,col);px(-.52,.31,.13,.07,'#907e72');}
   if(c.detail==='coordinate_tack'&&c.glyph==='nail'){const z=.25+.045*(f%3);for(const sign of [-1,1]){px(sign*z,-.33,.09,.18,'#f9e4ff');px(sign*z,.22,.09,.12,col);}}
   if(c.detail==='wick_fuse'&&c.glyph==='nail'){px(-.14,-.29-(f%3)*.05,.095,.095,'#ffcb71');px(.11,-.32-(f%2)*.09,.06,.09,'#ff8b46');}
  }
  if(tex&&validImage(opt.fxSheet)){
    const region=tex==='local'?[0,0,96,96]:tex.crop;
    if(region?.length===4&&region.every(finite)&&region[2]>0&&region[3]>0&&region[0]>=0&&region[1]>=0&&region[0]+region[2]<=96&&region[1]+region[3]<=96){
      const [sx,sy,sw,sh]=region;const pivot=tex.pivot||[sw/2,sh/2],fac=size/sw;
      ctx.drawImage(opt.fxSheet,(c.frame||0)*96+sx,sy,sw,sh,-Math.round(pivot[0]*fac),-Math.round(pivot[1]*fac),size,Math.max(1,Math.round(sh*fac)));painted=true;
    }
  }
  if(!painted&&validImage(opt.atlas)){
   const native=c.native, hasNative=native!==null&&native!==undefined, n=hasNative?native*4+c.rank-1:0;
   const el=Math.max(0,atlasInfo.elements.indexOf(c.element)),g=atlasInfo.glyphs.indexOf(c.glyph);
   const col=hasNative?n%15:el,row=hasNative?atlasInfo.glyphs.length+Math.floor(n/15):g<0?atlasInfo.glyphs.indexOf('node'):g;
   ctx.drawImage(opt.atlas,col*32,row*32,32,32,-Math.floor(size/2),-Math.floor(size/2),size,size);painted=true;
  }
  ctx.restore();if(painted)count++;
 }
 ctx.restore();return count;
}
const api={frame,draw,atlasInfo};if(typeof module==='object'&&module.exports)module.exports=api;else root.PixelFX=api;
})(globalThis);
