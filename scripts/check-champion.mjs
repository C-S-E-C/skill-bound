import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = join(root, 'public', 'champions');
const defs = JSON.parse(readFileSync(join(root,'public','data','skill-catalog.json'),'utf8'));
const ids = defs.map(h=>h.id);
const dirs = ['n','ne','e','se','s','sw','w','nw'];
const EXT = existsSync(join(base, defs[0].id, 'character', 'walk.webp')) ? '.webp' : '.png';
let webpPacks = 0;
const namePattern = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
const errors = [], warnings = [];
const counts = {heroes:0, walk:0, idle:0, icons:0, fx:0, walk_frames:0, fx_frames:0};
const issue=(file,msg)=>errors.push(file+' — '+msg);
function equalSet(a,b) { return a.length===b.length && [...a].sort().every((s,i)=>s===[...b].sort()[i]); }
function checkDir(where,names){
  if(!existsSync(where)){issue(where,'目录缺失');return;}
  const actually=readdirSync(where);
  for(const filename of names)if(!actually.includes(filename))issue(where+'/'+filename,'文件缺失或大小写不符');
  for(const f of actually)if(!names.includes(f))warnings.push(where+'/'+f+' — 清单外文件');
}
function paeth(a,b,c) {
  const p=a+b-c, x=Math.abs(p-a),y=Math.abs(p-b),z=Math.abs(p-c);
  return x<=y&&x<=z?a:y<=z?b:c;
}
function openPng(path,w,h,limit) {
  const b=readFileSync(path);
  if(b.length>limit*1024)warnings.push(path+' — 超出体积预算');
  if(!b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) || b.toString('ascii',12,16)!=='IHDR')throw Error('PNG 文件头无效');
  if(b.readUInt32BE(16)!==w||b.readUInt32BE(20)!==h)throw Error('尺寸应为 '+w+'×'+h);
  if(b[24]!==8||b[25]!==6||b[26]!==0||b[27]!==0||b[28]!==0)throw Error('需使用 8-bit RGBA、标准编码且非隔行');
  const chunks=[];let ended=false;
  for(let pos=8;pos+12<=b.length;){
    const length=b.readUInt32BE(pos),type=b.toString('ascii',pos+4,pos+8);
    if(pos+length+12>b.length)throw Error('PNG 数据截断');
    if(type==='IDAT')chunks.push(b.subarray(pos+8,pos+length+8));
    if(type==='IEND'){ended=true;break;}
    pos+=length+12;
  }
  if(!ended)throw Error('缺少 IEND');
  const raw=inflateSync(Buffer.concat(chunks)),stride=w*4;
  if(raw.length!==h*(stride+1))throw Error('像素数据长度异常');
  const px=Buffer.alloc(h*stride);
  for(let y=0;y<h;y++){
    const src=y*(stride+1),dst=y*stride,filter=raw[src];
    if(filter>4)throw Error('未知滤波器');
    for(let x=0;x<stride;x++){
      const l=x>=4?px[dst+x-4]:0,u=y?px[dst+x-stride]:0,ul=y&&x>=4?px[dst+x-stride-4]:0;
      const d=filter===1?l:filter===2?u:filter===3?Math.floor((l+u)/2):filter===4?paeth(l,u,ul):0;
      px[dst+x]=(raw[src+1+x]+d)&255;
    }
  }
  return {px,w,h};
}

