// Engine-independent DOM adapter. Supply a PNG URL resolver and locale-aware roster.
(function(root){
'use strict';
const R=()=>root.HudResources;
const supported=['water','sand','gold'];
function put(parent,tag,cls,txt){const el=document.createElement(tag);if(cls)el.className=cls;if(txt!=null)el.textContent=txt;parent.append(el);return el}
function pic(parent,src,size){const el=put(parent,'img','hvpixel');el.alt='';el.src=src;el.width=size;el.height=size;return el}
function meter(host,state,icon){
 host.replaceChildren();host.dataset.element=state.element;
 const count=state.value, cap=state.max, name={water:'潮量',sand:'砂量',gold:'金币（筹码）'}[state.element]||state.name;
 put(host,'b','hvlabel',name);
 const cells=put(host,'span','hvcells');
 if(state.element==='gold')pic(cells,icon('coin'),24);
 else for(let i=0;i<cap;i++)pic(cells,icon((state.element==='water'?'tide':'sand')+'-'+(i<count?'on':'off')),24);
 const val=put(host,'strong','hvnum',count+' / '+cap);val.dataset.value=String(count);
 host.setAttribute('aria-label',name+'，'+count+' / '+cap);
}
function availability(st,slot){
 const base=R().slotState(st,slot);
 if(!base.usable&&R().actions(st,slot).some(a=>a.phase==='resolve'&&a.enabled))
    return {usable:true,hint:'已支付起手消耗，可继续结算这一招。'};
 return base;
}
const startTips={water:'三枚水滴是潮量。开局点亮一枚；零层仍可点射水团或铺基础长度的水路。',sand:'砂粒显示现有砂量。砂藏是场上独立的物件，每处只能被领取一次。',gold:'筹码由全套技能共用。显示的金币数是当前余额，余额不会超过六枚。'};
function mount(o){
 let st=null,hero=null,slot=1,rank=1,clock=0,lastResult='',lastWave=null,saved=new Map();
 const nodes=o.nodes, icon=o.getIcon;
 function levelDamage(){const s=hero.skills[7];return s.stats[0].values[rank-1]+lastWave*s.stats[1].values[rank-1]}
 function paint(){
  if(!st)return;
  meter(nodes.meter,st,icon); nodes.title.textContent=slot+' 号 · '+hero.skills[slot-1].name_zh;
  nodes.tip.textContent=startTips[st.element];
  nodes.actions.replaceChildren();
  for(const action of R().actions(st,slot)){
   const b=put(nodes.actions,'button','hvaction',action.label);b.type='button';b.dataset.action=action.id;
   b.disabled=!action.enabled;b.title=action.why||action.label;
   if(!action.enabled&&action.why)b.setAttribute('aria-label',action.label+'，'+action.why);
   b.addEventListener('click',()=>run(action.id));
  }
  const usable=availability(st,slot);
  nodes.hint.textContent=usable.hint||'';
  nodes.log.textContent=lastResult+(lastWave!==null?' 本次消耗 '+lastWave+' 层。按当前查看的 '+rank+' 级估算，若命中一个目标可造成 '+levelDamage()+' 点伤害。':'');
  if(st.element==='sand'){
  const b=put(nodes.actions,'button','hvaction','记录一次与敌人交战');b.type='button';b.addEventListener('click',()=>{lastWave=null;lastResult=R().apply(st,'sand.combat');paint()});
 }
 nodes.time.textContent='演练时间 '+Math.round(clock*10)/10+' 秒';
  if(o.onUpdate)o.onUpdate(st,hero);
 }
 function run(id){
  if(!st)return;const a=R().actions(st,slot).find(a=>a.id===id);if(!a||!a.enabled)return;
  const prev=st.value;lastWave=null;
  lastResult=R().apply(st,id,{level:rank,rank});
  if(st.element==='water'&&slot===8&&a.phase==='cast')lastWave=prev;
  paint();return lastResult;
 }
 function reset(){
  if(!st)return;R().reset(st);clock=0;lastResult=st.element==='water'?'开局有 1 层潮量。':'已回到开局，个人资源为 0。';lastWave=null;paint();
 }
 function advance(sec){
  if(!st||!Number.isFinite(sec)||sec<0)return;
  const msgs=R().tick(st,sec)||[];clock+=sec;
  if(msgs.length){lastWave=null;lastResult=Array.isArray(msgs)?msgs.join(' '):String(msgs)}
  paint();
 }
 function save(){if(st)saved.set(st.element,{st,clock,lastResult,lastWave})}
 function select(h,number,lvl){
  const changed=!hero||hero.element!==h.element;
  if(changed){save();hero=h;const prev=saved.get(h.element);
   if(supported.includes(h.element)){st=prev?prev.st:R().create(h.element);clock=prev?prev.clock:0;lastWave=prev?prev.lastWave:null;lastResult=prev?prev.lastResult:'已就绪，选择下面的操作。'}else st=null;
  }else hero=h;
  slot=number;rank=lvl;
  nodes.band.hidden=nodes.panel.hidden=!st;
  if(st)paint();else if(o.onUpdate)o.onUpdate(null,h);
 }
 nodes.reset.onclick=reset;nodes.plus1.onclick=()=>advance(1);nodes.plus5.onclick=()=>advance(5);
 return {select,reset,advance,run,get state(){return st},get slot(){return slot}};
}
root.HudView={mount,meter,supported,availability};
if(typeof module==='object'&&module.exports)module.exports=root.HudView;
})(globalThis);
