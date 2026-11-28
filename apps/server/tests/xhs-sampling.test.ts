import {describe,expect,it,vi} from 'vitest';
import type {TagReadControls} from '../src/domain/tagging-contracts.js';
import {collectVisibleRecentNotes,getTrustedReadDiagnostics,readerWithProfileTab,readRecentNotes,visibleXhsSnapshotExpression,type VisibleXhsPage,type VisibleFeedCard} from '../src/services/xhs-browser.js';
import {runInNewContext} from 'node:vm';
import {reviewWindow} from '../src/services/content-review.js';

const profile='https://www.xiaohongshu.com/user/profile/synthetic';
const now=new Date('2026-11-27T05:00:00Z'), old='2026-09-02',recent='2026-11-20';
const card=(id:string,dateText='',pinned=false):VisibleFeedCard=>({url:profile+'/'+id,dateText,pinned});
function fixture(cards:VisibleFeedCard[],options:{newest?:boolean;end?:boolean;empty?:boolean;detail?:(id:string)=>Partial<NonNullable<VisibleXhsPage['note']>>;block?:VisibleXhsPage['blocked'];scroll?:()=>VisibleXhsPage}={}){
 const home:VisibleXhsPage={url:profile,note:null,blocked:null,noteLinks:cards.map(c=>c.url),
  postedFeed:{cards,newest:!!options.newest,end:!!options.end,empty:options.empty}};
 const events:string[]=[];const control=new AbortController();
 const controls:TagReadControls={signal:control.signal,allowSample:true,beforeDetail:vi.fn(async()=>{events.push('gate');})};
 const visit=vi.fn(async(url:string):Promise<VisibleXhsPage>=>{
  if(url===profile){events.push('profile');return home;}
  const id=new URL(url).pathname.split('/').pop()!;events.push(id);
  return {url,noteLinks:[],blocked:options.block??null,note:{authorUrl:profile,title:'样本',text:'一篇有明确作者的合成测试笔记正文',dateText:old,mediaType:'text_image',...options.detail?.(id)}};
 });
 const scroll=vi.fn(async()=>{events.push('scroll');return options.scroll?.()??home;});
 const run=()=>collectVisibleRecentNotes(profile,'2026-10-29','2026-11-27',{visit,scroll},now,controls);
 return {run,control,controls,home,events,visit,scroll};
}