/** WebP 容器头：尺寸 / 是否含 alpha / 是否无损。不解码像素。 */
function webpInfo(b){
  if(b.length<20||b.toString('ascii',0,4)!=='RIFF'||b.toString('ascii',8,12)!=='WEBP')throw Error('WebP 文件头无效');
  let pos=12,width=0,height=0,alpha=false,lossless=false;
  while(pos+8<=b.length){
    const type=b.toString('ascii',pos,pos+4),size=b.readUInt32LE(pos+4),start=pos+8;
    if(type==='VP8X'){const f=b[start];alpha=alpha||(f&0x10)!==0;width=b.readUIntLE(start+4,3)+1;height=b.readUIntLE(start+7,3)+1;}
    else if(type==='VP8L'){lossless=true;if(b[start]!==0x2f)throw Error('VP8L 签名错误');const b0=b[start+1],b1=b[start+2],b2=b[start+3],b3=b[start+4];width=width||1+(b0|((b1&0x3f)<<8));height=height||1+((b1>>6)|(b2<<2)|((b3&0x0f)<<10));alpha=alpha||((b3>>4)&1)===1;}
    else if(type==='VP8 '){width=width||(b.readUInt16LE(start+6)&0x3fff);height=height||(b.readUInt16LE(start+8)&0x3fff);}
    else if(type==='ALPH')alpha=true;
    pos=start+size+(size&1);
  }
  if(!width||!height)throw Error('WebP 尺寸缺失');
  return {width,height,alpha,lossless};
}
/** PNG: 全解码做像素检查；WebP: 只查尺寸/无损/alpha，返回 null。 */
function checkImage(path,w,h,limit){
  if(!path.endsWith('.webp'))return openPng(path,w,h,limit);
  webpPacks++;
  const b=readFileSync(path);
  if(b.length>limit*1024)warnings.push(path+' — 超出体积预算');
  const info=webpInfo(b);
  if(info.width!==w||info.height!==h)throw Error('尺寸应为 '+w+'×'+h);
  if(!info.lossless)throw Error('需使用无损 WebP');
  if(!info.alpha)throw Error('需包含 alpha 通道');
  return null;
}
function checkCells(image,sw,sh,pad,path,allowEmpty=false){
  const hashes=[], alphaSums=[];
  const {px,w,h}=image;
  for(let y0=0;y0<h;y0+=sh)for(let x0=0;x0<w;x0+=sw){
    let total=0, edge=false;
    const hash=createHash('sha256');
    for(let y=0;y<sh;y++){
      const start=((y0+y)*w+x0)*4;
      hash.update(px.subarray(start,start+sw*4));
      for(let x=0;x<sw;x++){
        const a=px[start+x*4+3];total+=a;
        if(a&&(x<pad||y<pad||x>=sw-pad||y>=sh-pad))edge=true;
      }
    }
    const idx=hashes.length;
    if(edge)issue(path,'第 '+(idx+1)+' 格违反 '+pad+'px 安全边');
    if(!allowEmpty&&!total)issue(path,'第 '+(idx+1)+' 格为空');
    hashes.push(hash.digest('hex'));alphaSums.push(total);
  }
  return {hashes,alphaSums};
}
function checkOct(image,path){
  const {px,w}=image, a=(x,y)=>px[(y*w+x)*4+3];
  for(const [x,y] of [[7,7],[40,7],[7,40],[40,40]])if(a(x,y))issue(path,'八边形切角不完整');
  for(const [x,y] of [[24,4],[43,24],[24,43],[4,24],[12,12],[35,12],[12,35],[35,35]])if(!a(x,y))issue(path,'八边形边线缺失');
}
function guard(fn,path){try{return fn();}catch(e){issue(path,e.message);return null;}}
const first=process.argv[2];const selected=first?[basename(resolve(first))]:ids;
const index=JSON.parse(readFileSync(join(base,'index.json'),'utf8'));
if(!equalSet(ids,index)||index.join()!==ids.join())issue('index.json','角色顺序、数量或 ID 不符');
const folders=readdirSync(base).filter(f=>statSync(join(base,f)).isDirectory());
if(!equalSet(folders,ids))issue('public/champions','角色目录与索引不一致');
if(ids.length!==15||new Set(ids).size!==15||new Set(defs.map(h=>h.element)).size!==15)issue('skill-catalog.json','需有 15 个不同元素和角色');
for(const id of selected){
  const h=defs.find(x=>x.id===id),loc=join(base,id);
  if(!h){issue(id,'角色未登记');continue;}
  counts.heroes++;
  const m=guard(()=>JSON.parse(readFileSync(join(loc,'champion.json'),'utf8')),id);
  if(!m)continue;
  if(m.schema!==1||m.id!==id||m.element!==h.element||m.name_zh!==h.name_zh||!namePattern.test(id))issue(id,'角色清单身份字段无效');
  const allowed=['schema','id','element','name_zh','name_en','character','fx','skills','notes'];
  for(const k of Object.keys(m))if(!allowed.includes(k))issue(id,'未知清单字段 '+k);
  const msOkay=(v,a,b)=>v===undefined || (Number.isInteger(v)&&v>=a&&v<=b);
  if(!msOkay(m.character?.frame_ms,60,250)||!msOkay(m.fx?.frame_ms,40,300))issue(id,'帧长范围无效');
  if(m.fx?.blend&&!['add','normal'].includes(m.fx.blend))issue(id,'混合模式无效');
  const skillIds=h.skills.map(s=>s.id);
  const b=h.base_stats;
  if(!Number.isInteger(b?.max_hp)||b.max_hp<=0||!Number.isFinite(b.move_speed_tiles_s)||b.move_speed_tiles_s<=0)issue(id,'基础生命或移速不合法');
  if(!h.identity || typeof h.identity!=='string')issue(id,'角色核心玩法缺失');
  const tiles=['water','grass','wall','ground'];
  const tileMap=o=>o&&typeof o==='object'&&Object.keys(o).every(k=>tiles.includes(k));
  if(h.terrain_passive && (!h.terrain_passive.name_zh||!h.terrain_passive.description||!Array.isArray(h.terrain_passive.terrains)||!h.terrain_passive.terrains.every(t=>tiles.includes(t))))issue(id,'地形特性字段无效');
  if(!tileMap(h.base_walkable)||tiles.some(t=>typeof h.base_walkable[t]!=='boolean'))issue(id,'基础通行字段无效');
  if(!Array.isArray(h.glossary)||!h.glossary.length||h.glossary.some(r=>!r.term||!r.definition||!Array.isArray(r.skill_ids)||!r.skill_ids.every(x=>skillIds.includes(x))))issue(id,'机制词条或关联技能无效');
  const validShapes=['line','bounce','cone','circle','self','target','placed','wall','teleport','trail','global'];
  for(const [i,s] of h.skills.entries()){
    const label=id+'/'+s.id;
    const valuesOK=v=>Array.isArray(v)&&v.length===4&&v.every(n=>typeof n==='number'&&Number.isFinite(n)&&n>=0);
    if(!s.name_zh||!s.description||!s.growth||!validShapes.includes(s.shape)||!['normal','add'].includes(s.blend)||s.slot!==i+1)issue(label,'技能字段错误');
    if(!Array.isArray(s.cooldown_s)||s.cooldown_s.length!==4||s.cooldown_s.some((n,j)=>!Number.isInteger(n)||n<=0||(j>0&&n>=s.cooldown_s[j-1])))issue(label,'四级冷却需为依次递减的正整数');
    if(!Array.isArray(s.stats)||!s.stats.length||s.stats.some(r=>!r.label||!r.unit||!valuesOK(r.values)))issue(label,'四级数值不全');
    if(s.area?.unit!=='格'||!s.area?.label||!valuesOK(s.area?.values)||!['distance','radius','diameter'].includes(s.area?.measure))issue(label,'范围标尺错误');
    if(s.terrain && (!tileMap(s.terrain)||Object.values(s.terrain).some(x=>typeof x!=='string'||!x.trim())))issue(label,'地形互动字段无效');
    const curves=[s.area,...s.stats].map(v=>v.values);
    if(new Set([0,1,2,3].map(idx=>curves.map(v=>v[idx]).join('|'))).size!==4)issue(label,'等级成长不完整');
  }
  if(skillIds.length!==8||new Set(skillIds).size!==8||skillIds.some(s=>!namePattern.test(s)))issue(id,'技能数量或 ID 无效');
  for(const [s,v] of Object.entries(m.skills||{})){
    if(!skillIds.includes(s)||Object.keys(v).some(k=>!['frame_ms','blend'].includes(k))||!msOkay(v.frame_ms,40,300)||(v.blend&&!['add','normal'].includes(v.blend)))issue(id,'技能表现覆盖字段无效 '+s);
  }
  const diagram=(file,w,h,limit,sw,sh,pad,kind,allowEmpty=false)=>{
    const path=join(loc,file);
    return guard(()=>{
      const img=checkImage(path,w,h,limit);
      if(!img){counts[kind]++;return null;}
      const cells=checkCells(img,sw,sh,pad,id+'/'+file,allowEmpty);
      if(kind==='icons')checkOct(img,id+'/'+file);
      counts[kind]++;
      return cells;
    },id+'/'+file);
  };
  checkDir(join(loc,'character','idle'),dirs.map(d=>d+EXT));
  const walks=diagram('character/walk'+EXT,256,512,160,64,64,4,'walk');
  if(walks){
    for(let i=0;i<8;i++)if(new Set(walks.hashes.slice(i*4,i*4+4)).size<3)issue(id,'行走动画步态重复 '+dirs[i]);
    counts.walk_frames+=walks.hashes.length;
  }else if(existsSync(join(loc,'character','walk'+EXT)))counts.walk_frames+=32;
  for(const d of dirs)diagram('character/idle/'+d+EXT,64,64,32,64,64,4,'idle');
  const names=skillIds.flatMap(s=>[1,2,3,4].map(l=>s+'_lv'+l+EXT));
  for(const folder of ['icons','fx'])checkDir(join(loc,folder),names);
  for(const s of h.skills){
    const iconHashes=[],fxHashes=[];
    for(let level=1;level<=4;level++){
      const n=s.id+'_lv'+level+EXT;
      const ic=diagram('icons/'+n,48,48,32,48,48,2,'icons');
      const once=['circle','cone','target','teleport','global'].includes(s.shape);
      const fx=diagram('fx/'+n,576,96,96,96,96,2,'fx',once);
      if(ic)iconHashes.push(ic.hashes[0]);
      if(fx){
        counts.fx_frames+=fx.hashes.length;
        if(new Set(fx.hashes).size<3)issue(id+'/'+n,'特效动画缺乏不同帧');
        fxHashes.push(fx.hashes.join(''));
        if(once && Math.max(...fx.alphaSums.slice(1,5))<=Math.max(fx.alphaSums[0],fx.alphaSums[5]))issue(id+'/'+n,'一次性特效的中段应强于起始/消退帧');
      }else if(existsSync(join(loc,'fx/'+n)))counts.fx_frames+=6;
    }
    if(!webpPacks&&(new Set(iconHashes).size!==4||new Set(fxHashes).size!==4))issue(id+'/'+s.id,'四级图像缺失或完全重复');
  }
}
for(const line of warnings)console.warn('WARN '+line);
for(const line of errors)console.error('ERR '+line);
if(webpPacks)console.log('提示：'+webpPacks+' 个文件为 WebP，只做尺寸/格式/结构检查（逐格像素检查在 PNG 交付阶段跑）。');
console.log(JSON.stringify(counts));
console.log(errors.length+' error, '+warnings.length+' warning');
process.exitCode=errors.length?1:0;
