/* Personal resources for the offline HUD. The host controls cooldowns and map collisions. */
(function install(root, build) {
  const api = build();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HudResources = api;
})(typeof globalThis === 'object' ? globalThis : this, function buildResources() {
  'use strict';
  const profiles = {
    water: ['潮量', '层', 1, 3, 1160],
    sand: ['砂量', '份', 0, 3, 1020],
    gold: ['筹码', '枚', 0, 6, 1400]
  };
  function create(element) {
    const [name, unit, initial, max, hp] = profiles[element] || ['', '', 0, 0, 0];
    return {element, name, unit, value: initial, max, hp, maxHp: hp, now: 0, nextId: 1,
      pending: {}, timers: {}, caches: [], lastResult: ''};
  }
  function reset(state) {
    const next = create(state.element);
    // Discard stale outcome buttons from before a reset.
    next.nextId = state.nextId + 1;
    Object.assign(state, next);
    return '已重置到开局状态，之前待结算的效果已取消。';
  }
  function rank(ctx) {return Math.max(1,Math.min(4,Math.trunc(Number(ctx.level || ctx.rank) || 1)));}
  function atLevel(values, ctx) {return values[rank(ctx)-1];}
  function credit(s, n) {
    const old = s.value;
    s.value = Math.min(s.max, s.value + n);
    const excess = n - (s.value - old);
    return s.name + ' +' + (s.value-old) + s.unit + (excess ? '，超出上限的' + excess + s.unit + '作废' : '') + '。';
  }
  function buy(s, n) {
    if (n < 0 || !Number.isInteger(n) || s.value < n) throw new Error('余额不足');
    s.value -= n;
  }
  function end(s, key) {delete s.pending[key];delete s.timers[key];}
  function schedule(s, key, seconds, done) {
    s.timers[key] = {at:s.now+seconds, seq:s.nextId++, done};
  }
  function begin(s, key, data, seconds, done) {
    end(s,key);
    const record = {token:s.nextId++, started:s.now, ...data};
    s.pending[key] = record;
    if (Number.isFinite(seconds)) schedule(s,key,seconds,() => {
      if (s.pending[key] !== record) return '';
      end(s,key);
      return done ? done(record) : '';
    });
    return record;
  }
  function tick(s, deltaSeconds) {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) return [];
    const target=s.now+deltaSeconds, logs=[];
    for (;;) {
      const due=Object.entries(s.timers).filter(([,v])=>v.at<=target+1e-9)
        .sort((a,b)=>a[1].at-b[1].at || a[1].seq-b[1].seq)[0];
      if (!due) break;
      const [key, timer]=due;
      delete s.timers[key];
      s.now=Math.min(target,Math.max(s.now,timer.at));
      const message=timer.done();
      if(message)logs.push(message);
    }
    s.now=target;
    if(logs.length)s.lastResult=logs[logs.length-1];
    return logs;
  }
  function noteCombat(s) {
    if(s.element!=='sand')return;
    // Only a confirmed hit on/from an enemy hero restarts the ten-second clock.
    schedule(s,'combat',10,()=>{
      const previous=s.value;s.value=0;
      return previous?'离战满10秒，'+previous+'份砂量已散去。':'';
    });
  }
  function removeCache(s,id) {
    const index=s.caches.findIndex(c=>c.id===id);
    if(index<0)return false;
    s.caches.splice(index,1);
    delete s.timers['cache'+id];delete s.timers['digally'+id];delete s.timers['digenemy'+id];
    return true;
  }
  function bury(s, level) {
    if(s.caches.length>=2)removeCache(s,s.caches[0].id);
    const c={id:s.nextId++,level};
    s.caches.push(c);
    schedule(s,'cache'+c.id,35,()=>{removeCache(s,c.id);return '一处砂藏已到期。';});
    return '埋下一处砂藏，场上现有'+s.caches.length+'处。';
  }
  function zoneShield(s, zone) {
    const shield=[65,85,105,125][zone.level-1]*s.value;
    return '积砂结束，获得'+shield+'点护盾，持续3秒，现有砂量保留。';
  }
  function integer(n,fallback) {
    return Number.isSafeInteger(n)&&n>=0?n:fallback;
  }
  // Context fields are observations at cast/impact, not a way to set the wallet.
  // level/rank is 1..4, allies/enemies are auction occupants, hp/maxHp are the
  // caster's actual life at pawn entry, enemyId identifies a toll crossing.
  function menu(s,slot) {
    const list=[],p=s.pending[slot];
    const event=(key,label,run,{enabled=true,why='',phase='cast',token}={})=>{
      const id=s.element+'.'+slot+'.'+key+(token===undefined?'':'@'+token);
      list.push({id,label,enabled:Boolean(enabled),...(why?{why}:{}),phase,startsCooldown:phase==='cast',run});
    };
    const cast=(key,label,run,enabled=true,why='')=>event(key,label,run,{enabled,why:enabled?'':why});
    const outcome=(key,label,run,enabled=true,why='',token=p?.token)=>event(key,label,run,{enabled,why:enabled?'':why,phase:'resolve',token});
    const requireFunds=n=>'需要'+n+s.unit+s.name+'，当前有'+s.value+s.unit+'。';
    const waterway=s.pending.road;
    const waterRoad=(longer,ctx)=>{
      if(longer)buy(s,1);
      const duration=atLevel([5,6,7,8],ctx);
      const length=atLevel([6,7,8,9],ctx)+(longer?3:0);
      begin(s,'road',{length,width:2,duration,side:'own',bidirectional:true},duration,()=> '双向水路已消失。');
      return (longer?'花1层潮量。':'潮量不变。')+'已铺'+length+'格长、2格宽的水路，持续'+duration+'秒。自己和两名队友均可双向自由步行。';
    };
    if(s.element==='water') {
      switch(slot) {
        case 1:
          if(!p)cast('place','插下水尺',ctx=>{begin(s,slot,{level:rank(ctx)},4,()=> '水尺到期，未取水。');return '水尺已放下，4秒内靠近2格可取水。';});
          else {
            outcome('draw','本人到达水尺2格内',()=>{end(s,slot);return '取水治疗'+[125,165,210,255][p.level-1]+'点。'+credit(s,1);});
            outcome('denied','敌人压倒水尺',()=>{end(s,slot);return '水尺被压倒，未获得潮量。';});
          }
          break;
        case 2:
          cast('tap','点射 · 免费',()=> '普通水团已射出，潮量不变。');
          cast('charge','蓄力0.7秒后发射 · 1层',()=>{buy(s,1);return '已发射蓄力水团，花1层，可穿透一次。';},s.value>=1,requireFunds(1));break;
        case 3:
          if(!p)cast('throw','抛出救生浮标',ctx=>{begin(s,slot,{stage:'out',level:rank(ctx)});return '浮标飞向队友，去程穿过敌人。';});
          else if(p.stage==='out'){
            outcome('assist','第一名其他队友接应',()=>{
              p.stage='leaving';
              return '去程治疗第一名队友'+[145,180,220,265][p.level-1]+'点，浮标折回，尚未增加潮量。';
            });
            outcome('return','无人接应，到射程终点折回',()=>{p.stage='return';return '已到射程终点，浮标空程折返，可由己方或敌方先接触。';});
          }
          else if(p.stage==='leaving')outcome('clear','浮标离开接应者，进入回程',()=>{p.stage='return';return '已离开去程接应者的碰撞范围，可以重新打捞。';});
          else {
            outcome('caught','己方先接回',()=>{end(s,slot);return '己方接到浮标。'+credit(s,1);});
            outcome('miss','敌方先接到／错过',()=>{end(s,slot);return '未接回浮标，潮量不变。';});
            if(p.stage==='return')outcome('moor','返程触岸，停靠2秒',()=>{begin(s,slot,{stage:'moored'},2,()=> '岸边浮标已消失，未获潮量。');return '浮标在岸边停留2秒。';});
          }
          break;
        case 4:
          cast('basic','铺双向水路 · 免费',ctx=>waterRoad(false,ctx));
          cast('extend','长按0.5秒延长 · 1层',ctx=>waterRoad(true,ctx),s.value>=1,requireFunds(1));break;
        case 5:
          if(!p)cast('open','开启水闸 · 1层',()=>{buy(s,1);begin(s,slot,{},3,()=> '水闸散去，支出的1层潮量不退。');return '已花1层开闸，1秒后可合闸。';},s.value>=1,requireFunds(1));
          else outcome('close','合闸',()=>{end(s,slot);return '已合闸，只结算一次，不再扣潮量。';},s.now-p.started>=1-1e-9,'开闸满1秒可合闸。');
          break;
        case 6:cast('hook','放下水钩 · 免费',()=> '水钩已放下，潮量不变。');break;
        case 7:
          if(!p)cast('throw','抛石漂移 · 1层',()=>{buy(s,1);begin(s,slot,{});return '已花1层抛石，等待实际落点。';},s.value>=1,requireFunds(1));
          else {
            outcome('refund','落在自己的水路',()=>{end(s,slot);return '落在自己的水路，退回原支出。'+credit(s,1);},Boolean(waterway),'需要在自己的有效水路上落地。');
            outcome('land','落在其他地点',()=>{end(s,slot);return '已落地，未落在己方水道，支出不退。';});
          }
          break;
        case 8:
          if(!p)cast('wave','开潮门 · 投入'+s.value+'层',ctx=>{
            const spent=s.value,l=rank(ctx);buy(s,spent);
            begin(s,slot,{spent},1.3,()=> '宽浪释放，锁定'+spent+'层，每名命中者伤害'+
              ([172,207,242,277][l-1]+spent*[39,46,53,60][l-1])+'点。');
            return '已锁定并投入'+spent+'层，1.3秒后放浪。';
          });
          break;
      }
      return list;
    }
    if(s.element==='sand'){
      switch(slot){
        case 1:{
          if(!p)cast('bury','埋第一处砂藏',ctx=>{
            const l=rank(ctx),msg=bury(s,l);begin(s,slot,{level:l},3);return msg+'3秒内还可埋第二处。';
          });
          else outcome('second','埋第二处砂藏',()=>{end(s,slot);return bury(s,p.level);});
          s.caches.forEach((c,i)=>{
            const label='砂藏'+(i+1);
            for(const [side,actor] of [['ally','友方'],['enemy','敌方']]){
              const key='dig'+side+c.id;
              if(!s.timers[key])outcome('dig_'+side,actor+(side==='ally'?'挖取':'填平')+label+' · 1秒',()=>{
                const level=c.level;
                schedule(s,key,1,()=>{
                  if(!removeCache(s,c.id))return '';
                  return side==='ally'?'挖取成功，挖取者治疗'+[160,210,260,320][level-1]+'点。'+credit(s,1)
                    :'敌方填平砂藏，未获得砂量。';
                });
                return actor+'开始在'+label+'上停留。';
              },true,'',c.id);
              else outcome('stop_'+side,actor+'移动，取消读条',()=>{delete s.timers[key];return '挖取或填平进度已归零。';},true,'',c.id);
            }
          });
          break;
        }
        case 2:
          cast('gale','直接扬砂 · 不卷砂藏',()=> '沙风已吹出，基础减速持续3秒。');
          s.caches.forEach((c,i)=>cast('gale_cache'+c.id,'卷起砂藏'+(i+1),()=>{
            removeCache(s,c.id);return '消耗一处砂藏，减速延长至4秒。'+credit(s,1);
          }));break;
        case 3:
          cast('shoot',s.value?'自动花1份 · 穿透射击':'普通砂弹 · 免费',()=>{
            if(!s.value)return '普通砂弹已射出，打中第一人即停。';
            buy(s,1);return '起手已花1份砂量，第二名目标受七成伤害，打空不退。';
          });break;
        case 4:
          if(!p){
            cast('short','没有可用砂藏 · 短移2格',()=> '无可用砂藏，向准星短移最多2格，遇墙或裸水停止。');
            s.caches.forEach((c,i)=>cast('warp'+c.id,'潜向同岸砂藏'+(i+1),ctx=>{
              if(ctx.sameBank===false || ctx.inRange===false)return '该砂藏不在可达范围内，未开始潜行。';
              begin(s,slot,{cacheId:c.id},0.8,()=>{
                if(!removeCache(s,c.id))return '目标砂藏已经消失，留在起点，未获得护盾。';
                return '抵达并消耗砂藏，获得现身护盾，随身砂量不变。';
              });
              return '开始0.8秒潜行，目标砂藏仍可被取走。';
            }));
          }
          break;
        case 5:
          if(!p)cast('zone','展开积砂区 · 4秒',ctx=>{
            begin(s,slot,{level:rank(ctx),distance:0},4,z=>zoneShield(s,z));
            return '积砂区已展开，区内每实际走满1格增加1份砂量。';
          });
          else {
            outcome('walk','在区内步行1格',ctx=>{
              const d=ctx.distance===undefined?1:ctx.distance;
              if(!Number.isFinite(d)||d<=0)return '没有有效步行距离。';
              p.distance+=d;
              const units=Math.floor(p.distance+1e-9);p.distance=Math.max(0,p.distance-units);
              return units?'区内步行累积满'+units+'格。'+credit(s,units):'步行距离未满1格，已保留进度。';
            });
            outcome('end','离开／被定身，结算护盾',()=>{end(s,slot);return zoneShield(s,p);});
          }
          break;
        case 6:
          if(!p)cast('ridge','架起沙脊 · 8秒',ctx=>{
            begin(s,slot,{level:rank(ctx)},8,()=> '沙脊到期，未触发塌陷。');return '首位敌人从脊顶沿箭头跨向低侧时陷落。';
          });
          else{
            outcome('collapse','敌人沿箭头跨向低侧',()=>{end(s,slot);return '沙脊塌陷，按本级基础时长拘束，不增加砂量。';});
            s.caches.forEach((c,i)=>outcome('collapse'+c.id,'在砂藏'+(i+1)+'处塌陷',()=>{
              end(s,slot);removeCache(s,c.id);return '消耗对应砂藏，此次拘束延长0.6秒，不增加砂量。';
            }));
          }
          break;
        case 7:
          cast('survey','插旗拆陷 · 不挖砂藏',()=> '可拆机关被插旗3秒。队友可在2格内按住互动0.6秒拆除。未挖砂藏，砂量不变。');
          s.caches.forEach((c,i)=>cast('survey'+c.id,'挖中砂藏'+(i+1),()=>{
            removeCache(s,c.id);return '消耗一处砂藏。范围内的可拆机关同时插旗，供队友安全拆除。'+credit(s,2);
          }));break;
        case 8:
          if(!p)cast('city','沙城出土 · 投入'+s.value+'份',()=>{
            const spent=s.value;buy(s,spent);
            begin(s,slot,{spent},1.4,()=> '三段沙砖依次升起，其中'+spent+'段各向侧面扩0.5格，两个缺口始终各宽1格。');
            return '已锁定'+spent+'份砂量，空砂也能出土，1.4秒后第一段升起。';
          });break;
      }
      return list;
    }
    if(s.element==='gold'){
      switch(slot){
        case 1:{
          if(!p)cast('mint','砸下铸币锤',()=>{begin(s,slot,{});return '等待铸模命中判定。';});
          else {
            outcome('hit','命中指定敌人',()=>{end(s,slot);return '指定目标被砸中。'+credit(s,1);});
            outcome('miss','只中旁人／打空',()=>{end(s,slot);return '没有命中指定目标，未产币。';});
          }
          break;
        }
        case 2:
          if(!p)for(const amount of [1,2,3])cast('deposit'+amount,'存入'+amount+'枚 · 守5秒',ctx=>{
            const shield=atLevel([125,165,205,245],ctx)+30*(amount-1);
            buy(s,amount);begin(s,slot,{amount,shield},5,()=>{
              return '金库到期，3格内每名存活己方获得'+shield+'点护盾，持续4秒。本金'+amount+'枚加收益1枚。'+credit(s,amount+1);
            });return '已投入'+amount+'枚，金库耐久200。守满5秒时圈内每名己方可得'+shield+'点护盾。';
          },s.value>=amount,requireFunds(amount));
          else outcome('destroy','敌方提前击破金库',()=>{end(s,slot);return '金库被破，本金'+p.amount+'枚损失。';});
          break;
        case 3:
          if(!p)cast('open','设拍卖圈 · 3秒后落槌',ctx=>{
            const allies=Math.min(3,integer(ctx.allies,1));
            begin(s,slot,{allies,enemies:Math.min(3,integer(ctx.enemies,1)),inside:allies>0&&(ctx.casterInside===true||allies===3),bid:0,committed:false,level:rank(ctx)},3,a=>{
              const win=a.allies>0 && a.allies+a.bid>a.enemies;
              const amount=[100,125,150,175][a.level-1],ownHeal=win&&a.inside&&s.hp>0?Math.min(amount,s.maxHp-s.hp):0;
              s.hp+=ownHeal;
              return (win?'竞拍成交，圈内每名己方最多回复'+amount+'点生命。'+(a.inside?'本人实际回复'+ownHeal+'点。':''):'竞拍失败，无人获得治疗。')+
                '己方'+a.allies+'人＋投入'+a.bid+'枚，对方'+a.enemies+'人；筹码不退。';
            });return '拍卖圈已开放，3秒内可一次确认出价。';
          });
          else{
            if(!p.committed)for(const amount of [0,1,2]){
              outcome('bid'+amount,'确认投入'+amount+'枚',ctx=>{
                buy(s,amount);p.bid=amount;p.committed=true;
                p.allies=Math.min(3,integer(ctx.allies,p.allies));p.enemies=Math.min(3,integer(ctx.enemies,p.enemies));
                if(!p.allies)p.inside=false;else if(p.allies===3)p.inside=true;
                return '出价已锁定，共投入'+amount+'枚；等待落槌。';
              },s.value>=amount,requireFunds(amount));
            }
            if(p.inside)outcome('leave','本人走出竞拍圈',()=>{p.allies=Math.max(0,p.allies-1);p.inside=false;return '本人已离开，现有'+p.allies+'名己方在圈内。';});
            else outcome('enter','本人走进竞拍圈',()=>{p.allies=Math.min(3,p.allies+1);p.inside=true;return '本人已入圈，现有'+p.allies+'名己方在圈内。';});
            for(const [key,a,b] of [['ahead',2,1],['tied',1,1],['behind',1,2],['empty',0,1]]){
              outcome(key,'圈内己'+a+'人／敌'+b+'人',ctx=>{
                p.allies=Math.min(3,integer(ctx.allies,a));p.enemies=Math.min(3,integer(ctx.enemies,b));
                if(!p.allies)p.inside=false;else if(p.allies===3)p.inside=true;
                return '现在己方'+p.allies+'人，敌方'+p.enemies+'人，落槌时检查。';
              });
            }
          }
          break;
        case 4:
          if(!p)cast('pawn','抵押生命换盾 · 不花筹码',ctx=>{
            const max=Number.isFinite(ctx.maxHp)&&ctx.maxHp>=1?ctx.maxHp:s.maxHp;
            s.maxHp=max;
            s.hp=Number.isFinite(ctx.hp)?Math.min(max,Math.max(1,ctx.hp)):Math.min(max,s.hp);
            const paid=Math.min(120,Math.max(0,s.hp-1));
            s.hp-=paid;
            const shield=atLevel([230,275,320,365],ctx)*paid/120;
            begin(s,slot,{paid,shield},4,()=>{
              s.hp=Math.min(s.maxHp,s.hp+paid);return '护盾守住4秒，实付'+paid+'点生命已退还至生命上限。';
            });
            return '实付'+paid+'点生命，护盾为'+Number(shield.toFixed(2))+'点，筹码不变。';
          });
          else outcome('break','护盾提前被击破',()=>{end(s,slot);return '护盾提前破裂，不退还'+p.paid+'点抵押生命。';});
          break;
        case 5:
          if(!p)cast('gate','摆收费闸 · 5秒',()=>{
            begin(s,slot,{seen:[],issued:0},5,()=> '收费闸已到期。');return '每名敌人只收第一次，整道闸最多产2枚。';
          });
          else{
            for(const key of ['A','B','C']){
              outcome('pass'+key,'敌人'+key+'过闸',ctx=>{
                const who=String(ctx.enemyId??key);
                if(p.seen.includes(who))return '该敌人已触发过，未再次受伤或产币。';
                p.seen.push(who);
                if(p.issued>=2)return '新敌人首次过闸受伤，本道闸的两枚产币额度已用完。';
                p.issued++;return '新敌人首次过闸。'+credit(s,1);
              });
            }
            outcome('dismantle','敌方拆掉收费闸',()=>{end(s,slot);return '收费闸已拆除。';});
          }
          break;
        case 6:
          if(!p)cast('line','画金线 · 免费',()=>{
            begin(s,slot,{},2,()=> '金线已自动回扫一次，未花筹码。');return '金线已画，2秒后免费回扫。';
          });
          else outcome('advance','花1枚提前回扫',()=>{buy(s,1);end(s,slot);return '已花1枚立即回扫，不会再次自动回扫。';},s.value>=1,requireFunds(1));
          break;
        case 7:
          if(!p)cast('send','送出金袋 · 1枚',()=>{
            buy(s,1);begin(s,slot,{},4,()=> '4秒未送达，投入的1枚损失。');return '已支付1枚，等待金袋送达。';
          },s.value>=1,requireFunds(1));
          else{
            outcome('delivered','金袋已送达队友',()=>{end(s,slot);return '队友获得治疗，共返还2枚。'+credit(s,2);});
            outcome('intercepted','敌人截获金袋',()=>{end(s,slot);return '金袋已被截获，投入的1枚不返还。';});
          }break;
        case 8:
          if(!p)for(let amount=0;amount<=6;amount++){
            cast('invest'+amount,'投入'+amount+'枚引爆',ctx=>{
              if(ctx.validTarget===false)return '落点无效，未花筹码。';
              const dmg=atLevel([189,210,231,252],ctx)+amount*atLevel([21,25,28,32],ctx);
              buy(s,amount);begin(s,slot,{amount},1.8,()=> '金库爆破结算，每名未躲开的目标可受'+dmg+'点伤害；落空不退币。');
              return '已锁定'+amount+'枚，1.8秒后结算。';
            },s.value>=amount,requireFunds(amount));
          }
          break;
      }
    }
    return list;
  }
  function actions(s, slot) {
    return menu(s,Number(slot)).map(({run,...entry})=>entry);
  }
  function slotState(s, slot) {
    slot=Number(slot);
    if(!s.max)return {usable:true,hint:''};
    const amount=s.value, wallet=s.name+' '+amount+'/'+s.max+s.unit;
    if(s.element==='water'){
      const hints=['','取水成功 +1层','点射免费，蓄力花1层','去程救队友，回程接回 +1层','双向步行，基础免费，延长花1层',
        '开闸花1层','免费','起手花1层，落在己方水道退回','投入全部，0层也可用'];
      return {usable:!([5,7].includes(slot)&&amount<1),hint:wallet+' · '+(hints[slot]||'')};
    }
    if(s.element==='sand'){
      const hints=['','挖砂藏 +1份','卷起砂藏 +1份',amount?'起手自动花1份':'空砂仍可普通射击',
        '无可用砂藏可短移','每走1格 +1份','有砂藏可延长拘束','挖中砂藏 +2份','投入全部，空砂也能升起沙砖'];
      return {usable:true,hint:wallet+' · '+(hints[slot]||'')+' · 场上砂藏'+s.caches.length+'处'};
    }
    const hints=['','命中指定敌人 +1枚','存入1–3枚','投入0–2枚，胜标为圈内友方回血','抵押生命，免费',
      '每闸最多赚2枚','免费自动回扫，提前花1枚','送出花1枚','可投入0–6枚'];
    return {usable:!([2,7].includes(slot)&&amount<1),hint:wallet+' · '+(hints[slot]||'')};
  }
  function apply(s, actionId, context={}) {
    if(typeof actionId!=='string' || !s)return '动作无效。';
    if(actionId==='sand.combat' && s.element==='sand'){
      noteCombat(s);return '已记录与敌方英雄交战，离战清空计时从现在重算。';
    }
    const parts=actionId.split('.');
    if(parts[0]!==s.element)return '该动作不属于当前角色。';
    const entry=menu(s,Number(parts[1])).find(a=>a.id===actionId);
    if(!entry)return '该动作已经结算或当前无法使用。';
    if(!entry.enabled)return entry.why||'当前资源不足。';
    const ctx=context&&typeof context==='object'?context:{};
    const message=entry.run(ctx);
    if(s.element==='sand' && ctx.hitHero===true)noteCombat(s);
    s.lastResult=message;
    return message;
  }
  return {create,actions,apply,slotState,tick,reset,combat:noteCombat};
});