describe('近期核验与有界非置顶抽样',()=>{
 const nov28=new Date('2026-11-27T16:05:00Z');
 const window=reviewWindow(nov28);
 function readNov28(f:ReturnType<typeof fixture>){
  return collectVisibleRecentNotes(profile,window.windowStart,window.windowEnd,{visit:f.visit,scroll:f.scroll},nov28,f.controls);
 }
 it.each([true,false])('无主页日期时按详情核实北京时间10月30日至11月28日，首个普通旧帖立即停止，最新排序=%s',async newest=>{
  expect(window).toEqual({windowStart:'2026-10-30',windowEnd:'2026-11-28'});
  const dates:Record<string,string>={today:'今天 上海',edge:'2026-10-30',old:'2026-10-29',never:'2026-11-20'};
  const f=fixture([card('today',dates.today),card('edge'),card('old'),card('never')],{newest,end:true,detail:id=>({dateText:dates[id]})});
  f.controls.allowSample=false;f.controls.sampleSufficient=vi.fn(async()=>true);
  const result=await readNov28(f);
  expect(result).toMatchObject({scope:'recent',activity:'recent'});
  expect(result.notes.map(n=>[n.id,n.publishedAt])).toEqual([['today','2026-11-28'],['edge','2026-10-30']]);
  expect(f.events).toEqual(['profile','gate','today','gate','edge','gate','old']);expect(f.controls.sampleSufficient).not.toHaveBeenCalled();
  expect(getTrustedReadDiagnostics(result)).toMatchObject({attemptedCount:3,lastCheckedPublishedAt:'2026-10-29',verifiedCount:2});
 });
 it('旧普通卡直接停止；只有可靠排序或完整日期覆盖可证明无发布',async()=>{
  for(const [newest,later,activity] of [[true,'','no_recent'],[false,'','unknown'],[false,old,'no_recent'],[true,recent,'unknown']] as const){
   const f=fixture([card('old','2026-10-23'),card('next',later)],{newest,end:true});f.controls.allowSample=false;
   const result=await readNov28(f);
   expect(result).toMatchObject({scope:'recent',activity,notes:[]});expect(f.events).toEqual(['profile']);
   expect(getTrustedReadDiagnostics(result)).toMatchObject({verifiedCount:0,ownerId:'synthetic'});
  }
 });
 it('详情日期矛盾、仅有编辑日期、日期未知、作者不符或页面不可读均立即停止',async()=>{
  for(const [changes,block,reason] of [
   [{dateText:'2026-10-23'},null,'主页与详情的发布日期不一致'],
   [{dateText:'2026-10-31'},null,'主页与详情的发布日期不一致'],
   [{dateText:'编辑于 10-30'},null,'发布日期无法核实'],
   [{dateText:''},null,'发布日期无法核实'],
   [{dateText:'2026-10-30',authorUrl:profile+'other'},null,'作者不是所选账号'],
   [{dateText:'2026-10-30'},'unavailable','页面不可访问'],
  ] as const){
   const f=fixture([card('first','2026-10-30'),card('never')],{newest:true,end:true,block,detail:()=>changes});f.controls.allowSample=false;
   const result=await readNov28(f);expect(result).toMatchObject({scope:'recent',activity:'unknown',notes:[]});
   expect(result.coverage).toContain(reason);expect(f.events).toEqual(['profile','gate','first']);
   expect(getTrustedReadDiagnostics(result)).toMatchObject({attemptedCount:1,verifiedCount:0});
   expect(getTrustedReadDiagnostics(result)?.lastCheckedPublishedAt).toBeUndefined();
  }
 });
 it('已核实作者及近期日期但正文不足，仍能证明近期发布；日期冲突或作者待核实不能证明',async()=>{
  for(const [changes,activity] of [
   [{dateText:'发布时间：2026-10-30',text:'仅标题'},'recent'],
   [{dateText:'2026-10-31',text:'仅标题'},'unknown'],
   [{dateText:'2026-10-30',publicationLabels:['2026-10-31'],text:'仅标题'},'unknown'],
   [{dateText:'2026-10-30',authorUrl:profile+'other',text:'仅标题'},'unknown'],
  ] as const){
   const f=fixture([card('short','2026-10-30'),card('never')],{end:true,detail:()=>({...changes,publicationLabels:'publicationLabels' in changes?[...changes.publicationLabels]:undefined})});
   f.controls.allowSample=false;const result=await readNov28(f);
   expect(result).toMatchObject({scope:'recent',activity,notes:[]});
   expect(f.events).toEqual(['profile','gate','short']);
   if(activity==='recent')expect(result.coverage).toContain('已核实所选账号有近期发布');
  }
 });
 it('只有旧置顶、未到底或一个加载中的截止标记时，无法证明近期无发布',async()=>{
  const pinned=fixture([card('old',old,true)],{newest:true});pinned.controls.allowSample=false;
  expect(await readNov28(pinned)).toMatchObject({scope:'recent',activity:'unknown',notes:[]});
  expect(pinned.events).toEqual(['profile','scroll']);
  const partial=fixture([card('old',old)],{newest:true,end:true});partial.home.postedFeed!.incomplete=true;partial.controls.allowSample=false;
  expect(await readNov28(partial)).toMatchObject({activity:'unknown',notes:[]});expect(partial.events).toEqual(['profile']);
 });
 it('置顶的详情日期独立核对，普通笔记才触发截止；下一详情日期不明仍保留此前核实的近期正文',async()=>{
  for(const last of [old,'编辑于 10-30']){
   const dates:Record<string,string>={pin:old,first:recent,last,never:recent};
   const f=fixture([card('pin','',true),card('first'),card('last'),card('never')],{detail:id=>({dateText:dates[id]})});
   f.controls.allowSample=false;const result=await readNov28(f);
   expect(f.events).toEqual(['profile','gate','pin','gate','first','gate','last']);
   expect(result).toMatchObject({scope:'recent',activity:'recent',notes:[{id:'first',publishedAt:recent}]});
  }
 });
 it('单篇核对仅打开一篇，无论近期、超期、无法核实或导航失败；只报告本人详情中核实的日期',async()=>{
  for(const [date,owner,activity] of [[old,profile,'unknown'],[recent,profile,'recent'],['',profile,'unknown'],[recent,profile+'other','unknown']] as const){
   const f=fixture([card('first'),card('never')],{newest:true,end:true,detail:()=>({dateText:date,authorUrl:owner})});
   f.controls.allowSample=false;f.controls.detailLimit=1;
   const result=await readNov28(f);expect(result).toMatchObject({scope:'recent',activity});
   expect(result.notes.map(n=>n.id)).toEqual(activity==='recent'?['first']:[]);
   expect(getTrustedReadDiagnostics(result)?.lastCheckedPublishedAt).toBe(owner===profile&&date?date:undefined);
   expect(getTrustedReadDiagnostics(result)?.attemptedCount).toBe(1);
   expect(f.events).toEqual(['profile','gate','first']);
  }
  const f=fixture([card('first'),card('never')]);f.controls.allowSample=false;f.controls.detailLimit=1;
  const visit=vi.fn(async(url:string)=>{if(url===profile)return f.home;throw Error('untrusted synthetic failure');});
  const error=await collectVisibleRecentNotes(profile,window.windowStart,window.windowEnd,{visit,scroll:f.scroll},nov28,f.controls).catch(e=>e);
  expect(getTrustedReadDiagnostics(error)).toMatchObject({attemptedCount:1,verifiedCount:0});
  expect(getTrustedReadDiagnostics(error)?.lastCheckedPublishedAt).toBeUndefined();
  expect(visit).toHaveBeenCalledTimes(2);expect(f.scroll).not.toHaveBeenCalled();expect(f.controls.beforeDetail).toHaveBeenCalledOnce();
  const other=await collectVisibleRecentNotes(profile,window.windowStart,window.windowEnd,{
   visit:async url=>url===profile?f.home:{...await f.visit(url),url:profile+'/different-note'},scroll:f.scroll,
  },nov28,f.controls);
  expect(other).toMatchObject({activity:'unknown',notes:[]});expect(getTrustedReadDiagnostics(other)).toMatchObject({attemptedCount:1});
  expect(getTrustedReadDiagnostics(other)?.lastCheckedPublishedAt).toBeUndefined();
  f.controls.allowSample=true;await expect(readNov28(f)).rejects.toThrow(/单篇日期核对/);
 });
 it('单篇路径优先第一个普通笔记，即使主页已标旧日期也进详情；无普通笔记才核对第一个置顶',async()=>{
  for(const [cards,chosen] of [
   [[card('pin',recent,true),card('old',old),card('next',recent)],'old'],
   [[card('pin',old,true),card('pin2',recent,true)],'pin'],
  ] as const){
   const f=fixture([...cards],{newest:true,end:true});f.controls.allowSample=false;f.controls.detailLimit=1;
   const result=await readNov28(f);expect(result).toMatchObject({scope:'recent',activity:'unknown',notes:[]});
   expect(getTrustedReadDiagnostics(result)).toMatchObject({attemptedCount:1,lastCheckedPublishedAt:old});
   expect(f.events).toEqual(['profile','gate',chosen]);
  }
 });
 it('单篇路径的主页日期冲突或缺少卡片时停止，不滚动或尝试其他笔记',async()=>{
  for(const cards of [[],[card('same',old),card('same',recent)]]){
   const f=fixture(cards,{newest:true,end:true});f.controls.allowSample=false;f.controls.detailLimit=1;
   const result=await readNov28(f);expect(result).toMatchObject({scope:'recent',activity:'unknown',notes:[]});
   expect(getTrustedReadDiagnostics(result)).toMatchObject({attemptedCount:0});expect(f.events).toEqual(['profile']);
  }
 });
 it('省略抽样授权时遇到主页旧帖即停，显式抽样授权可以取得非近期样本',async()=>{
  const cards=[card('old','2026-10-23'),card('undated'),card('edited','编辑于 10-30')];
  const f=fixture(cards,{detail:id=>({dateText:id==='old'?'2026-10-23':id==='edited'?'编辑于 10-30':''})});
  delete f.controls.allowSample;
  expect(await readNov28(f)).toMatchObject({scope:'recent',activity:'unknown',notes:[]});expect(f.events).toEqual(['profile']);
  f.controls.allowSample=true;
  const sample=await readNov28(f);
  expect(sample.scope).toBe('sample');expect(sample.notes.map(n=>n.publishedAt)).toEqual(['2026-10-23','','']);
 });
 it('真实断线标记贯穿采集，保留已经核实的进度并在下一个候选前停止整批',async()=>{
  const cards=['first','disconnect','never'].map(id=>card(id,'2026-10-30'));
  const f=fixture(cards,{end:true,detail:()=>({dateText:'2026-10-30'})});f.controls.allowSample=false;
  // This offline process owns no browser. Its guard produces the actual connection-loss diagnostic.
  const lost=await readRecentNotes(profile,window.windowStart,window.windowEnd,f.controls).catch(e=>e);
  expect(getTrustedReadDiagnostics(lost)).toMatchObject({abortBatch:true});
  const visited:string[]=[];
  const err=await collectVisibleRecentNotes(profile,window.windowStart,window.windowEnd,{
   async visit(url){visited.push(url);if(url===cards[1].url)throw lost;return f.visit(url);},scroll:f.scroll,
  },nov28,f.controls).catch(e=>e);
  expect(visited).toEqual([profile,cards[0].url,cards[1].url]);
  expect(getTrustedReadDiagnostics(err)).toMatchObject({abortBatch:true,verifiedCount:1});
  expect(getTrustedReadDiagnostics(new Error('专用浏览器连接已断开'))).toBeUndefined();
 });
 it('10月23日发布的笔记不会因10月30日有评论而入窗；卡片评论时间及正文内排序和终点标记不作主页证据',async()=>{
  const element=(innerText:string,within:''|'card'|'comment'='')=>({
   innerText,getClientRects:()=>[{}],getAttribute:()=>null,closest:(selector:string)=>within==='comment'&&selector.includes('.comment-item')||within==='card'&&selector.includes('.note-card')?{}:null,
  });
  let published=true;
  const comment=element('2026-10-30','comment');
  const visibleCard={...element(''),querySelectorAll:(selector:string)=>{
   if(selector==='a[href]')return [{...element(''),href:card('oct23').url}];
   if(selector==='.publish-date')return published?[comment,element('2026-10-23')]:[comment];
   if(selector==='time')return [comment,element('2026-10-30')];
   return [];
  }};
  const posted={...element(''),querySelectorAll:(selector:string)=>{
   if(selector.startsWith('.note-item,'))return [visibleCard];
   if(selector==='.sort-container .active')return [element('最新','card')];
   if(selector.startsWith('.feeds-end,'))return [element('没有更多了','card')];
   return [];
  }};
  const document={body:{innerText:''},querySelectorAll:(selector:string)=>selector==='#userPostedFeeds'?[posted]:[]};
  const shot=()=>runInNewContext(visibleXhsSnapshotExpression,{document,location:new URL(profile),URL,getComputedStyle:()=>({visibility:'visible',display:'block'})}) as VisibleXhsPage;
  expect(shot().postedFeed).toMatchObject({newest:false,end:false,cards:[{dateText:'2026-10-23'}]});
  const f=fixture([],{detail:()=>({dateText:'编辑于 2026-10-30'})});f.controls.allowSample=false;
  const visit=vi.fn(async(url:string)=>url===profile?shot():f.visit(url));
  const read=()=>collectVisibleRecentNotes(profile,window.windowStart,window.windowEnd,{visit,scroll:async()=>shot()},nov28,f.controls);
  expect((await read()).notes).toEqual([]);expect(visit).toHaveBeenCalledTimes(1);
  published=false;expect(shot().postedFeed?.cards[0].dateText).toBe('');
  expect(await read()).toMatchObject({scope:'recent',activity:'unknown',notes:[]});expect(f.controls.beforeDetail).toHaveBeenCalledOnce();
 });
 it('只从控件本身取得发布时间的文字、可访问名称、可见提示、datetime；冲突保留未知',async()=>{
  type Mark={selector:string;text?:string;attrs?:Record<string,string>;inside?:string;hidden?:boolean;sibling?:string};
  function dateElement(mark:Mark){
   return {innerText:mark.text??'',getClientRects:()=>mark.hidden?[]:[{}],getAttribute:(name:string)=>mark.attrs?.[name]??null,
    closest:(selector:string)=>mark.inside&&selector.includes(mark.inside)?{}:null,
    previousElementSibling:mark.sibling?{innerText:mark.sibling,getClientRects:()=>[{}]}:null};
  }
  const plain=(text='')=>dateElement({selector:'',text});
  const scoped=profile+'/post';
  function snap(marks:Mark[],detail=false){
   const nodes=marks.map(mark=>({mark,node:dateElement(mark)}));
   const root={...plain(),querySelector:()=>null,querySelectorAll:(selector:string)=>{
    if(selector.startsWith('.note-meta,'))return [{...plain(),querySelectorAll:()=>nodes.filter(({mark})=>mark.selector==='metadata span').map(item=>item.node)}];
    if(selector==='a[href]')return [{...plain(),href:scoped}];
    if(selector==='#detail-title')return [plain('合成标题')];
    if(selector==='#detail-desc')return [plain('这是隔离的合成测试正文内容。')];
    if(selector.startsWith('.author-container a'))return [{...plain(),href:profile}];
    return nodes.filter(({mark})=>selector.split(', ').includes(mark.selector)).map(item=>item.node);
   }};
   const posted={...plain(),querySelectorAll:(selector:string)=>selector.startsWith('.note-item,')?[root]:selector.startsWith('.feeds-end,')?[plain('没有更多了')]:[]};
   const document={body:{innerText:''},querySelectorAll:(selector:string)=>selector===(detail?'#noteContainer':'#userPostedFeeds')?[detail?root:posted]:[]};
   return runInNewContext(visibleXhsSnapshotExpression,{document,location:new URL(detail?scoped:profile),URL,getComputedStyle:()=>({visibility:'visible',display:'block'})}) as VisibleXhsPage;
  }
  const iso={selector:'[itemprop~="datePublished"]',attrs:{datetime:'2026-10-29T16:20:00Z'}};
  const tip={selector:'time',attrs:{title:'发布时间：2026-10-30'}};
  const accessible={selector:'[aria-label^="发布"]',attrs:{'aria-label':'发布日期：2026-10-30'}};
  const byLabel={selector:'time',sibling:'发布时间：',attrs:{datetime:'2026-10-30T00:20:00+08:00'}};
  const plainLabel={selector:'metadata span',text:'发布时间：2026-10-30'};
  const adjacent={selector:'metadata span',sibling:'发布日期：',text:'10-30'};
  for(const mark of [iso,tip,accessible,byLabel,plainLabel,adjacent]){
   const home=snap([mark]),note=snap([accessible,iso],true),f=fixture([]);
   f.controls.allowSample=false;
   const result=await collectVisibleRecentNotes(profile,window.windowStart,window.windowEnd,{visit:async url=>url===profile?home:note,scroll:f.scroll},nov28,f.controls);
   expect(result.notes.map(n=>n.publishedAt)).toEqual(['2026-10-30']);expect(f.controls.beforeDetail).toHaveBeenCalledOnce();
  }
  for(const marks of [[{...iso,hidden:true}],[{...iso,inside:'.comment-item'}],[{...iso,inside:'.recommend-list'}],
   [{...iso,inside:'.title'}],[{...plainLabel,inside:'.nickname'}],[{...plainLabel,inside:'.desc'}],[{...iso,sibling:'编辑时间：'}],[{...iso,text:'编辑于 10-30'}],
   [{selector:'time',attrs:{datetime:'2026-10-30T00:20:00+08:00'}}],[iso,{selector:'.publish-date',text:'2026-10-23'}]]){
   const home=snap(marks),f=fixture([]);f.controls.allowSample=false;
   expect(await collectVisibleRecentNotes(profile,window.windowStart,window.windowEnd,{visit:async url=>url===profile?home:snap(marks,true),scroll:f.scroll},nov28,f.controls))
    .toMatchObject({scope:'recent',activity:'unknown',notes:[]});
   expect(f.controls.beforeDetail).toHaveBeenCalledTimes(marks.length>1?0:1);
  }
 });
 it('无明示排序或逐卡日期时从首屏抽取三篇；未知和编辑日期留空，旧日期保留',async()=>{
  const f=fixture([card('pinned','',true),...Array.from({length:10},(_,i)=>card('n'+i))],{detail:id=>({dateText:id==='n0'?'编辑于 11-20':id==='n1'?'':old})});
  const result=await f.run();
  expect(result).toMatchObject({scope:'sample',activity:'unknown',complete:false});
  expect(result.notes.map(n=>[n.id,n.publishedAt])).toEqual([['n0',''],['n1',''],['n2',old]]);
  expect(f.events).toEqual(['profile','gate','n0','gate','n1','gate','n2']);
  expect(getTrustedReadDiagnostics(result.notes[0])).toMatchObject({ownerId:'synthetic',verifiedCount:1});
 });
 it('三篇样本已足够立即停；不够时最多五个不同页面，失败和重复链接计数正确',async()=>{
  const cards=['a','a','b','c','d','e','f','g'].map(id=>card(id));
  const short=fixture(cards);short.controls.sampleSufficient=vi.fn(async()=>true);
  expect((await short.run()).notes).toHaveLength(3);
  expect(short.controls.sampleSufficient).toHaveBeenCalledTimes(1);
  const f=fixture(cards,{detail:id=>id==='a'?{text:''}:{}});
  f.controls.sampleSufficient=vi.fn(async()=>false);
  expect((await f.run()).notes.map(n=>n.id)).toEqual(['b','c','d','e']);
  expect(f.controls.beforeDetail).toHaveBeenCalledTimes(5);
  expect(f.controls.sampleSufficient).toHaveBeenCalledTimes(2);
  expect(f.events).not.toContain('scroll');
 });
 it('近期核验中已打开的置顶、缺正文、无日期和普通页均计入五次上限；不重开旧页',async()=>{
  const f=fixture([card('p','',true),...['a','b','c','d','e','f'].map(id=>card(id))],{newest:true,detail:id=>({dateText:id==='p'?old:'编辑于 11-20',...(id==='b'?{text:''}:{})})});
  f.controls.sampleSufficient=vi.fn(async()=>false);
  const result=await f.run();
  expect(result.scope).toBe('sample');
  expect(result.notes.map(n=>n.id)).toEqual(['a','c','d']);
  expect(f.events.filter(e=>e!=='gate')).toEqual(['profile','p','a','b','c','d']);
 });
 it('明示最新时置顶旧帖不截断普通帖；验证首个旧普通帖后停止',async()=>{
  const f=fixture([card('pin','',true),card('new'),card('boundary'),card('older')],{newest:true,detail:id=>({dateText:id==='new'?recent:old})});
  const result=await f.run();
  expect(result).toMatchObject({scope:'recent',activity:'recent'});
  expect(result.notes.map(n=>n.id)).toEqual(['new']);
  expect(f.events.filter(e=>e!=='gate')).toEqual(['profile','pin','new','boundary']);
 });
 it('无近期结论须覆盖置顶及其后的普通旧界线；不确定的置顶不能报无更新',async()=>{
  const cards=[card('old'),card('pin','',true),card('never')];
  const complete=fixture(cards,{newest:true});
  expect(await complete.run()).toMatchObject({scope:'recent',activity:'no_recent',notes:[]});
  expect(complete.events.filter(e=>e!=='gate')).toEqual(['profile','pin','old']);
  const unclear=fixture(cards,{newest:true,detail:id=>({dateText:id==='pin'?'编辑于 11-27':old})});
  expect((await unclear.run()).activity).toBe('sample_no_recent');
 });
 it('无排序时不因首篇旧帖而截断；仅可见卡片全部有发布日期才可按日期筛选',async()=>{
  const f=fixture([card('old',old),card('new',recent)],{end:true,detail:()=>({dateText:recent})});
  expect((await f.run()).notes.map(n=>n.id)).toEqual(['new']);
  expect(f.events).toEqual(['profile','gate','new']);
  const oldOnly=fixture([card('old',old),card('older',old)]);
  expect((await oldOnly.run()).activity).toBe('sample_no_recent');
  expect(oldOnly.scroll).not.toHaveBeenCalled();
  const complete=fixture([card('only',old)],{end:true});
  expect(await complete.run()).toMatchObject({activity:'no_recent',notes:[]});
  expect(complete.controls.beforeDetail).not.toHaveBeenCalled();
 });
 it('卡片可见日期与“最新”排序相矛盾时不能在旧帖处截断',async()=>{
  for(const first of [card('old',old),card('old')]){
   const f=fixture([first,card('new',recent)],{newest:true,end:true,detail:id=>({dateText:id==='new'?recent:old})});
   const result=await f.run();expect(result).toMatchObject({scope:'recent',activity:'recent',notes:[{id:'new'}]});
  }
 });
 it('保留已经核实的近期笔记，遇日期不明后不再额外打开抽样',async()=>{
  const f=fixture(['a','b','c','d','e','f','g','h'].map(id=>card(id)),{newest:true,detail:id=>({dateText:id==='f'?'编辑于 11-24':recent})});
  const result=await f.run();
  expect(result.scope).toBe('recent');expect(result.notes).toHaveLength(5);
  expect(f.events).not.toContain('g');
 });
 it('详情切换后在保留的主页继续读取下一屏，未把详情当作主页滚动',async()=>{
  const h1=fixture([card('a')],{newest:true}).home;
  const h2=fixture([card('b'),card('boundary',old)],{newest:true}).home;
  let homeUrl='',detailUrl='';
  const home={async visit(url:string){homeUrl=url;return h1;},async scroll(){expect(homeUrl).toBe(profile);expect(detailUrl).toBe(card('a').url);return h2;}};
  const detail=fixture([],{detail:()=>({dateText:recent})});
  const open=vi.fn(async()=>({async visit(url:string){detailUrl=url;return detail.visit(url);},async scroll(){throw Error('unexpected detail scroll');}}));
  const reader=readerWithProfileTab(profile,home,open,detail.control.signal);
  const result=await collectVisibleRecentNotes(profile,'2026-10-29','2026-11-27',reader,now,detail.controls);
  expect(result.scope).toBe('recent');expect(result.notes.map(n=>n.id)).toEqual(['a','b']);expect(open).toHaveBeenCalledTimes(1);
 });
 it('只将明确空的已发布面板认作无更新，普通空白不作结论',async()=>{
  expect(await fixture([],{empty:true}).run()).toMatchObject({scope:'recent',activity:'no_recent',notes:[]});
  await expect(fixture([]).run()).rejects.toThrow(/没有读到/);
 });
 it('仅有旧授权时停在取样前，且不影响已核实的近期结果',async()=>{
  const f=fixture([card('a'),card('b')]);f.controls.allowSample=false;
  expect(await f.run()).toMatchObject({scope:'recent',activity:'unknown',notes:[]});expect(f.events).toEqual(['profile','gate','a']);
  const r=fixture([card('a',recent),card('b')],{newest:true,detail:id=>({dateText:id==='a'?recent:'编辑于 11-01'})});r.controls.allowSample=false;
  expect(await r.run()).toMatchObject({scope:'recent',notes:[{id:'a'}]});
 });
 it.each(['login','verification','rate_limit'] as const)('平台拦截 %s 要求整批停止且不再导航',async block=>{
  const f=fixture([card('a'),card('b'),card('c')],{block});
  const e=await f.run().catch(e=>e);
  expect(getTrustedReadDiagnostics(e)).toMatchObject({abortBatch:true});
  expect(f.events).toEqual(['profile','gate','a']);
 });
 it('待确认时取消立即结束；自动或手动 gate 抛错和模型检查异常原样抛出',async()=>{
  const f=fixture([card('a'),card('b')]);
  let entered!:()=>void;const ready=new Promise<void>(r=>{entered=r;});
  f.controls.beforeDetail=()=>{entered();return new Promise(()=>{});};
  const pending=f.run();await ready;f.control.abort();await expect(pending).rejects.toThrow(/取消/);
  expect(f.events).toEqual(['profile']);
  const e=Error('synthetic hook error'),g=fixture([card('a')]);g.controls.beforeDetail=async()=>{throw e;};
  await expect(g.run()).rejects.toBe(e);expect(g.events).toEqual(['profile']);
  const m=fixture(['a','b','c','d'].map(id=>card(id)));m.controls.sampleSufficient=async()=>{throw e;};
  await expect(m.run()).rejects.toBe(e);expect(m.events).not.toContain('d');
  await expect(readRecentNotes(profile,'2026-10-29','2026-11-27')).rejects.toThrow(/逐篇读取控制/);
 });
 it('DOM 自身的可见排序控件和空提示才构成证据；卡片正文中的“最新”、隐私遮挡不构成证据',()=>{
  const base=(innerText:string)=>({innerText,getClientRects:()=>[{}],getAttribute:()=>null});
  let marker=false,mask=false,loading=false;
  const posted={...base(''),querySelectorAll:(selector:string)=>{
   if(loading&&selector==='[role="progressbar"]')return [base('')];
   if(marker&&selector==='.sort-container .active')return [base('最新')];
   if(selector.startsWith('.empty,'))return [base('还没有发布笔记')];
   return [];
  }};
  const document={body:{innerText:''},querySelectorAll:(selector:string)=>selector==='#userPostedFeeds'?[posted]:[]};
  const shot=()=>{posted.innerText=mask?'仅自己可见':'最新';return runInNewContext(visibleXhsSnapshotExpression,{document,location:new URL(profile),URL,getComputedStyle:()=>({visibility:'visible',display:'block'})}) as VisibleXhsPage;};
  expect(shot().postedFeed).toMatchObject({newest:false,empty:true});
  marker=true;mask=true;expect(shot().postedFeed).toMatchObject({newest:true,empty:false});
  mask=false;loading=true;expect(shot().postedFeed).toMatchObject({empty:false,incomplete:true});
 });
 it('第161张以后仍可能有新笔记，无法解析或作者不符的卡片也会阻止结束标记和旧帖截断作证',async()=>{
  type CardMarkup={href?:string;date:string;byline?:string};
  function snapshot(items:CardMarkup[]):VisibleXhsPage{
   const el=(innerText='')=>({innerText,getClientRects:()=>[{}],getAttribute:()=>null});
   const rendered=items.map(item=>({...el(),querySelectorAll:(selector:string)=>{
    if(selector==='a[href]')return item.href?[{...el(),href:item.href}]:[];
    if(selector.startsWith('.author a[href]'))return item.byline?[{...el(),href:item.byline}]:[];
    if(selector==='.publish-date')return [el(item.date)];return [];
   }}));
   const root={...el(),querySelectorAll:(selector:string)=>{
    if(selector.startsWith('.note-item,'))return rendered;
    if(selector==='.sort-container .active')return [el('最新')];
    if(selector.startsWith('.feeds-end,'))return [el('没有更多了')];
    // Ordinary profile controls outside a card are intentionally irrelevant.
    if(selector==='a[href]')return [{...el(),href:'https://example.com/help'}];return [];
   }};
   const document={body:{innerText:''},querySelectorAll:(selector:string)=>selector==='#userPostedFeeds'?[root]:[]};
   return runInNewContext(visibleXhsSnapshotExpression,{document,location:new URL(profile),URL,getComputedStyle:()=>({visibility:'visible',display:'block'})}) as VisibleXhsPage;
  }
  const oldCards=Array.from({length:161},(_,i)=>({href:card('old'+i).url,date:old}));
  const variants=[
   [...oldCards,{href:card('new').url,date:recent}],
   [{date:recent},oldCards[0]],
   [{href:profile+'Other/new',date:recent},oldCards[0]],
   [{href:'https://www.xiaohongshu.com/explore/new',date:recent,byline:profile+'Other'},oldCards[0]],
  ];
  for(const data of variants){
   const home=snapshot(data);
   expect(home.postedFeed).toMatchObject({newest:true,end:true,incomplete:true});
   expect(home.noteLinks.length).toBeLessThanOrEqual(160);
   const f=fixture([]);
   const read=()=>collectVisibleRecentNotes(profile,'2026-10-29','2026-11-27',{visit:url=>url===profile?Promise.resolve(home):f.visit(url),scroll:f.scroll},now,f.controls);
   expect(await read()).toMatchObject({scope:'sample',activity:'sample_no_recent'});expect(f.scroll).not.toHaveBeenCalled();
   f.controls.allowSample=false;expect(await read()).toMatchObject({scope:'recent',activity:'unknown',notes:[]});
  }
  expect(snapshot([oldCards[0]]).postedFeed?.incomplete).toBe(false);
 });
});
