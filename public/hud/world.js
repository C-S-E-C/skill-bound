/* Elemental training field. Simulation time is measured in seconds. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HudWorld = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const map = [
    '..ggg...~~..',
    '.gggg...~~..',
    '.gg......~..',
    '....##......',
    '....##......',
    'gg......gg..',
    '.gg.....gg..'
  ];
  const tileNames = {'.':'普通地', g:'草地', '~':'水面', '#':'实墙'};
  const supported = ['fire','forest','lightning','poison'];
  const objectType = {
    'fire-seed': {element:'fire',name:'火种'},
    seedling: {element:'forest',name:'幼苗'},
    'pole-plus': {element:'lightning',name:'正极钉'},
    'pole-minus': {element:'lightning',name:'负极钉'}
  };
  const defaultActor = {x:2,y:4};
  const defaultEnemies = [
    {id:'a',name:'敌人甲',x:8,y:2,maxHp:1000,element:'rock'},
    {id:'b',name:'敌人乙',x:9,y:4,maxHp:1000,element:'shadow'}
  ];
  const defaultStats={
    cross_assay: [[109,130,151,172],[179,214,249,284]],
    chain_reactor: [[301,340,378,417],[112,137,161,186]]
  };
  const defaultRange={cross_assay:[9,10,11,12],chain_reactor:[7,8,9,10]};
  const absoluteTime = (t) => Math.round(t*1e6)/1e6;
  const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);
  const validTile = (t) => t==='.' || t==='g';
  const numberLabel = (n) => Number.isInteger(n)?String(n):n.toFixed(1);

  function createWorld(options={}) {
    const board=(options.board||map).slice(),heroPos={...(options.actor||defaultActor)};
    const templates=options.enemies||defaultEnemies;
    if(!board.length || !board[0].length || !board.every(row=>row.length===board[0].length && /^[.g~#]+$/.test(row)))throw new Error('Invalid training field');
    let time=0, serial=0, marks=[], foes=[], level=1;
    const terrain=(x,y)=>Number.isInteger(x)&&Number.isInteger(y)&&board[y]?board[y][x]:undefined;
    const at=(point)=>terrain(point.x,point.y);
    const validPosition=(p)=>p&&typeof p.x==='number'&&typeof p.y==='number'&&Boolean(at(p));
    if(!validPosition(heroPos) || !validTile(at(heroPos)) || !templates.length ||
       templates.some(e=>!validPosition(e) || !validTile(at(e)) || !(e.maxHp>0)) ||
       new Set(templates.map(e=>e.id)).size!==templates.length)throw new Error('Invalid training actors');

    function reset() {
      time=0;serial=0;marks=[];
      foes=templates.map(e=>({...e,hp:e.maxHp,effects:{},rootedUntil:0}));
    }
    function advance(seconds) {
      if (!Number.isFinite(seconds)||seconds<0)throw new RangeError('advance requires nonnegative seconds');
      time=absoluteTime(time+seconds);
      marks=marks.filter(m=>m.until>time);
      for(const foe of foes)for(const color of Object.keys(foe.effects))if(foe.effects[color]<=time)delete foe.effects[color];
    }
    function setLevel(n){if(!Number.isInteger(n)||n<1||n>4)throw new RangeError('Skill level must be 1–4');level=n}
    function markView(m){
      const remaining=absoluteTime(Math.max(0,m.until-time));
      const slug=m.kind==='seedling'&&time>=m.maturesAt?'sapling':m.kind;
      return {...m,slug,remaining,expiring:remaining<=2};
    }
    function foeView(e){
      const effects={};
      for(const [color,end] of Object.entries(e.effects))effects[color]=absoluteTime(Math.max(0,end-time));
      return {...e,effects,rootRemaining:absoluteTime(Math.max(0,e.rootedUntil-time))};
    }
    // This training view shows only the local team's currently disclosed foes. The user can inject the same
    // GrassVision.isVisible used by the live preview through enemyVisible(foe, time, terrainAt).
    const disclosed=e=>typeof options.enemyVisible==='function'?!!options.enemyVisible(e,time,terrain):at(e)!=='g';
    function snapshot(){
      return {time,level,actor:{...heroPos},marks:marks.map(markView),enemies:foes.filter(disclosed).map(foeView)};
    }
    // Sample every tile touched by the centre-to-centre line, including both sides
    // of a grid corner so a chain cannot thread between two touching walls.
    function trace(start,end){
      const cells=[],dx=end.x-start.x,dy=end.y-start.y,ax=Math.abs(dx),ay=Math.abs(dy),sx=Math.sign(dx),sy=Math.sign(dy);
      let ix=0,iy=0,x=start.x,y=start.y;cells.push({x,y});
      while(ix<ax||iy<ay){
        const tx=(2*ix+1)*ay,ty=(2*iy+1)*ax;
        if(tx===ty){cells.push({x:x+sx,y},{x,y:y+sy});x+=sx;y+=sy;ix++;iy++}
        else if(tx<ty){x+=sx;ix++}
        else{y+=sy;iy++}
        cells.push({x,y});
      }
      return cells;
    }
    function unobstructed(a,b){return trace(a,b).every(cell=>at(cell)!=='#')}
    function place(kind,x,y) {
      const spec=objectType[kind],tile=terrain(x,y);
      if(!spec || !validTile(tile))return {ok:false,reason:'land'};
      const life=kind==='fire-seed'?(tile==='g'?16:12):kind==='seedling'?45:12;
      const siblings=marks.filter(m=>m.kind===kind);
      const limit=(kind==='fire-seed'||kind==='seedling')?3:1;
      let replaced=null;
      if(siblings.length>=limit){
        replaced=siblings[0].id;marks=marks.filter(m=>m.id!==replaced);
      }
      const mark={id:++serial,kind,element:spec.element,x,y,born:time,until:absoluteTime(time+life)};
      if(kind==='seedling'){
        mark.maturesAt=absoluteTime(time+2);
        const forest=options.getHero&&options.getHero('forest');
        const nursery=forest&&forest.skills&&forest.skills.find(skill=>skill.id==='nursery_node');
        mark.maxHp=nursery?.stats?.[1]?.values?.[level-1]??[180,225,275,330][level-1];
      }else if(kind==='pole-plus'||kind==='pole-minus')mark.maxHp=180;
      if(mark.maxHp!==undefined)mark.hp=mark.maxHp;
      marks.push(mark);
      return {ok:true,id:mark.id,replaced};
    }
    function removeMark(id){
      const hit=marks.find(m=>m.id===id);if(!hit)return false;
      marks=marks.filter(m=>m.id!==id);return true;
    }
    function damageMark(id,amount){
      if(!Number.isFinite(amount)||amount<=0)return false;
      const mark=marks.find(m=>m.id===id);if(!mark)return false;
      if(mark.hp===undefined||amount>=mark.hp)return removeMark(id);
      mark.hp-=amount;return true;
    }
    function moveFire(id,x,y){
      const m=marks.find(o=>o.id===id&&o.kind==='fire-seed'),tile=terrain(x,y);
      if(!m || !tile || tile==='#')return {ok:false};
      for(const cell of trace(m,{x,y})){
        if(at(cell)==='#')return {ok:false,reason:'wall'};
        if(at(cell)==='~'){removeMark(id);return {ok:true,extinguished:true}}
      }
      m.x=x;m.y=y;return {ok:true,extinguished:false};
    }
    function applyColor(target,color){
      const enemy=foes.find(e=>e.id===target);
      if(!enemy || !disclosed(enemy) || enemy.hp<=0 || !['green','purple'].includes(color))return false;
      enemy.effects[color]=absoluteTime(time+6);return true;
    }
    function clearColors(target){
      const foe=foes.find(e=>e.id===target);
      if(!foe||!disclosed(foe))return false;foe.effects={};foe.rootedUntil=0;return true;
    }
    function skillStat(id,i){
      const candidate=options.getHero&&options.getHero('poison');
      const sk=candidate&&candidate.skills&&candidate.skills.find(s=>s.id===id);
      return sk&&sk.stats[i]?sk.stats[i].values[level-1]:defaultStats[id][i][level-1];
    }
    function skillRange(id){
      const candidate=options.getHero&&options.getHero('poison');
      const sk=candidate&&candidate.skills&&candidate.skills.find(s=>s.id===id);
      return sk&&sk.area?sk.area.values[level-1]:defaultRange[id][level-1];
    }
    function damage(enemy,value){
      enemy.hp=Math.max(0,enemy.hp-value);
      if(enemy.hp===0){enemy.effects={};enemy.rootedUntil=0}
    }
    function castPoison(slot,target) {
      const first=foes.find(e=>e.id===target);
      if(!first||!disclosed(first)||!first.hp||![3,8].includes(slot))return {ok:false,reason:'target'};
      const colors=Object.keys(first.effects);
      if(!colors.length || (slot===8&&colors.length<2))return {ok:false,reason:slot===3?'any':'both'};
      const skill=slot===3?'cross_assay':'chain_reactor';
      const castRange=slot===3?skillRange(skill):12;
      if(distance(heroPos,first)>castRange)return {ok:false,reason:'range'};
      const amount=skillStat(skill,slot===3&&colors.length===2?1:0);
      first.effects={};
      if(slot===3&&colors.length===2)first.rootedUntil=absoluteTime(time+.8);
      damage(first,amount);
      const hits=[{target:first.id,amount,consumed:colors}];
      if(slot===8){
        const reached=new Set([first.id]);let source=first;
        while(hits.length<3){
          const next=foes.filter(e=>disclosed(e)&&!reached.has(e.id)&&e.hp>0&&Object.keys(e.effects).length&&distance(e,source)<=skillRange(skill)&&unobstructed(e,source))
            .sort((a,b)=>distance(source,a)-distance(source,b)||String(a.id).localeCompare(String(b.id)))[0];
          if(!next)break;
          const color=['green','purple'].filter(c=>next.effects[c]!==undefined).sort((a,b)=>next.effects[a]-next.effects[b])[0];
          delete next.effects[color];const jump=skillStat(skill,1);damage(next,jump);
          hits.push({target:next.id,amount:jump,consumed:[color]});
          reached.add(next.id);source=next;
        }
      }
      return {ok:true,hits};
    }
    reset();if(options.level!==undefined)setLevel(options.level);
    return {board:board.slice(),terrain,snapshot,advance,setLevel,reset,place,moveFire,removeMark,damageMark,applyColor,clearColors,castPoison};
  }

  const styleText = `
.hw-world{--hw-edge:#43504c;--hw-ink:#f1eee1;--hw-muted:#b6c3bc;--hw-accent:#f1c98a;color:var(--hw-ink);font:14px/1.55 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;border:1px solid var(--hw-edge);border-radius:12px;background:#202826;padding:12px;max-width:840px;box-sizing:border-box;min-width:0}
.hw-world *{box-sizing:border-box}.hw-world [hidden]{display:none!important}.hw-world button{font:inherit;color:var(--hw-ink);line-height:1.3;border:1px solid #45534c;border-radius:5px;background:#2b3530;padding:6px 9px;cursor:pointer}.hw-world button:hover{border-color:#b0ad8b}.hw-world button:focus-visible,.hw-board:focus-visible{outline:2px solid var(--hw-accent);outline-offset:2px}.hw-world button[aria-pressed=true]{color:#ffe9be;border-color:#c6a36e;background:#453b2f}.hw-head,.hw-toolbar,.hw-modes,.hw-foes{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.hw-head{justify-content:space-between;margin-bottom:8px}.hw-title{font-size:15px;font-weight:680}.hw-head small,.hw-instruction,.hw-note{color:var(--hw-muted);font-size:12px}.hw-toolbar button,.hw-modes button,.hw-foes button{font-size:12px}.hw-board{position:relative;display:grid;grid-template-columns:repeat(var(--hw-cols),1fr);grid-template-rows:repeat(var(--hw-rows),1fr);aspect-ratio:1.9/1;width:100%;isolation:isolate;overflow:hidden;background:#465749;border:1px solid #53665a;border-radius:7px;touch-action:manipulation}.hw-world button.hw-cell{position:relative;appearance:none;min-width:0;min-height:0;width:100%;height:100%;padding:0;margin:0;outline:0;border:0;border-radius:0;cursor:crosshair;z-index:0;background-color:var(--ground);box-shadow:inset 1px 0 #121d1b14,inset 0 1px #121d1b14}
.hw-cell[data-kind=ground]{--ground:#59634b;background-image:linear-gradient(135deg,transparent 44%,#6e795928 47%,transparent 51%),radial-gradient(ellipse at 16% 75%,#303f2c4d 0 3%,transparent 4%),radial-gradient(ellipse at 73% 37%,#8b8d665d 0 3%,transparent 4%)}
.hw-cell[data-kind=grass]{--ground:#425b3d;background-image:repeating-linear-gradient(121deg,transparent 0 8px,#78985e3a 8px 10px,transparent 10px 18px),repeating-linear-gradient(50deg,transparent 0 14px,#243e2d70 14px 17px,transparent 17px 27px)}
.hw-cell[data-kind=water]{--ground:#346a72;background-image:repeating-linear-gradient(169deg,transparent 0 8px,#82c3b844 9px 10px,transparent 11px 17px),repeating-linear-gradient(8deg,#33636c33 0 6px,#387b7b33 7px 14px)}
.hw-cell[data-kind=wall]{--ground:#566264;background-image:linear-gradient(#89908a 0 7%,transparent 7% 45%,#414c49 45% 51%,transparent 51% 90%,#394743 90%),linear-gradient(90deg,transparent 0 51%,#434e49 51% 55%,transparent 55%)}
.hw-world button.hw-cell:hover,.hw-world .hw-board:focus-visible .hw-cell.hw-cursor{box-shadow:inset 0 0 0 2px #f6dea1}.hw-objects,.hw-actors{position:absolute;inset:0;pointer-events:none}.hw-token,.hw-unit{position:absolute;display:flex;align-items:center;justify-content:center;flex-direction:column;transform:translate(-50%,-50%);pointer-events:none}
.hw-token{height:calc(100% / var(--hw-rows) * .91);width:calc(100% / var(--hw-cols) * .94);z-index:1}.hw-piece{image-rendering:pixelated;object-fit:contain;width:76%;height:72%;filter:drop-shadow(1px 2px 0 #17291f55)}.hw-token small{font:600 clamp(8px,1.3vw,11px)/1.25 ui-monospace,monospace;background:#1b2422e0;border-radius:2px;color:#e8e9d4;padding:0 3px;white-space:nowrap}.hw-token.hw-selected{outline:1px dashed #ffdb8c;border-radius:4px}.hw-lastbeat{animation:hw-expiry .5s steps(1,end) infinite}.hw-lastbeat small{background:#623d23;color:#fff2b1}@keyframes hw-expiry{50%{opacity:.45}}
.hw-unit{height:calc(100% / var(--hw-rows) * 1.2);width:calc(100% / var(--hw-cols) * 1.3);z-index:2}.hw-unit .hw-piece{width:100%;height:100%;filter:drop-shadow(1px 2px 0 #18241eb0)}.hw-unit button.hw-pick{background:none;border:0;border-radius:50%;position:absolute;inset:5%;padding:0;pointer-events:auto}.hw-unit button.hw-pick[aria-pressed=true]{outline:1px dashed #ffcea2;outline-offset:-3px}.hw-world button.hw-pick:hover{background:#eac48724}.hw-unithead{position:absolute;bottom:90%;display:flex;align-items:center;justify-content:center;gap:2px;max-width:none;white-space:nowrap}.hw-hp{position:relative;width:clamp(17px,4.3vw,36px);height:5px;background:#252922;border:1px solid #1d241f;box-shadow:0 1px #18231c8c}.hw-hp i{display:block;background:#dd9c80;height:100%}.hw-player .hw-hp i{background:#9ac784}.hw-initial{font:700 9px/1 system-ui,sans-serif;color:#fff5de;background:#352c26ba;padding:1px;border-radius:2px}.hw-effects{display:flex;gap:1px;align-items:center}.hw-drug{display:flex;align-items:center;gap:1px;background:#202627ea;height:clamp(11px,2.1vw,17px);padding:1px 2px;border-radius:3px;color:#ebf5c7;font:600 clamp(8px,1.2vw,10px)/1 ui-monospace,monospace}.hw-drug img{height:100%;width:auto;image-rendering:pixelated}.hw-drug[data-color=purple]{color:#e8c3f9}.hw-fallback{display:grid;place-content:center;color:#f7d789;font-weight:800;background:#403e3055;text-shadow:0 1px #262d26}.hw-unit.hw-defeated .hw-piece{opacity:.33;filter:grayscale(1)}.hw-unit.hw-rooted .hw-pick{box-shadow:0 0 0 2px #cbe98b inset}
.hw-instruction{margin:7px 0 6px}.hw-note{min-height:1.5em;margin:7px 0 0;color:#e0d8bc}.hw-foes{margin-bottom:6px}.hw-modes{min-height:29px}.hw-world button:disabled{opacity:.48;cursor:default}.hw-world .hw-chip-focus{font-weight:700}.hw-count{font-variant-numeric:tabular-nums}
@media(max-width:480px){.hw-world{padding:8px}.hw-board{aspect-ratio:1.6/1}.hw-toolbar button,.hw-modes button,.hw-foes button{padding:5px 6px}.hw-head{gap:3px}.hw-drug{padding:0 1px}.hw-unithead{gap:1px}.hw-effects{gap:0}.hw-hp{width:18px}.hw-title{font-size:14px}}
@media(prefers-reduced-motion:reduce){.hw-lastbeat{animation:none;outline:1px dotted #ffce78}}
`;
  const config={
    fire:{title:'火种布点',hint:'点普通地或草格放火种。挪动时先选火种，再点目的地。',tools:[['fire-seed','放火种'],['move','挪火种'],['remove','扑灭']]},
    forest:{title:'树苗生长',hint:'点地面或草格种苗。幼苗经过 2 秒变为成熟苗，地图上最多保留三株。',tools:[['seedling','种苗'],['remove','移除树苗']]},
    lightning:{title:'地钉布点',hint:'选择极性，再点可站立的地格放下已落地的钉。新钉会替换地图上的同极旧钉。',tools:[['pole-plus','放正极钉'],['pole-minus','放负极钉'],['remove','拆钉']]},
    poison:{title:'敌方药色',hint:'两名训练靶都在可见的普通地上。点击目标给他挂药，再按 3 或 8 查看本级引爆结算。隐身的对手不会显示血条或药色。',tools:[['green','挂绿药'],['purple','挂紫药'],['3','3 · 双药定身'],['8','8 · 连环引爆'],['clear','清除目标药色']]}
  };
  const terrainKeys={'.':'ground',g:'grass','~':'water','#':'wall'};
  const shortIcons={'fire-seed':'火',seedling:'芽',sapling:'苗','pole-plus':'＋','pole-minus':'−','poison-green':'绿','poison-purple':'紫'};
  function mount(container,options={}){
    if(!container||typeof container.append!=='function')throw new TypeError('A DOM container is required');
    const doc=container.ownerDocument||document;
    const make=(tag,cls='',text='')=>{const n=doc.createElement(tag);if(cls)n.className=cls;if(text)n.textContent=text;return n};
    const button=(label,handler)=>{const n=make('button','',label);n.type='button';n.addEventListener('click',handler);return n};
    const model=createWorld(options);
    let element=supported.includes(options.element)?options.element:'fire';
    let action=config[element].tools[0][0],picked='a',moveId=null,paused=false,destroyed=false;
    let cursor={x:3,y:2},selectedCell=null,message='',lastPaint='',previous=null,frameId=null,accum=0;
    const view=doc.defaultView||globalThis;
    const schedule=options.autoClock!==false && typeof view.requestAnimationFrame==='function';
    const root=make('section','hw-world'),style=make('style');style.textContent=styleText;root.append(style);
    const header=make('div','hw-head'),title=make('div','hw-title'),count=make('small','hw-count'),toolbar=make('div','hw-toolbar');
    const pause=button('暂停',()=>{paused=!paused;previous=null;pause.textContent=paused?'继续':'暂停';for(const n of objects.children)n.style.animationPlayState=paused?'paused':'';for(const n of actorLayer.querySelectorAll('.hw-lastbeat'))n.style.animationPlayState=paused?'paused':'';});
    const plus=button('＋1 秒',()=>{advance(1);});
    const resetBtn=button('重置',()=>reset());
    toolbar.append(pause,plus,resetBtn);header.append(title,count,toolbar);root.append(header);
    const board=make('div','hw-board');board.tabIndex=0;board.setAttribute('role','group');
    board.setAttribute('aria-label','训练地图。方向键移动格子光标，回车对当前格执行操作。');
    board.style.setProperty('--hw-cols',model.board[0].length);board.style.setProperty('--hw-rows',model.board.length);
    const cells=[];
    for(let y=0;y<model.board.length;y++)for(let x=0;x<model.board[y].length;x++){
      const tile=model.terrain(x,y),b=button('',()=>useCell(x,y));b.className='hw-cell';b.tabIndex=-1;
      b.dataset.kind=terrainKeys[tile];b.setAttribute('aria-label',(x+1)+' 列 '+(y+1)+' 行，'+tileNames[tile]);b.title=b.getAttribute('aria-label');
      board.append(b);cells.push(b);
    }
    const objects=make('div','hw-objects'),actorLayer=make('div','hw-actors');board.append(objects,actorLayer);root.append(board);
    const hint=make('p','hw-instruction'),targetSelect=make('div','hw-foes'),modes=make('div','hw-modes'),note=make('p','hw-note');
    note.setAttribute('role','status');root.append(hint,targetSelect,modes,note);container.append(root);
    const unitNodes=new Map(),targetButtons=new Map(),modeButtons=new Map();
    function icon(node,slug,isActor=false){
      const get=isActor?options.getActor:options.getIcon;
      const url=get&&get(slug);
      const fallback=()=>{const txt=isActor?(options.getName?.(slug)||slug).slice(0,1):shortIcons[slug];const f=make('span','hw-fallback hw-piece',txt);node.append(f)};
      if(!url){fallback();return}
      const img=make('img','hw-piece');img.alt='';img.draggable=false;
      img.addEventListener('error',()=>{img.remove();fallback()},{once:true});img.src=url;node.append(img);
    }
    function locate(node,x,y){
      node.style.left=(100*(x+.5)/model.board[0].length)+'%';node.style.top=(100*(y+.5)/model.board.length)+'%';
    }
    function stateMessage(txt){message=txt;note.textContent=message}
    function chooseTarget(id){
      const enemy=model.snapshot().enemies.find(e=>e.id===id);if(!enemy)return;
      picked=id;stateMessage('当前目标为'+enemy.name+'，生命 '+enemy.hp+' / '+enemy.maxHp+'。');render(true);
    }
    function createUnit(id,bodyKey,pos,label,player){
      const n=make('div','hw-unit'+(player?' hw-player':''));locate(n,pos.x,pos.y);icon(n,bodyKey,true);
      const head=make('div','hw-unithead'),hp=make('span','hw-hp'),fill=make('i'),effects=make('span','hw-effects');
      hp.append(fill);
      if(!player){const who=make('span','hw-initial',label.slice(-1));head.append(who)}
      head.append(hp,effects);n.append(head);let pick=null;
      if(!player){pick=button('',()=>chooseTarget(id));pick.className='hw-pick';n.append(pick)}
      actorLayer.append(n);unitNodes.set(id,{n,head,hp,fill,effects,pick});
    }
    function buildUnits(state){
      actorLayer.replaceChildren();unitNodes.clear();targetButtons.clear();targetSelect.replaceChildren();
      createUnit('player',element,state.actor,options.getName?.(element)||'角色',true);
      if(element==='poison'){
        for(const e of state.enemies){
          createUnit(e.id,e.element||'rock',e,e.name,false);
          const b=button(e.name,()=>chooseTarget(e.id));targetSelect.append(b);targetButtons.set(e.id,b);
        }
      }
    }
    function putMarkers(state){
      objects.replaceChildren();const byCell=new Map();
      for(const m of state.marks.filter(v=>v.element===element)){const k=m.x+','+m.y;if(!byCell.has(k))byCell.set(k,[]);byCell.get(k).push(m)}
      for(const group of byCell.values())for(let i=0;i<group.length;i++){
        const m=group[i],node=make('span','hw-token'+(m.expiring?' hw-lastbeat':'')+(m.id===moveId?' hw-selected':''));
        locate(node,m.x+(i-(group.length-1)/2)*.21,m.y+(i-(group.length-1)/2)*.11);
        icon(node,m.slug);const seconds=Math.ceil(m.remaining);
        const name=m.slug==='sapling'?'成熟苗':objectType[m.kind].name;
        node.append(make('small','',seconds+'s'));node.setAttribute('aria-label',name+'，剩余 '+seconds+' 秒');node.dataset.id=m.id;
        if(paused)node.style.animationPlayState='paused';objects.append(node);
      }
    }
    function setCursor(x,y){
      cursor={x,y};
      if(selectedCell)selectedCell.classList.remove('hw-cursor');
      selectedCell=cells[y*model.board[0].length+x];selectedCell.classList.add('hw-cursor');
    }
    function render(force=false){
      if(destroyed)return;
      const state=model.snapshot(),active=state.marks.filter(m=>m.element===element);
      const key=[element,picked,moveId,action,...active.map(m=>[m.id,m.x,m.y,m.slug,Math.ceil(m.remaining),m.expiring].join('/')),
        ...state.enemies.map(e=>[e.id,e.hp,e.rootRemaining>0,...Object.entries(e.effects).map(([c,v])=>c+Math.ceil(v)+(v<=2?'!':''))].join('/'))].join('|');
      if(!force&&key===lastPaint)return;lastPaint=key;
      if(moveId&&!active.some(m=>m.id===moveId))moveId=null;
      putMarkers(state);
      if(element==='poison'){
        if(state.enemies.length!==targetButtons.size||state.enemies.some(e=>!targetButtons.has(e.id)))buildUnits(state);
        if(!state.enemies.some(e=>e.id===picked)){picked=state.enemies[0]?.id??null;stateMessage('');}
        for(const e of state.enemies){
          const u=unitNodes.get(e.id);if(!u)continue;
          u.fill.style.width=(e.hp/e.maxHp*100)+'%';u.hp.title=e.name+'，生命 '+e.hp+' / '+e.maxHp;
          u.n.classList.toggle('hw-defeated',e.hp===0);u.n.classList.toggle('hw-rooted',e.rootRemaining>0);
          u.pick.title=u.hp.title;u.pick.setAttribute('aria-label','选择'+u.hp.title);
          u.pick.setAttribute('aria-pressed',String(e.id===picked));targetButtons.get(e.id).setAttribute('aria-pressed',String(e.id===picked));
          u.effects.replaceChildren();
          for(const color of ['green','purple']){
            const remaining=e.effects[color];if(remaining===undefined)continue;
            const chip=make('span','hw-drug'+(remaining<=2?' hw-lastbeat':''));chip.dataset.color=color;
            const label=color==='green'?'绿药':'紫药',secs=Math.ceil(remaining);chip.title=label+'剩余 '+secs+' 秒';
            chip.setAttribute('aria-label',chip.title);icon(chip,'poison-'+color);chip.append(make('span','',String(secs)));
            if(paused)chip.style.animationPlayState='paused';u.effects.append(chip);
          }
        }
        const target=state.enemies.find(e=>e.id===picked);
        count.textContent=target?target.name+' '+target.hp+' / '+target.maxHp:'';
        if(!target){for(const b of modeButtons.values())b.disabled=true;}else{
          const colors=Object.keys(target.effects).length;
          for(const [cmd,b] of modeButtons){
            const disabled=target.hp===0 || (cmd==='3'&&!colors)||(cmd==='8'&&colors!==2)||(cmd==='clear'&&!colors&&target.rootRemaining<=0);
            b.disabled=disabled;
          }
        }
      }else{
        const type=element==='fire'?'火种':element==='forest'?'苗株':'地钉';
        count.textContent=type+' '+active.length+' / '+(element==='lightning'?2:3);
        for(const [key,b] of modeButtons)b.setAttribute('aria-pressed',String(action===key));
      }
    }
    function addColorOrCast(cmd){
      if(cmd==='clear'){model.clearColors(picked);stateMessage('已清除所选目标的药色与定身。')}
      else if(cmd==='green'||cmd==='purple'){
        const ok=model.applyColor(picked,cmd);stateMessage(ok?(cmd==='green'?'绿药':'紫药')+'已挂到所选目标，6 秒后消退。':'该目标已倒下，可重置后再试。');
      }else{
        const res=model.castPoison(Number(cmd),picked);
        if(!res.ok){
          const reasons={target:'先选存活的敌人。',any:'3 号至少需要一种药色。',both:'8 号需要所选目标同时带有绿药和紫药。',range:'目标超出本级施法距离。'};
          stateMessage(reasons[res.reason]||'现在不能引爆。');
        }else{
          const names=new Map(model.snapshot().enemies.map(e=>[e.id,e.name]));
          const hits=res.hits.map(h=>names.get(h.target)+'受到 '+h.amount+' 点伤害');
          const rooted=Number(cmd)===3&&model.snapshot().enemies.some(e=>e.id===picked&&e.rootRemaining>0)?'，并定身 0.8 秒':'';
          stateMessage(hits.join('，')+rooted+'。');
        }
      }
      render(true);
    }
    function useCell(x,y){
      setCursor(x,y);const state=model.snapshot();
      if(element==='poison'){
        const e=state.enemies.find(e=>e.x===x&&e.y===y);if(e)chooseTarget(e.id);
        else stateMessage('点击敌人甲或乙，再给所选目标挂药。');return;
      }
      const hit=state.marks.filter(m=>m.element===element&&m.x===x&&m.y===y).at(-1);
      if(action==='remove'){
        if(hit)model.removeMark(hit.id);
        stateMessage(hit?'该地块上的标记已清除。':'这格没有可清除的己方标记。');
      }else if(action==='move'){
        if(!moveId){
          if(hit){moveId=hit.id;stateMessage('已选火种。点目的地挪动，原有到期时间会保留。');}
          else stateMessage('先点地图上的一枚火种。');
        }else{
          const res=model.moveFire(moveId,x,y);
          if(res.ok){moveId=null;stateMessage(res.extinguished?'火种遇水熄灭。':'火种已移动，剩余秒数没有刷新。');}
          else if(!state.marks.some(m=>m.id===moveId)){moveId=null;stateMessage('所选火种已到期。');}
          else stateMessage('实墙或地图边界挡住了移动，请另选地格。');
        }
      }else{
        const res=model.place(action,x,y);
        if(!res.ok)stateMessage('请选择普通地或草格放置已落地的标记。');
        else{
          const m=model.snapshot().marks.find(v=>v.id===res.id);
          stateMessage(objectType[m.kind].name+'已放置在'+tileNames[model.terrain(x,y)]+'，剩余 '+Math.ceil(m.remaining)+' 秒。'+(res.replaced?'已替换最早的同类标记。':''));
        }
      }
      render(true);
    }
    let initialized=false;
    function focus(next,force=false){
      if(!supported.includes(next))return false;
      if(initialized&&next===element&&!force)return true;
      initialized=true;
      element=next;moveId=null;action=config[element].tools[0][0];
      const state=model.snapshot();
      if(!state.enemies.some(e=>e.id===picked))picked=state.enemies[0]?.id??null;
      title.textContent=config[element].title;hint.textContent=config[element].hint;
      buildUnits(state);modeButtons.clear();modes.replaceChildren();
      targetSelect.hidden=element!=='poison';
      for(const [cmd,label] of config[element].tools){
        const b=button(label,()=>{
          if(element==='poison'){addColorOrCast(cmd);return}
          action=cmd;moveId=null;stateMessage(cmd==='move'?'先点要移动的火种。':cmd==='remove'?'点地图上的标记来清除。':'点选可站立的地格。');render(true);
        });
        modeButtons.set(cmd,b);modes.append(b);
      }
      stateMessage('');setCursor(cursor.x,cursor.y);render(true);return true;
    }
    function reset(){model.reset();picked=model.snapshot().enemies[0]?.id??null;moveId=null;previous=null;accum=0;focus(element,true);stateMessage('训练地图已重置。')}
    function advance(seconds){model.advance(seconds);render()}
    function setLevel(n){model.setLevel(n);render(true)}
    board.addEventListener('keydown',e=>{
      if(e.ctrlKey||e.altKey||e.metaKey)return;
      const steps={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
      if(Object.prototype.hasOwnProperty.call(steps,e.key)){
        e.preventDefault();e.stopPropagation();const [dx,dy]=steps[e.key];
        setCursor(Math.max(0,Math.min(model.board[0].length-1,cursor.x+dx)),Math.max(0,Math.min(model.board.length-1,cursor.y+dy)));
      }else if((e.key==='Enter'||e.key===' ')&&e.target===board){
        e.preventDefault();e.stopPropagation();useCell(cursor.x,cursor.y);
      }
    });
    root.addEventListener('keydown',e=>{
      if(e.ctrlKey||e.altKey||e.metaKey||element!=='poison'||!['3','8'].includes(e.key))return;
      e.preventDefault();e.stopPropagation();if(!e.repeat)addColorOrCast(e.key);
    });
    function tick(ms){
      if(destroyed)return;
      if(previous!==null&&!paused){accum+=(ms-previous)/1000;if(accum>=.1){advance(accum);accum=0}}
      previous=ms;frameId=view.requestAnimationFrame(tick);
    }
    function destroy(){
      if(destroyed)return;destroyed=true;if(frameId!==null)view.cancelAnimationFrame(frameId);
      root.remove();
    }
    picked=model.snapshot().enemies[0]?.id??null;
    focus(element);if(schedule)frameId=view.requestAnimationFrame(tick);
    return {focus,reset,advance,setLevel,destroy,model};
  }
  return {createWorld,mount,elements:supported.slice()};
});
