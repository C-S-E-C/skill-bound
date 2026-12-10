// A cast storyboard for the offline gallery. This module never applies damage, heals, or resource changes.
// Entries are visual event boundaries in seconds. A slash separates the phase from its viewing interval.
// Persistent world visuals can overlap the next event. Each route depicts one clearly defined outcome.
(function(root){'use strict';
const table={
 pitch_rivet:'flight/.85 land/1.15',wick_fuse:'first/.65 span/1.35 burn/1',kiln_run:'dash/dash path/.8 haste/1.2',clinker_grate:'hold/1.35 spent/1.05',bellows_kick:'fan/.32 push/.8',edge_quench:'charge/1.1 hit/.8',forge_tongs:'warn/.8 clamp/.22 pull/.85',foundry_reprise:'warn/1.2 blast/.85',
 runner_ice:'sled/.95 ice/1.3',mirror_prism:'mirror/2.6',split_spectrum:'straight/.26 bend/.9',skate_carve:'double/dash shield/1.1',crack_fan:'sweep/.4 crack/.7',ice_shutter:'door/1 turn/1.25',thaw_cache:'melt/.35 store/.9 heal/1',white_fault:'warn/1.25 burst/.9',
 red_terminal:'flight/.85 peg/1.2',blue_terminal:'warn/.8 peg/.25 slow/1.15',wire_test:'warn/.9 arc/.85',pole_reverse:'warn/.7 swap/1.05',ground_bus:'hold/1.1 stop/.42 counter/.85',arc_ferry:'warn/.6 land/.95',charge_relay:'first/.45 direct/.95',delta_breaker:'warn/1.5 close/.85',
 weather_vane:'vane/1.3 haste/1.1',bank_shot:'shot/arrow',lee_pocket:'guard/.9 store/.65 fire/.95',kite_tack:'board/.6 duo/slide',whistle_stake:'warn/.8 pulse/.9',umbrella_pivot:'sweep/.34 push/.85',return_fletch:'out/outArrow back/outArrow',monsoon_loom:'warn/.8 fire/.4 warn/.8 fire/.4 warn/.8 fire/.4',
 tide_gauge:'ready/1.2 heal/1',pressure_valve:'charge/.7 shot/1.05',eddy_buoy:'out/.9 heal/.22 back/1 catch/.75',sluice_bridge:'road/road',lock_chamber:'open/1.35 close/.95',undertow_hook:'warn/1 pull/.86',ballast_drop:'splash/.35 dash/1',estuary_release:'warn/1.3 wave/1.15',
 borrow_pose:'stand/1.15 slash/.75',blindside_fold:'warn/.7 strike/.8',shadow_debt:'mark/3 settle/.85',scissor_lane:'line/1.35 snap/.95',decoy_swap:'decoy/1.25 swap/.28 shield/.95',cutout_hunt:'hunt/2.7',still_shutter:'hold/1.45 arrive/.9',last_double:'clones/.85 left/.6 right/.85',
 relay_lamp:'lamp/1.05 carry/1.2 meet/1.05',mirror_elbow:'scan/1 seen/mirror',mercy_pact:'mark/4 heal/.95',lantern_ferry:'ready/.6 land/.85',window_beam:'straight/.25 split/.85',path_tithe:'draw/1.8 hold/1.5 heal/.9',dawn_prism:'first/.95 pass/.9',beacon_procession:'gates/2.4 reward/.85',
 bearing_arch:'wall/1.45 bump/1.05',weight_tile:'plates/1.4 jump/.9',quarry_split:'warn/.8 rift/4 cross/.35',salvage_block:'salvage/.38 shield/.65 pickup/1.05',hinge_ramp:'ramp/1.15 air/.85',shard_schedule:'pickup/1.15 guard/1.15',mass_anchor:'brace/1.5 shock/.9',continental_joint:'warn/1.5 close/.55 debris/1.45',
 buried_cache:'bury/1.65 dig/.95',sifting_gale:'fan/.74 grass/1.15 slow/1.65',grit_rail:'shot/1',slip_dune:'cache/.8 land/.35 shield/.85',sediment_layers:'walk/4 shield/1.15',tumbler_trap:'ridge/1.35 slide/.48 root/.85',relic_survey:'scan/.55 flag/1.1 dismantle/.8',buried_city:'warn/1.4 rise/.9',
 nursery_node:'sprout/2 grown/.25 heal/1.05',grafting_tape:'vine/1.35 cross/.9',burr_post:'stick/1 jump/1',root_junction:'warn/.7 heal/1',thorn_clasp:'shot/.7 tag/1 root/.95',canopy_ration:'carry/6 ground/1.1',pollen_clock:'mark/3 bloom/.9',orchard_succession:'canopy/1.05 hide/canopy',
 frame_stylus:'flight/.8 record/2 echo/.85',return_bookmark:'hold/1.5 back/.85',deferred_balance:'hold/4 pay/3.5',appointment_bell:'warn/2 ring/.3 root/.85',splice_cut:'cut/.38 cancel/.8',path_reel:'record/2.5 ready/1 speed/1',interval_coupon:'carry/2 done/.95',edit_deadline:'warn/2 blast/.85',
 paired_tiles:'warn/1.2 arrive/.95',one_sided_gate:'gate/1.2 reflect/.7',triangle_seam:'line/1.35 cross/.95',hinged_bridge:'road/road',axis_mirror:'confirm/1.1 swap/1',pocket_shelf:'open/.95 store/.65 shot/.95',coordinate_tack:'tag/1.1 break/.8',quadrant_rotation:'warn/2 rotate/1.1',
 lamp_contract:'linked/4.85',tithe_wisp:'travel/1 heal/.85',soul_ferry:'boat/.65 channel/.8 land/1',phantom_decoy:'lure/.7 redirect/1.2',spirit_scales:'channel/1 pay/.95',mourning_ribbon:'trail/2.4 wait/1 root/.7',last_candle:'guard/1.5 shield/1.15',five_lantern_trial:'lights/2.5 hit/.95',
 verdant_sample:'shot/.85 mark/1.1',violet_ampoule:'arc/.8 splash/.25 mark/1.05',cross_assay:'hit/.3 root/.8',reclaim_still:'station/1.2 heal/.9',indicator_strip:'strip/1 seen/4.5',precipitate_coat:'take/.45 shield/1.25',fraction_selector:'fan/.45 heal/.85',chain_reactor:'first/.55 jump/1',
 minting_die:'warn/.3 hit/.85',fixed_deposit:'bank/5 award/1.2',auction_gavel:'auction/3 heal/1.1',pawn_armor:'shield/4 refund/.9',toll_turnstile:'gate/1.35 toll/.95',forward_warrant:'warn/2 sweep/.95',escorted_purse:'travel/1 heal/.85',vault_redemption:'warn/1.8 blast/.95'
};
const notes={
 edge_quench:'本轮选择强化普攻。回火治疗是另一个选择，可单独查看。',skate_carve:'本轮从冰面起步，生成双轨。普通地面的单轨可单独查看。',charge_relay:'本轮两名队友在普通接力距离内，直接传递。借钉接力可单独查看。',kite_tack:'本轮队友在起飞前主动靠近，登上纸鸢。单人起飞可单独查看。',eddy_buoy:'本轮去程碰到队友，返程回到施术者。系留是另一种返程结果。',mercy_pact:'本轮没有跌破急救线，4 秒到期后显示治疗。',salvage_block:'拆件时给施术者护盾，原地留下可拾取的修补块。',deferred_balance:'演练假定缓伤钟期间已有欠血。读条结束后每秒亮一次，一共四次。',mass_anchor:'演练条件为锚定期间受到一次击退，蓄力后再按释放。',foundry_reprise:'本轮选择预警满 1.2 秒时主动引爆。',thorn_clasp:'本轮挂钩后敌人走近成熟苗。',fixed_deposit:'本轮守住金库 5 秒，队友在金库旁领取护盾。',pawn_armor:'本轮护盾保持到期，退回本金。',auction_gavel:'本轮拍卖圈内己方占优，落槌时显示友方治疗。',last_candle:'本轮角色站在烛圈内，演示敌方致命一击触发保命盾。',cross_assay:'本轮目标同时带有两种药色。',coordinate_tack:'本轮敌人在钉子失效前尝试位移，在起点被打断。',pressure_valve:'本轮按住 0.7 秒后释放水团。',canopy_ration:'本轮存在尚未吃完的果实，6 秒到期后落地。',relic_survey:'本轮其他队友走到旗旁，在原地互动 0.6 秒。',grafting_tape:'本轮演示一名敌人跨过两株苗之间的藤线。',toll_turnstile:'本轮对手从闸门的一侧走到另一侧。',shadow_debt:'本轮演示已记录伤害的墨印在 3 秒到期时结算。',monsoon_loom:'三道箭廊依次出现，每一道都先预警 0.8 秒。'
};
const untouched=new Set(['lamp_contract','tithe_wisp','escorted_purse','quarry_split','sluice_bridge','hinged_bridge']);
const p=(x,y)=>({x,y}),copy=u=>p(u.x,u.y),dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y),mix=(a,b,k)=>p(a.x+(b.x-a.x)*k,a.y+(b.y-a.y)*k),sat=n=>Math.max(0,Math.min(1,n)),eps=1e-7;
function plan(profile,skill,rank=1){
 const id=profile.id,lv=rank-1,r=skill.area.values[lv],s=(i)=>skill.stats[i]?.values[lv]||0;
 const variable={dash:r/6,arrow:r/8,slide:r/(s(0)||6),outArrow:r/9,road:id==='sluice_bridge'?s(1)+.5:s(0)+.5,mirror:6+s(0)+.35,canopy:Math.max(.6, .6+s(1)-1.05+.45)};
 let t=0;const stages=table[id].split(' ').map(pair=>{const [key,v]=pair.split('/'),duration=Number(v)||variable[v],ix=profile.phases.findIndex(f=>f.id===key);if(ix<0||!Number.isFinite(duration)||duration<=0)throw Error('Unknown gallery event '+id+' '+key);const res={id:key,index:ix,at:t,end:t+duration,label:profile.phases[ix].label};t+=duration;return res;});
 return {stages,duration:t,note:notes[id]||''};
}
function at(sc,key){const b=sc.bindings[key];return b?.point||(b?.actor!=null?sc.units[b.actor]:sc.units[key]);}
function set(sc,key,q){if(q&&Number.isFinite(q.x)&&Number.isFinite(q.y)){const a=at(sc,key);if(a){a.x=q.x;a.y=q.y;}}}
function aim(actor,b){return Math.atan2(b.y-actor.y,b.x-actor.x)}
function place(sc,k,q){const a=at(sc,k);if(!a||!q)return;if(dist(a,q)>.001)a.facing=aim(a,q);set(sc,k,q);}
function base(sc,k,q){if(!sc.units[k])return;place(sc,k,q);sc.initial[k]=copy(q);}
const helperRoles={wick_fuse:['enemy'],scissor_lane:['enemy'],triangle_seam:['enemy'],toll_turnstile:['enemy'],grafting_tape:['enemy'],tumbler_trap:['enemy'],ground_bus:['ally'],buried_cache:['ally'],salvage_block:['ally'],beacon_procession:['ally'],mass_anchor:['enemy'],relic_survey:['ally'],path_tithe:['ally'],relay_lamp:['ally2'],weight_tile:['ally','enemy'],shard_schedule:['ally'],five_lantern_trial:['enemy']};
// Stable fixture positions on open soil allow a viewer to see the example without leaking hidden actors in unrelated scenes.
function prepare(sc,profile,skill){
 const id=profile.id,g={},u=sc.units;
 for(const k of (helperRoles[id]||[]))sc.participants?.add(k);
 for(const [k,b] of Object.entries(profile.bindings)){if(b.type==='entity'&&b.fixture&&sc.units[b.fixture])sc.participants?.add(b.fixture);}
 for(const k of ['ally','ally2','enemy','enemy2','enemy3'])if(sc.participants.has(k))base(sc,k,({ally:p(8,3.4),ally2:p(10.4,2.95),enemy:p(9.45,5.6),enemy2:p(11.4,3.2),enemy3:p(13.4,2.8)})[k]);
 const pos=k=>at(sc,k);
 if(id==='spirit_scales'){u.caster.hp=850;u.ally.hp=400;}
 if(id==='edit_deadline'){// Marks captured at cast retain their original coordinates and visibility.
   for(const [k,b] of Object.entries(profile.bindings))if(b.captureFrom&&sc.bindings[k]?.point){const v=pos(b.captureFrom);if(v)set(sc,k,copy(v));}
   if(!sc.bindings.snap2)base(sc,'enemy2',p(11.5,5.5));
 }
 for(const [k,b] of Object.entries(profile.bindings)){
  if(b.type==='snapshot'&&b.captureFrom&&id!=='edit_deadline'&&sc.bindings[k]){const unit=pos(b.captureFrom)||u[b.fixture];if(unit&&!unit.worldObject)set(sc,k,unit);}
 }
 if(id==='relay_lamp'){base(sc,'ally',p(6,2.5));base(sc,'ally2',p(9.25,3.4));}
 if(id==='tide_gauge')base(sc,'caster',p(3.5,5.5));
 if(id==='fixed_deposit'||id==='auction_gavel'||id==='reclaim_still'||id==='nursery_node'){const center=pos('postA')||pos('plant')||pos('aim');if(center)base(sc,'ally',p(center.x+1,center.y-.55));}
 if(id==='edge_quench'||id==='splice_cut'){base(sc,'enemy',p(6.6,5.35));set(sc,'hit',u.enemy);}
 if(id==='canopy_ration')set(sc,'hit',u.caster);
 if(id==='pitch_rivet'||id==='red_terminal')set(sc,id==='pitch_rivet'?'postA':'red',u.enemy);
 if(id==='blue_terminal'){set(sc,'aim',u.enemy);set(sc,'blue',u.enemy);}
 if(id==='forge_tongs'||id==='undertow_hook'){set(sc,'oldTarget',u.enemy);}
 if(id==='charge_relay'){base(sc,'ally',p(7.3,4.3));base(sc,'ally2',p(10.3,3.2));}
 if(id==='window_beam'){const o=copy(u.caster),m=p(8,o.y),e=p(14,o.y);for(const [k,v] of Object.entries({origin:o,hit:m,postA:m,fixedA:p(m.x,m.y-.44),fixedB:p(e.x,e.y-.44),fixedC:p(m.x,m.y+.44),fixedD:p(e.x,e.y+.44)}))set(sc,k,v);}
 if(id==='beacon_procession'){for(const [i,k] of ['postA','postB','postC'].entries())set(sc,k,p(6.2+i*3,3.15));base(sc,'ally',p(4.3,3.15));set(sc,'hit',pos('postC'));}
 if(id==='buried_cache'){const q=pos('postA');base(sc,'ally',p(q.x-.8,q.y-.5));}
 if(id==='last_double'){set(sc,'cloneA',p(5.4,4.15));set(sc,'cloneB',p(5.4,6.25));set(sc,'end',u.enemy);}
 if(id==='five_lantern_trial'){base(sc,'caster',p(9.4,5.4));base(sc,'enemy',p(8.35,4.8));let rad=skill.area.values[sc.rank-1];for(const [j,k] of ['postA','postB','postC','postD','postE'].entries()){let a=-Math.PI/2+2*Math.PI*j/5;set(sc,k,p(u.caster.x+Math.cos(a)*rad,u.caster.y+Math.sin(a)*rad));}}
 if(id==='ground_bus'){const a=p(8.5,3.5),b=p(8.5,7.0);set(sc,'fixedA',a);set(sc,'fixedB',b);set(sc,'hit',p(8.5,5.1));base(sc,'ally',p(6.1,5.1));}
 if(id==='runner_ice'){const a=copy(u.caster),b=copy(u.enemy);set(sc,'fixedA',a);set(sc,'fixedB',mix(a,b,.5));set(sc,'fixedC',b);}
 if(id==='spirit_scales'&&sc.bindings.carrier)sc.bindings.carrier.actor='ally';
 if(id==='weight_tile'){set(sc,'postA',p(6.3,4.2));set(sc,'postB',p(7.9,6.2));set(sc,'aim',p(8.8,5.45));base(sc,'caster',p(5.7,4.2));base(sc,'ally',p(7.9,7.2));base(sc,'enemy',p(9.05,5.45));}
 if(id==='continental_joint'){for(const [k,v] of Object.entries({fixedA:p(5,3.4),fixedB:p(14,3.4),fixedC:p(5,6.4),fixedD:p(14,6.4),hit:p(8.8,4.95)}))set(sc,k,v);}
 if(id==='arc_ferry'){base(sc,'caster',p(5,4.8));set(sc,'red',u.caster);set(sc,'blue',p(11.5,3.2));set(sc,'landing',pos('blue'));}
 if(id==='root_junction'){base(sc,'caster',p(5,4.8));set(sc,'plant',u.caster);set(sc,'plantB',p(10.2,3.45));}
 if(id==='blindside_fold'){set(sc,'behind',p(u.enemy.x-.74,u.enemy.y));}
 if(id==='hinge_ramp'){set(sc,'postA',p(6.1,3.4));set(sc,'landing',p(10,3.4));base(sc,'ally',p(4.2,3.4));}
 if(id==='shard_schedule')set(sc,'hit',p(7.15,3.5));
 if(id==='last_candle')set(sc,'oldCaster',u.caster);
 if(id==='quadrant_rotation'){sc.participants.add('enemy');set(sc,'aim',p(9,4.8));}
 if(id==='relic_survey'){set(sc,'postA',p(8.7,3.5));set(sc,'aim',pos('postA'));}
 if(id==='tumbler_trap'){set(sc,'fixedA',p(6.6,4.6));set(sc,'fixedB',p(10.5,4.6));}
 if(id==='decoy_swap'){set(sc,'cloneA',u.caster);}
 if(id==='reclaim_still')base(sc,'ally',p(4.2,4));
 if(id==='auction_gavel')base(sc,'enemy',p(14.2,7.7));
 if(id==='path_tithe')base(sc,'ally',p(4.5,5));
 g.starts={};for(const [k,v] of Object.entries(u))g.starts[k]=copy(v);g.snap={};for(const k of Object.keys(profile.bindings)){const q=pos(k);if(q&&Number.isFinite(q.x))g.snap[k]=copy(q);}
 return g;
}
function sample(sc,profile,skill,g,route,i){
 const st=route.stages[i],k=st.id,id=profile.id,u=sc.units,f=sat((sc.t-st.at)/(st.end-st.at)),s=sc.t-st.at,rank=sc.rank-1,A=k=>at(sc,k),v=k=>g.snap[k]||g.starts[k],range=skill.area.values[rank];
 const mov=(who,a,b,v=f)=>{if(!sc.manual&&a&&b){const q=mix(a,b,sat(v));if(!sc.wall||!root.ArenaFixtures?.walls?.(A(who)||a,q,true))place(sc,who,q);}};
 const put=(who,q)=>set(sc,who,q),fixed=(who,q)=>{if(!sc.manual&&q)place(sc,who,q);};
 const stable=k=>fixed(k,g.starts[k]);
 const proj=(from,to,frac=f,key='shot')=>{const a=A(key);if(a&&from&&to){a.alive=true;a.hp=1;a.facing=aim(from,to);const q=mix(from,to,sat(frac));if(sc.wall&&root.ArenaFixtures?.walls?.(from,q,true)){a.alive=false;a.hp=0;}else put(key,q);}};
 // The sampled projectile must begin at its release event, even when the cast had a long preparation.
 if(k==='shot'||k==='flight'||k==='sled'||k==='wave'||k==='arc'||k==='fire'||k==='pulse'){
  if(!['bank_shot','monsoon_loom','return_fletch'].includes(id)&&A('shot')){
    const orig=k==='pulse'?v('aim'):v('caster'),end=id==='violet_ampoule'?v('aim'):id==='runner_ice'?v('fixedC'):id==='estuary_release'?p(Math.min(18.8,orig.x+range),orig.y):id==='whistle_stake'?v('end'):v('enemy');
    proj(orig,end);if(id==='violet_ampoule'&&A('shot').alive)A('shot').y-=Math.sin(Math.PI*f)*1.05;
  }
 }
 if(['pitch_rivet','red_terminal','runner_ice','verdant_sample','violet_ampoule','minting_die','appointment_bell','blue_terminal','five_lantern_trial'].includes(id))stable('enemy');
 if(id==='violet_ampoule'||id==='appointment_bell')put('aim',v('enemy'));
 if(id==='bellows_kick'&&k==='push')mov('postA',v('postA'),p(v('postA').x+skill.stats[1].values[rank],v('postA').y),f);
 if(id==='edge_quench'&&k==='hit')put('hit',A('enemy'));
 if(id==='forge_tongs'||id==='undertow_hook'){const old=v('oldTarget'),to=id==='forge_tongs'?p(7.15,4.25):v('caster');if(old){if(k==='pull')mov('enemy',old,to,Math.min(1,sc.t-st.at)*1.6);else fixed('enemy',old);}}
 if(id==='wire_test'||id==='delta_breaker'){const a=A('red'),b=A('blue');if(a&&b)fixed('enemy',id==='wire_test'?mix(a,b,.5):p((v('caster').x+a.x+b.x)/3,(v('caster').y+a.y+b.y)/3));}
 if(id==='charge_relay'||id==='spirit_scales'){stable('ally');stable('ally2');}
 if(id==='ground_bus'){const a=v('ally'),q=A('hit');if(k==='hold')mov('ally',a,q);else fixed('ally',q);}
 if(id==='arc_ferry')fixed('caster',k==='warn'?v('red'):v('blue'));
 if(id==='clinker_grate'){const mid=mix(A('fixedA'),A('fixedB'),.5);put('hit',mid);}
 if(id==='weather_vane'||id==='tide_gauge'||id==='shard_schedule'||id==='reclaim_still'){const who=id==='tide_gauge'?'caster':'ally',to=A(id==='shard_schedule'?'hit':'postA');if(i===0)mov(who,g.starts[who],to);else fixed(who,to);}
 if(id==='eddy_buoy'){stable('ally');stable('caster');if(k==='out')proj(v('caster'),v('ally'));else if(k==='back')proj(v('ally'),v('caster'));}
 if(id==='umbrella_pivot'){if(i===0)stable('enemy');else mov('enemy',v('enemy'),p(v('enemy').x+skill.stats[1].values[rank],v('enemy').y));}
 if(id==='lock_chamber'){const a=A('postA'),b=A('postC');if(i===0)fixed('enemy',p(8.8,6));else if(a&&b)mov('enemy',p(8.8,6),p(8.8,(a.y+b.y)/2),Math.min(1,s/.65));}
 if(id==='ballast_drop'){let end=p(Math.min(18.5,v('caster').x+range),v('caster').y);if(k==='dash'){mov('caster',v('caster'),end);let pts=[];for(let j=0;j<=12;j++)pts.push(mix(v('caster'),A('caster'),j/12));sc.paths.trail=pts;}}
 if(id==='borrow_pose'||id==='last_double')put('end',u.enemy);
 if(id==='blindside_fold'&&k==='strike')fixed('caster',v('behind'));
 if(id==='decoy_swap'||id==='return_bookmark'||id==='still_shutter'){const who=id==='still_shutter'?'ally':'caster',home=g.starts[who],end=p(home.x+2.25,home.y-1.2);
  if(i===0)mov(who,home,end);else{fixed(who,home);if(id==='decoy_swap')put('cloneA',end);else put('landing',home);}}
 if(id==='relay_lamp'){const home=v('postA'),end=v('ally2');stable('ally2');if(k==='lamp')mov('ally',v('ally'),home);if(k==='carry')mov('ally',home,end);if(k==='meet')fixed('ally',end);}
 if(id==='lantern_ferry'){const home=v('caster'),q=v('postA');if(i===0){fixed('caster',home);fixed('ally',p(home.x,home.y+.65));}else{fixed('caster',q);fixed('ally',p(q.x,q.y+.65));}}
 if(id==='beacon_procession'){if(k==='gates')mov('ally',v('ally'),v('postC'));else{fixed('ally',v('postC'));put('hit',v('postC'));}}
 if(id==='hinge_ramp'){const a=v('postA'),b=v('landing');if(k==='ramp')mov('ally',v('ally'),a);else mov('ally',a,b);}
 if(id==='weight_tile'){if(i===0){mov('caster',g.starts.caster,v('postA'));mov('ally',g.starts.ally,v('postB'));}else{fixed('caster',v('postA'));fixed('ally',v('postB'));}stable('enemy');}
 if(id==='salvage_block'){if(k==='pickup')mov('ally',v('ally'),v('hit'));else stable('ally');}
 if(id==='buried_cache'){if(i===0)mov('ally',v('ally'),v('postA'),s/.55);else fixed('ally',v('postA'));}
 if(id==='slip_dune'&&i>=1){fixed('caster',v('postA'));put('landing',v('postA'));}
 if(id==='relic_survey'){if(k==='flag')mov('ally',v('ally'),v('postA'),s/.5);else if(k==='dismantle')fixed('ally',v('postA'));}
 if(id==='sediment_layers'){let z=Math.min(1,sc.t/4)*Math.PI*1.45;fixed('caster',p(v('caster').x+Math.sin(z)*1.05,v('caster').y+(1-Math.cos(z))*1.05));}
 if(id==='continental_joint'){const r=k==='close'?sat(s/.55):0;for(const [a,b,c] of [['postA','fixedA','fixedC'],['postB','fixedB','fixedD'],['postC','fixedC','fixedA'],['postD','fixedD','fixedB']])put(a,mix(v(b),v(c),r*.5));}
 if(id==='monsoon_loom'){const n=Math.floor(i/2),a=p(4.5,3.35+n*1.55),b=p(13.5,3.35+n*1.55);put('fixedA',a);put('fixedB',b);}
 if(id==='grafting_tape'||id==='scissor_lane'||id==='toll_turnstile'||id==='triangle_seam'||id==='wick_fuse'||id==='tumbler_trap'||id==='bearing_arch'){
   const [a,b]=id==='grafting_tape'?[A('plant'),A('plantB')]:[A('fixedA'),A('fixedB')];if(a&&b){
   const m=mix(a,b,.55),len=dist(a,b)||1,n=p((b.y-a.y)/len,(a.x-b.x)/len),from=p(m.x+n.x*1.7,m.y+n.y*1.7),to=p(m.x-n.x*.85,m.y-n.y*.85),j=id==='wick_fuse'?1:0;
   const stopped=id==='bearing_arch';if(i<j)fixed('enemy',from);else if(i===j)mov('enemy',from,m);else if(!stopped)mov('enemy',m,to,Math.min(1,(sc.t-route.stages[j].end)/.55));else fixed('enemy',p(m.x+n.x*.4,m.y+n.y*.4));
   const delta=p(b.x-a.x,b.y-a.y),side=q=>delta.x*(q.y-a.y)-delta.y*(q.x-a.x),curr=copy(u.enemy),ss=side(curr),prev=g.crossPrevious;
   if(!g.crossEvent&&prev&&Math.abs(ss)>1e-6&&prev.sign*ss<0){const q=mix(prev.q,curr,prev.sign/(prev.sign-ss)),x=((q.x-a.x)*delta.x+(q.y-a.y)*delta.y)/(len*len);
     if(x>=0&&x<=1&&i>=j)g.crossEvent={q,at:sc.t};}
   if(Math.abs(ss)>1e-6)g.crossPrevious={q:curr,sign:ss};
   if(stopped&&i>=j&&dist(curr,m)<.5&&!g.crossEvent)g.crossEvent={q:m,at:sc.t};
   put('hit',g.crossEvent?.q||m);}}
 if(id==='root_junction')fixed('caster',i===0?v('plant'):v('plantB'));
 if(id==='soul_ferry'){if(k==='land')fixed('ally',v('postA'));else stable('ally');}
 if(id==='thorn_clasp'&&i){const from=v('enemy'),to=p(8.1,3.4);if(k==='tag')mov('enemy',from,to);else fixed('enemy',to);}
 if(id==='frame_stylus'){if(i===0)stable('enemy');else if(k==='record')mov('enemy',v('oldTarget'),p(v('oldTarget').x+3.15,v('oldTarget').y-1.15));else fixed('enemy',p(v('oldTarget').x+3.15,v('oldTarget').y-1.15));}
 if(id==='coordinate_tack'){const q=v('enemy');stable('enemy');put('hit',q);}
 if(id==='cutout_hunt'){const q=v('caster'),z=v('enemy'),progress=sat((Math.min(sc.t,.7)+Math.max(0,sc.t-1.45))/1.95);proj(q,z,progress,'chaseEnemy');stable('enemy');if(!sc.manual)u.enemy.facing=sc.t>=.7&&sc.t<1.45?aim(u.enemy,q):aim(q,z);}
 if(id==='phantom_decoy'&&i>0)proj(v('enemy'),v('postA'),f,'chaseDecoy');
 if(id==='fixed_deposit'||id==='auction_gavel'||id==='nursery_node')stable('ally');
 if(id==='path_tithe'&&k==='hold'){const path=sc.paths.trail;if(path?.length)fixed('ally',path[Math.min(path.length-1,Math.floor(f*(path.length-1)))]);}
 if(id==='shadow_debt'||id==='pollen_clock'){const start=v('enemy');fixed('enemy',p(start.x-.78*Math.min(1,sc.t/2),start.y-.52*Math.min(1,sc.t/2)));}
 if(id==='mourning_ribbon'){const a=sc.paths.trail||[],last=a.filter(z=>z&&Number.isFinite(z.x)).at(-1),q=i===0?last:g.ribbonHit;
   if(i===0&&last){g.ribbonHit=copy(last);mov('enemy',v('enemy'),last,f);}else if(q){fixed('enemy',q);put('hit',q);}
 }
 if(['skate_carve','kiln_run','path_reel','path_tithe'].includes(id)&&['shield','haste','speed','heal'].includes(k)){const a=sc.paths.trail?.filter(x=>x&&Number.isFinite(x.x));if(a?.length){const q=id==='path_tithe'?a.at(-1):a[Math.floor(a.length*.6)];fixed('ally',q);}}
}
function start(sc,profile,skill){
 if(sc.playback)return sc.playback;
 const route=plan(profile,skill,sc.rank),id=profile.id;
 if(id==='lamp_contract'&&sc.mode==='grasslab')route.duration=8;
 if(id==='tithe_wisp')route.duration=2.7;if(id==='escorted_purse')route.duration=4.7;
 if(id==='quarry_split')route.duration=5.15;
 let i=0;const ownPhase=(team)=>id==='quarry_split'&&sc.quarryCase?.phase?sc.quarryCase.phase(team||'blue'):sc.phase();
 const view={stages:route.stages,duration:route.duration,note:route.note,current(team){const v=ownPhase(team);return profile.phases.find(f=>f.id===v)?.label||(v==='ended'?'演示已结束':'施放结束');}};
 sc.playback=view;if(untouched.has(id))return view;
 const tick=sc.tick.bind(sc),frame=sc.frame.bind(sc),g=sc.grassCase?{}:prepare(sc,profile,skill),pub=p=>p&&Number.isFinite(p.x)&&Number.isFinite(p.y);
 function update(){if(!sc.grassCase)sample(sc,profile,skill,g,route,i);}
 function enter(n){i=n;sc.setPhase(route.stages[i].index);update();}
 enter(0);
 sc.tick=(dt)=>{if(!Number.isFinite(dt)||dt<=0)return;let left=dt;
   while(left>eps){if(i+1<route.stages.length&&sc.t>=route.stages[i].end-eps){enter(i+1);continue;}
    const remaining=i+1<route.stages.length?route.stages[i].end-sc.t:Infinity,step=Math.min(left,remaining,.05);tick(step);left-=step;update();}
   if(i+1<route.stages.length&&sc.t>=route.stages[i].end-eps)enter(i+1);
 };
 function draw(ph,team,bindings=sc.bindings){return root.PixelFX.frame(profile,{active:true,phase:ph,actors:sc.units,bindings,paths:sc.paths,time:sc.t,elapsed:sc.t,rank:sc.rank,viewerTeam:team,visibility:key=>sc.visible(team,key)});}
 function mark(key,where,team,part,size=.45,rotation=0){if(!pub(where))return [];return [{type:'stamp',element:profile.element,skill:id,layer:-1,rank:sc.rank,glyph:key,part,x:where.x,y:where.y,size,rotation,kind:'marker',tint:({rock:'#edd2aa',sand:'#edd390',fire:'#ffad71',forest:'#afda82',wind:'#91e0cc',space:'#c8b5fa',gold:'#eacf6c',shadow:'#c1aff5',soul:'#a9d9ff',ice:'#99dfff',lightning:'#e7d3ff'})[profile.element]||'#e6e4c5'}];}
  sc.frame=(team)=>{if(sc.grassCase)return frame(team);const st=route.stages[i],phase=st.id,f=sat((sc.t-st.at)/(st.end-st.at));let out=frame(team),plus=[];
  if(sc.t>=route.duration+eps)return [];
  if(id==='deferred_balance'&&phase==='pay'&&((sc.t-4+eps)%1)>.39)return [];
  if(id==='five_lantern_trial'&&phase==='hit'){out=[];for(const key of ['postA','postB','postC','postD','postE'])out.push(...draw('hit',team,{...sc.bindings,postA:sc.bindings[key]}));}
  if(id==='buried_city'){
   out=[];const r=skill.area.values[sc.rank-1],a=p((20-r)/2,5.4),length=(r-2)/3;
   for(let j=0;j<3;j++){const x=a.x+j*(length+1),when=.16*j;if(phase==='rise'&&(sc.t-st.at<when||sc.t-st.at>when+.58))continue;
     const b={...sc.bindings,fixedA:{point:p(x,a.y)},fixedB:{point:p(x+length,a.y)}};out.push(...draw(phase,team,b));}
  }
  if(id==='cutout_hunt'){const q=at(sc,'chaseEnemy');if(out.length&&q){const off=.44*(1-f);out=out.flatMap(c=>c.type==='stamp'?[{...c,y:c.y-off,x:c.x-.22},c,{...c,x:c.x-.38,y:c.y+off}]:[c]);}}
  if(id==='deferred_balance'&&phase==='hold'&&sc.t>=3)out=[];
  if(id==='ice_shutter'&&phase==='turn'&&f<.55){const pivot=at(sc,'postA');if(pivot)plus.push(...mark('rivet',pivot,team,'hinge',.58));}
  if(id==='last_candle'&&phase==='guard'&&sc.t>.82&&sc.t<1.48&&sc.visible(team,'caster')){const t=sat((sc.t-.82)/.68);plus.push(...mark('arrow',mix(g.starts.enemy,sc.units.caster,t),team,'incoming',.7));}
  const incoming={clinker_grate:'hold',lee_pocket:'guard',one_sided_gate:'gate',pocket_shelf:'open',mass_anchor:'brace'};
  if(incoming[id]===phase){const a=id==='clinker_grate'||id==='one_sided_gate'?mix(at(sc,'fixedA'),at(sc,'fixedB'),.5):sc.units.caster;
   const from=p(a.x+(id==='one_sided_gate'?-1:1)*4,a.y);if(a&&sc.t>st.at+.12&&(id==='clinker_grate'||id==='one_sided_gate'||sc.visible(team,'caster')))plus.push(...mark('arrow',mix(from,a,sat((f-.08)/.92)),team,'incoming',.68,Math.atan2(a.y-from.y,a.x-from.x)));}
  if(id==='thorn_clasp'){const plant=p(8,3.2);plus.push(...mark('seed',plant,team,'plant',.88));}
  if(id==='forge_tongs'){plus.push(...mark('flame',p(7.15,4.25),team,'seed',.63));}
  if(id==='bellows_kick'&&phase==='fan'){plus.push(...mark('flame',g.snap.postA,team,'seed',.64));}
  if(id==='salvage_block'&&phase==='shield')plus.push(...draw('pickup',team));
  if(id==='bearing_arch'&&phase==='bump')plus.push(...draw('wall',team));
  if(id==='grafting_tape'&&phase==='cross')plus.push(...draw('vine',team));
  if(id==='triangle_seam'&&phase==='cross')plus.push(...draw('line',team));
  if(id==='toll_turnstile'&&phase==='toll')plus.push(...draw('gate',team));
  if(id==='scissor_lane'&&phase==='snap')plus.push(...draw('line',team));
  if(id==='relic_survey'&&phase==='dismantle'&&f<.5)plus.push(...draw('flag',team));
  if(id==='one_sided_gate'&&phase==='reflect')plus.push(...draw('gate',team));
  if(id==='blue_terminal'&&phase==='slow')plus.push(...draw('peg',team));
  if(id==='nursery_node'&&phase==='heal')plus.push(...draw('grown',team));
  if(id==='frame_stylus'&&phase==='record'&&f<.35){const anchor=g.snap.oldTarget;if(anchor)plus.push(...mark('spark',anchor,team,'hit',.75));}
  if(id==='monsoon_loom'&&phase==='fire'){for(let j=-2;j<=2;j++){const q=mix(at(sc,'fixedA'),at(sc,'fixedB'),f);q.y+=j*.30;plus.push(...mark('arrow',q,team,'volley',.63));}}
   const personalHitPhases={scissor_lane:'snap',grafting_tape:'cross',toll_turnstile:'toll',triangle_seam:'cross',bearing_arch:'bump',wick_fuse:'burn',tumbler_trap:'root'};
  // Keep public geometry visible but suppress contact traces tied to a unit which the observer cannot see.
  if(personalHitPhases[id]===phase&&(!g.crossEvent||(id!=='wick_fuse'&&!sc.visible(team,'enemy'))))out=[];
  if(id==='tumbler_trap'&&phase==='slide'&&!g.crossEvent)out=[];
  // Mark impact inside the radius already resolved by the renderer. Decorative shards do not extend attack range.
  const areaImpact=new Set(['blast','burst','echo','ring','strike','hit','close','land','jump','splash','crack','shock']);
  if(areaImpact.has(phase)){
   const hues={fire:['#fb9b58','#ffd995','flame'],ice:['#86d7f8','#e3f9ff','frost'],rock:['#d7b47c','#ffe1ab','rivet'],water:['#75ceda','#d0f0fa','swirl'],time:['#d7b97e','#ffe8ac','clock'],space:['#a291e0','#e4d5ff','spark'],gold:['#f4ba50','#ffe5a2','coin'],shadow:['#b09ad2','#e2cafa','claw'],poison:['#99c66f','#e5efbc','vial']},theme=hues[profile.element]||['#9cd7c6','#ebf9d9','spark'];
   const hubs=out.filter(c=>c.part==='hub'&&c.kind==='area');
   for(const hub of hubs){
     const l=profile.layers[hub.layer],rad=l.radiusByLevel?.[sc.rank-1]||l.radius||0;if(!rad)continue;
     const c0=copy(hub),width=l.width||.08,t=sat(f*1.3),n=id==='white_fault'?6:8;
     if(id==='white_fault'||profile.element==='rock'||profile.element==='fire'||profile.element==='gold'){
      for(let j=0;j<n;j++){const ang=Math.PI*2*(j+.13)/n,dirs=[ang,ang+.10*(j%2?1:-1),ang-.065*(j%2?1:-1)],pts=[c0],mult=.86+.10*Math.cos(j*1.9);
       for(let a=0;a<3;a++){const rr=rad*Math.min(1,t*1.9)*(a+1)/3*mult;pts.push(p(c0.x+Math.cos(dirs[a])*rr,c0.y+Math.sin(dirs[a])*rr));}
       plus.push({...hub,type:'path',points:pts,kind:'area',width:width*(id==='white_fault'?1.45:1.1),tint:j%2?theme[0]:theme[1],part:'impactSpoke'});}
     }
     const r=rad*(.12+.88*(1-(1-t)*(1-t)));if(f<.89){const ring=[];for(let j=0;j<=32;j++){const a=2*Math.PI*j/32;ring.push(p(c0.x+r*Math.cos(a),c0.y+r*Math.sin(a)));}
      plus.push({...hub,type:'path',points:ring,width:.09,tint:theme[1],kind:'area',part:'shockFront'});}
     for(let j=0;j<6;j++){const a=2*Math.PI*(j+.25)/6;const rr=r*(.72+.13*Math.sin(2*j));const q=p(c0.x+rr*Math.cos(a),c0.y+rr*Math.sin(a));
      if(f>.08&&f<.86)plus.push(...mark(theme[2],q,team,'impactDebris',Math.max(.2,.55*(1-t*.64)),a));}
   }
  }
  return [...plus,...out];
 };
 return view;
}
const api={plan,start,ids:Object.keys(table)};if(typeof module==='object'&&module.exports)module.exports=api;else root.SkillPlayback=api;
})(globalThis);
