import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {freshTestDb} from './helpers.js';
import {createCreator} from '../src/services/creator-service.js';
import {createTagRun,executeTagRun,getTagRun,getTagHistory,cancelTagRun,retryTagRun,interruptTagRuns,hasActiveTagRuns,tagAccounts,tagResultState} from '../src/services/creator-tagging.js';
import {queryLibrary} from '../src/services/rd1-library.js';
import type {RecentNotes,TagReadControls} from '../src/domain/tagging-contracts.js';
import {PGY_DICTIONARY_VERSION,PGY_TAG_PROMPT} from '../src/domain/pgy-tag-dictionary.js';
import {hasPgyPersonaEvidence} from '../src/domain/pgy-persona-evidence.js';
import {err} from '../src/domain/errors.js';
import {collectVisibleRecentNotes,type VisibleXhsPage} from '../src/services/xhs-browser.js';
import {createProject} from '../src/services/project-service.js';
import {addToProject} from '../src/services/opportunity-service.js';
import {getNextTagNote,allowNextTagNote,saveTagReadSettings} from '../src/services/tag-read-settings.js';
let env:ReturnType<typeof freshTestDb>;
beforeEach(()=>env=freshTestDb());afterEach(()=>env.cleanup());
function person(){return createCreator(env.db,{displayName:'合成达人',tags:['原表母婴'],accounts:[{platform:'xiaohongshu',nickname:'合成账号',platformUserId:'test123',profileUrl:'https://www.xiaohongshu.com/user/profile/test123'}]});}
function secondPerson(){return createCreator(env.db,{displayName:'Second',accounts:[{platform:'xiaohongshu',nickname:'Second account',profileUrl:'https://www.xiaohongshu.com/user/profile/second'}]});}
const now=new Date('2026-10-30T02:00:00Z');
function notes(activity='跑步'):RecentNotes{return {complete:false,coverage:'合成2篇正文，视频未读取',notes:[{id:'n1',url:'https://www.xiaohongshu.com/explore/n1',title:'训练计划',text:'今天我做了'+activity+'的专项训练。',publishedAt:'2026-10-20',mediaType:'text_image'},{id:'n2',url:'https://www.xiaohongshu.com/explore/n2',title:activity,text:'分享这次'+activity+'训练的过程和体会。',publishedAt:'2026-10-21',mediaType:'video'}]};}
const caller=(tag='跑步')=>async(_s:string,input:any)=>input.phase==='note'?{tags:[tag],reason:'本篇明确描述',quoteId:1}:{tags:[tag],reason:'多篇内容相符'};
function make(c:ReturnType<typeof person>,key='tag'){return createTagRun(env.db,{accountIds:[c.accounts[0].id],consent:true,idempotencyKey:key},now);}
it('freezes exact account and window, blocks duplicate in-flight creators and validates scope/consent',()=>{
 const c=person(),r=make(c);expect(r.windowStart).toBe('2026-10-01');expect(r.windowEnd).toBe('2026-10-30');expect(make(c).id).toBe(r.id);expect(()=>make(c,'other')).toThrow();
 expect(()=>createTagRun(env.db,{accountIds:[c.accounts[0].id],consent:false,idempotencyKey:'no'})).toThrow();expect(()=>createTagRun(env.db,{accountIds:['bad'],consent:true,idempotencyKey:'bad'})).toThrow();
});
it.each(['profile','owner','archived','removed'] as const)('rejects the entire confirmed batch if an account changed before POST (%s)',change=>{
 const first=person(),second=secondPerson();
 const expected=tagAccounts(env.db,[first.id,second.id]).map(({accountId,creatorId,profileUrl})=>({accountId,creatorId,profileUrl}));
 const id=second.accounts[0].id;
 if(change==='profile')env.db.prepare('UPDATE platform_accounts SET profile_url=? WHERE id=?').run('https://www.xiaohongshu.com/user/profile/updated',id);
 if(change==='owner')env.db.prepare('UPDATE platform_accounts SET creator_id=? WHERE id=?').run(first.id,id);
 if(change==='archived')env.db.prepare('UPDATE creators SET archived=1 WHERE id=?').run(second.id);
 if(change==='removed')env.db.prepare('DELETE FROM platform_accounts WHERE id=?').run(id);
 const create=()=>createTagRun(env.db,{accountIds:[first.accounts[0].id,id],expectedAccounts:expected,consent:true,idempotencyKey:'changed-scope'},now);
 expect(create).toThrowError(expect.objectContaining({httpStatus:409,message:expect.stringContaining('重新确认')}));
 expect(env.db.prepare('SELECT COUNT(*) FROM tagging_runs').pluck().get()).toBe(0);
 expect(env.db.prepare('SELECT 1 FROM rd1_receipts WHERE key=?').get('changed-scope')).toBeUndefined();
});
it('checks the whole confirmed set regardless of order and returns the original receipt on identical retries',()=>{
 const first=person(),second=secondPerson();
 const expected=tagAccounts(env.db,[first.id,second.id]).map(({accountId,creatorId,profileUrl})=>({accountId,creatorId,profileUrl}));
 const input={accountIds:expected.map(r=>r.accountId),expectedAccounts:[...expected].reverse(),consent:true,idempotencyKey:'confirmed-set'};
 for(const wrong of [[],[expected[0]],[expected[0],expected[0]],[...expected,{...expected[0],accountId:'extra'}]]){
  expect(()=>createTagRun(env.db,{...input,expectedAccounts:wrong},now)).toThrowError(expect.objectContaining({httpStatus:409}));
 }
 expect(()=>createTagRun(env.db,{...input,expectedAccounts:null as never},now)).toThrowError(expect.objectContaining({httpStatus:400}));
 const run=createTagRun(env.db,input,now);
 expect(run.items.map(r=>r.accountId)).toEqual(input.accountIds);
 env.db.prepare('UPDATE platform_accounts SET profile_url=NULL WHERE id=?').run(expected[0].accountId);
 expect(createTagRun(env.db,input,now)).toEqual(run);
 expect(env.db.prepare('SELECT COUNT(*) FROM tagging_runs').pluck().get()).toBe(1);
});
it('classifies every note, publishes latest successful tags and preserves immutable prior versions and original tags',async()=>{
 const c=person(),r=make(c);let calls=0;
 const initial=tagResultState(env.db);expect(initial.revision).toBe(0);
 await executeTagRun(env.db,r.id,{read:async()=>notes(),call:async(s,input)=>{calls++;return caller()(s,input);}});
 expect(calls).toBe(3);const old=getTagHistory(env.db,c.id);expect(old[0]).toMatchObject({tags:['跑步'],taxonomyVersion:PGY_DICTIONARY_VERSION});expect(old[0].notes).toHaveLength(2);expect(getTagRun(env.db,r.id).items[0].status).toBe('ready');
 const r2=make(c,'second');await executeTagRun(env.db,r2.id,{read:async()=>notes('游泳'),call:caller('游泳')});
 expect(tagResultState(env.db)).toEqual({workspace:initial.workspace,revision:2,active:false});
 expect(getTagHistory(env.db,c.id).map(x=>x.tags)).toEqual([['游泳'],['跑步']]);expect(getTagHistory(env.db,c.id)[1]).toEqual(old[0]);expect(env.db.prepare('SELECT tags FROM creators WHERE id=?').get(c.id)).toEqual({tags:'["原表母婴"]'});
 const row=queryLibrary(env.db,{dataset:'creators',filters:[{field:'aiCurrentTags',op:'contains',value:'游泳'}]}).items[0];expect(row.values.aiCurrentTags).toEqual(['游泳']);expect(row.values.tags).toEqual(['原表母婴']);
});
it('fails closed for no dated recent text, fabricated quotes or novel aggregate tags and never clears previous labels',async()=>{
 const c=person();await executeTagRun(env.db,make(c).id,{read:async()=>notes(),call:caller()});const prior=getTagHistory(env.db,c.id);
 for(const [key,read,call] of [
 ['empty',async()=>({...notes(),notes:[]}),caller()],
 ['old',async()=>({...notes(),notes:notes().notes.map(n=>({...n,publishedAt:'2026-01-01'}))}),caller()],
 ['quote',async()=>notes(),async()=>({tags:['跑步'],reason:'无依据',quote:'不存在的文字'})],
 ['aggregate',async()=>notes(),async(s:string,input:any)=>input.phase==='note'?caller()(s,input):{tags:['游泳']}],
 ] as const){const r=make(c,key);await executeTagRun(env.db,r.id,{read,call});expect(getTagRun(env.db,r.id).items[0].status).toBe('error');expect(getTagHistory(env.db,c.id)).toEqual(prior);}
 expect(tagResultState(env.db).revision).toBe(1);
});
it('rejects whole responses with any non-canonical word at either stage, including mixed or padded labels, without echoing it',async()=>{
 const c=person();await executeTagRun(env.db,make(c).id,{read:async()=>notes(),call:caller()});const prior=getTagHistory(env.db,c.id);
 const foreign='untrusted-output-123';
 for(const phase of ['note','summary'])for(const [index,tags] of [[foreign],['跑步',foreign],[' 跑步'],['形式']].entries()){
  const run=make(c,phase+index),call=vi.fn(async(s:string,input:any)=>input.phase===phase?{tags,reason:'测试依据',quoteId:input.phase==='note'?1:null}:caller()(s,input));
  const {items:[item]}=await executeTagRun(env.db,run.id,{read:async()=>notes(),call});
  expect(item).toMatchObject({status:'error',tags:[],versionId:null});
  expect(item.error).toContain(phase==='note'?'逐篇候选':'账号汇总');expect(item.error).toContain('蒲公英词表');expect(item.error).not.toContain(foreign);
  expect(call.mock.calls.every(([instruction])=>instruction.includes(PGY_TAG_PROMPT))).toBe(true);
  expect(getTagHistory(env.db,c.id)).toEqual(prior);
 }
});
it('enforces a maximum of five account labels and only sends verified candidates to the account decision',async()=>{
 const c=person(),terms=['跑步','游泳','职场干货','美食教程','探店','开箱'];
 const read=async()=>({...notes(),notes:notes().notes.map(n=>({...n,text:'这篇合成笔记涵盖了'+terms.join('、')+'内容。'}))});
 for(const [index,final] of [terms.slice(0,5),terms,['测评']].entries()){
  const run=make(c,'summary-limit'+index);
  const call=vi.fn(async(instruction:string,input:any)=>{
   expect(instruction).toContain(PGY_TAG_PROMPT);
   if(input.phase==='note')return {tags:terms,quoteId:1,reason:'本篇的内容证据'};
   expect(input.candidateTags).toEqual(terms);return {tags:final,reason:'依逐篇证据选择'};
  });
  const {items:[item]}=await executeTagRun(env.db,run.id,{read,call});
  expect(item.status).toBe(index===0?'ready':'error');expect(getTagHistory(env.db,c.id)).toHaveLength(1);
  if(index===1)expect(item.error).toContain('超过 5 项');
  if(index===2)expect(item.error).toContain('缺少逐篇依据');
 }
});
it('resolves a numbered passage to the source, shows progress and excludes a bad citation from the summary',async()=>{
 const c=person(),r=make(c),body='开箱前的天气记录。'.repeat(45)+'跑步时我调整了步幅，记录了每公里用时。';
 const read=async()=>({...notes(),notes:notes().notes.map(note=>({...note,text:body}))});
 const result=await executeTagRun(env.db,r.id,{read,call:async(_s,input:any)=>{
  if(input.phase==='summary'){
   expect(input.candidateTags).toEqual(['跑步']);
   expect(input.notes.map((n:any)=>n.id)).toEqual(['n2']);
   expect(getTagRun(env.db,r.id).items[0].analyzedCount).toBe(2);
   return {tags:['跑步'],reason:'笔记记录跑步'};
  }
  const passages:string[]=input.note.passages;
  expect(passages.length).toBeGreaterThan(1);
  expect(passages.every(s=>body.includes(s))).toBe(true);
  if(input.note.id==='n1')return {tags:['开箱'],quoteId:passages.length+1,quote:passages[0],reason:'无效引用编号'};
  expect(getTagRun(env.db,r.id).items[0]).toMatchObject({status:'analyzing',analyzedCount:1,noteCount:2});
  return {tags:['跑步'],quoteId:passages.length,reason:'逐公里记录'};
 }});
 expect(result.items[0]).toMatchObject({status:'ready',tags:['跑步'],analyzedCount:2});
 expect(result.items[0].coverage).toContain('1 篇的 AI 引用未能对应原文');
 const [version]=getTagHistory(env.db,c.id);
 expect(version.notes).toHaveLength(1);
 expect(version.notes[0].quote).toContain('记录了每公里用时');
 expect(body.includes(version.notes[0].quote)).toBe(true);
});
it('keeps a legacy taxonomy-free version intact when either recent or sample account evidence abstains',async()=>{
 const c=person(),old=make(c,'legacy-free-label');cancelTagRun(env.db,old.id);
 const legacy={id:'v-legacy',creatorId:c.id,accountId:c.accounts[0].id,runId:old.id,windowStart:old.windowStart,windowEnd:old.windowEnd,
  createdAt:now.toISOString(),tags:['原有自由标签'],coverage:'旧证据',notes:[]};
 env.db.prepare('INSERT INTO creator_tag_versions(id,creator_id,account_id,run_id,tags_json,detail_json,created_at) VALUES(?,?,?,?,?,?,?)')
  .run(legacy.id,legacy.creatorId,legacy.accountId,legacy.runId,JSON.stringify(legacy.tags),JSON.stringify(legacy),legacy.createdAt);
 for(const scope of ['recent','sample']){
  const run=scope==='recent'?make(c,'empty-recent'):sampleRun(c,'empty-sample');
  const {items:[item]}=await executeTagRun(env.db,run.id,{
   read:scope==='recent'?async()=>notes():readDates(Array(4).fill('2026-08-01')),
   call:async(s,input:any)=>input.phase==='summary'?{tags:[],reason:'不足以代表账号'}:caller()(s,input),
  });
  expect(item).toMatchObject({status:'noted',tags:[],versionId:null});expect(getTagHistory(env.db,c.id)).toEqual([legacy]);
 }
});
it('requires direct persona evidence from the author and rejects a model quote cropped out of another person’s dialogue',async()=>{
 for(const [label,quote,source,allowed] of [
  ['医生','我是一名医生','我是一名医生，今天分享门诊经历。',true],
  ['医生','作为一名医生，我在门诊工作。','作为一名医生，我在门诊工作。',true],
  ['医生','我是医生','采访对象说：“我是医生，工作很忙。”',false],
  ['医生','我是医生','采访对象回答：\n我是医生，具体在门诊工作。',false],
  ['医生','我是医生','如果我是医生，我会怎么处理？',false],
  ['医生','我是医生','我是医生的邻居，偶尔一起散步。',false],
  ['医生','我不是医生。','我不是医生。',false],
  ['留学背景','我曾在加拿大留学。','我曾在加拿大留学。',true],
  ['留学背景','我去过加拿大。','我去过加拿大。',false],
  ['留学背景','我在给准备留学的朋友做行程。','我在给准备留学的朋友做行程。',false],
  ['骑行爱好者','我一直很喜欢骑行。','我一直很喜欢骑行。',true],
 ] as const)expect(hasPgyPersonaEvidence(label,quote,source)).toBe(allowed);
 const c=person(),quote='我是一名医生';
 for(const [i,body] of [quote+'，今天分享门诊经历。','采访对象说：“'+quote+'，今天在门诊工作。”'].entries()){
  const run=make(c,'persona'+i),read=async()=>({...notes(),notes:[{...notes().notes[0],text:body}]});
  const call=vi.fn(async(_s:string,input:any)=>input.phase==='note'?{tags:['医生'],quote,reason:'本人身份自述'}:{tags:['医生'],reason:'核对本人自述'});
  const {items:[item]}=await executeTagRun(env.db,run.id,{read,call});
  expect(item.status).toBe(i===0?'ready':'error');expect(call).toHaveBeenCalledTimes(i===0?2:1);
  expect(getTagHistory(env.db,c.id)).toHaveLength(1);
  if(i===1)expect(item.error).toContain('本人直接自述');
 }
});
it('ignores cancelled late results, preserves completed items, and requires new consent to retry',async()=>{
 const c=person(),r=make(c);let release!:(x:RecentNotes)=>void;const work=executeTagRun(env.db,r.id,{read:()=>new Promise(resolve=>release=resolve),call:caller()});
 cancelTagRun(env.db,r.id);expect(hasActiveTagRuns(env.db)).toBe(true);expect(()=>retryTagRun(env.db,r.id,true)).toThrow();release(notes());await work;expect(getTagHistory(env.db,c.id)).toEqual([]);expect(hasActiveTagRuns(env.db)).toBe(false);
 expect(()=>retryTagRun(env.db,r.id,false)).toThrow();retryTagRun(env.db,r.id,true);await executeTagRun(env.db,r.id,{read:async()=>notes(),call:caller()});expect(getTagHistory(env.db,c.id)).toHaveLength(1);
});
it('interrupts unfinished jobs after restart and refuses changed account identity',async()=>{
 const c=person(),r=make(c);interruptTagRuns(env.db);expect(getTagRun(env.db,r.id).status).toBe('interrupted');retryTagRun(env.db,r.id,true);
 env.db.prepare('UPDATE platform_accounts SET profile_url=? WHERE id=?').run('https://www.xiaohongshu.com/user/profile/changed',c.accounts[0].id);
 await executeTagRun(env.db,r.id,{read:async()=>notes(),call:caller()});expect(getTagHistory(env.db,c.id)).toEqual([]);expect(getTagRun(env.db,r.id).items[0].error).toMatch(/账号|主页/);
});
it('retains an unclassified note as evidence and records insufficient evidence when every note lacks a candidate',async()=>{
 const c=person(),r=make(c);await executeTagRun(env.db,r.id,{read:async()=>notes(),call:async(s,input:any)=>input.phase==='note'&&input.note.id==='n1'?{tags:[],reason:'没有足够主题',quote:''}:caller()(s,input)});
 expect(getTagRun(env.db,r.id).items[0].status).toBe('ready');expect(getTagHistory(env.db,c.id)[0].notes[0].tags).toEqual([]);
 const prior=getTagHistory(env.db,c.id),r2=make(c,'empty-all');await executeTagRun(env.db,r2.id,{read:async()=>notes(),call:async(_s,input:any)=>({tags:[],reason:'没有足够主题',quoteId:input.phase==='note'?1:null})});
 expect(getTagRun(env.db,r2.id).items[0].status).toBe('noted');expect(getTagHistory(env.db,c.id)).toEqual(prior);
});

it('accepts a selected author’s nested note link, keeps the signed URL only in local evidence, and rejects another author or note ID',async()=>{
 const c=person(),run=make(c),profile=c.accounts[0].profileUrl!;
 const good={...notes().notes[0],url:profile+'/n1?xsec_token=private-test-token'};
 const wrongAuthor={...notes().notes[1],url:'https://www.xiaohongshu.com/user/profile/someone_else/n2'};
 const differentNote={...good,id:'wrong'};
 const call=vi.fn(caller());
 await executeTagRun(env.db,run.id,{read:async()=>({complete:false,coverage:'untrusted private-test-token',notes:[wrongAuthor,differentNote,good]}),call});
 const item=getTagRun(env.db,run.id).items[0];
 expect(item).toMatchObject({status:'ready',noteCount:1});
 expect(item.coverage).toContain('账号不匹配 2 篇');
 expect(item.coverage).not.toContain('private-test-token');
 expect(call).toHaveBeenCalledTimes(2);
 expect(JSON.stringify(call.mock.calls)).not.toMatch(/https?:|xsec_token|private-test-token/);
 expect(getTagHistory(env.db,c.id)[0].notes.map(n=>n.url)).toEqual([good.url]);
});

it('separates undated, expired and insufficient text when every returned note is filtered out',async()=>{
 const c=person(),run=make(c),n=notes().notes[0],call=vi.fn(caller());
 const read:RecentNotes={notes:[{...n,publishedAt:'2026-02-31'},{...n,publishedAt:'2026-09-30'},
  {...n,text:'不足八字'}],coverage:'https://reader.invalid?token=private',complete:false};
 await executeTagRun(env.db,run.id,{read:async()=>read,call});
 const item=getTagRun(env.db,run.id).items[0];
 expect(item).toMatchObject({status:'error',noteCount:0});
 expect(item.error).toContain('未调用 AI');
 expect(item.coverage).toContain('发布日期无法核实 1 篇');
 expect(item.coverage).toContain('不在本次日期范围 1 篇');
 expect(item.coverage).toContain('正文不足或无法采用 1 篇');
 expect(item.coverage).not.toContain('private');
 expect(call).not.toHaveBeenCalled();
});

it('classifies both inclusive window boundaries individually without sending any rejected title or body to either model phase',async()=>{
 const c=person(),run=make(c),profile=c.accounts[0].profileUrl!,call=vi.fn(caller());
 const input=[
  ['early','2026-09-30','OUTSIDE_BEFORE'],['first',run.windowStart,'IN_FIRST'],
  ['undated','','NO_PUBLISH_DATE'],['malformed','2026-11-31','INVALID_PUBLISH_DATE'],
  ['final',run.windowEnd,'IN_LAST'],['future','2026-10-31','OUTSIDE_AFTER'],
  ['first',run.windowStart,'DUPLICATE_BODY'],
 ];
 const received=input.map(([id,publishedAt,marker])=>({id,publishedAt,url:profile+'/'+id+'?xsec_token=local-only',
  title:'title-'+marker,text:'Text in synthetic publication '+marker,mediaType:'text_image' as const}));
 await executeTagRun(env.db,run.id,{read:async()=>({notes:received,coverage:'synthetic',complete:false}),call});
 const sent=call.mock.calls.map(([,v])=>v);
 expect(sent.map(v=>v.phase)).toEqual(['note','note','summary']);
 expect(sent.filter(v=>v.phase==='note').map(v=>[v.note.id,v.note.publishedAt])).toEqual([['first',run.windowStart],['final',run.windowEnd]]);
 expect(sent[2].notes.map((note:{id:string})=>note.id)).toEqual(['first','final']);
 expect(JSON.stringify(sent)).not.toMatch(/OUTSIDE_BEFORE|OUTSIDE_AFTER|NO_PUBLISH_DATE|INVALID_PUBLISH_DATE|DUPLICATE_BODY|xsec_token/);
 expect(getTagHistory(env.db,c.id)[0].notes.map(n=>n.id)).toEqual(['first','final']);
});

it('ends recent-only verification at the first undated detail, without classifying it or visiting another card',async()=>{
 const c=person(),run=make(c),profile=c.accounts[0].profileUrl!,call=vi.fn(caller());
 const links=[profile+'/n1?xsec_token=private-test',profile+'/n2'];
 const home:VisibleXhsPage={url:profile,blocked:null,note:null,noteLinks:links,postedFeed:{newest:false,end:false,cards:links.map(url=>({url,pinned:false,dateText:''}))}};
 const visited:string[]=[];
 const read=(url:string,start:string,end:string,controls:TagReadControls)=>collectVisibleRecentNotes(url,start,end,{
  async visit(href){visited.push(href);return href===profile?home:{url:href,blocked:null,noteLinks:[],note:{title:'标题',text:'该正文因没有可核实的发布日期不能外发。',dateText:'',authorUrl:profile,mediaType:'text_image'}};},
  async scroll(){throw Error('Unexpected scroll after first unverifiable detail');},
 },now,controls);
 await executeTagRun(env.db,run.id,{read,call});
 const item=getTagRun(env.db,run.id).items[0];
 expect(item).toMatchObject({status:'noted',scope:'recent',activity:'unknown',noteCount:0,versionId:null,error:null});
 expect(item.coverage).toContain('2');
 expect(visited).toEqual([profile,links[0]]);
 expect([item.coverage,item.error].join(' ')).not.toMatch(/https?:|xsec_token|private-test/);
 expect(call).not.toHaveBeenCalled();
});

it('resets the failed attempt’s counts before retry and never publishes raw provider errors or an unsuccessful tag version',async()=>{
 const c=person();await executeTagRun(env.db,make(c).id,{read:async()=>notes(),call:caller()});
 const prior=getTagHistory(env.db,c.id),run=make(c,'retry');
 const secret='https://private.invalid/?credential=private-detail';
 await executeTagRun(env.db,run.id,{read:async()=>notes(),call:async()=>{throw err.state(secret);}});
 const first=getTagRun(env.db,run.id).items[0];
 expect(first.noteCount).toBe(2);expect(first.error).toContain('逐篇分类');expect(first.error).not.toContain('private');
 for(const failure of [err.state(secret,{coverage:secret}),Object.assign(new Error(secret),{name:'TagBrowserError'})]){
  expect(retryTagRun(env.db,run.id,true).items[0]).toMatchObject({status:'queued',coverage:'',noteCount:0,error:null});
  const call=vi.fn(caller());
  await executeTagRun(env.db,run.id,{read:async()=>{throw failure;},call});
  const failed=getTagRun(env.db,run.id).items[0];
  expect(failed).toMatchObject({status:'error',noteCount:0,coverage:''});
  expect(failed.error).not.toMatch(/private|credential|https?:/);
  expect(call).not.toHaveBeenCalled();expect(getTagHistory(env.db,c.id)).toEqual(prior);
 }
});

it('shows previously verified reads when a later page requires login, without analyzing the partial batch',async()=>{
 const c=person(),run=sampleRun(c,'partial-sample'),profile=c.accounts[0].profileUrl!,call=vi.fn(caller());
 const home:VisibleXhsPage={url:profile,blocked:null,note:null,noteLinks:['/explore/n1','/explore/n2']};
 const read=(url:string,start:string,end:string,controls:TagReadControls)=>collectVisibleRecentNotes(url,start,end,{
  async visit(href){
   if(href===profile)return home;
   if(href.endsWith('n2'))return {...home,url:href,blocked:'login'};
   return {url:href,blocked:null,noteLinks:[],note:{title:'示例',text:'实际核实了一篇近期正文。',dateText:'2026-10-10',authorUrl:profile,mediaType:'text_image'}};
  },async scroll(){return home;},
 },now,{...controls,beforeDetail:async()=>undefined});
 await executeTagRun(env.db,run.id,{read,call});
 const item=getTagRun(env.db,run.id).items[0];
 expect(item).toMatchObject({status:'error',noteCount:1,versionId:null,tags:[]});
 expect(item.error).toContain('登录');
 expect(item.coverage).toMatch(/1 篇有可核实/);
 expect(call).not.toHaveBeenCalled();expect(getTagHistory(env.db,c.id)).toEqual([]);
 expect(retryTagRun(env.db,run.id,true).items[0]).toMatchObject({noteCount:0,coverage:'',error:null});
});

it('refuses retry in an archived project and stops before external classification if the creator is archived during a read',async()=>{
 const c=person(),p=createProject(env.db,{name:'合成打标项目'});
 addToProject(env.db,{projectId:p.id,creatorIds:[c.id]});
 const run=createTagRun(env.db,{projectId:p.id,accountIds:[c.accounts[0].id],consent:true,idempotencyKey:'project-tag'},now);
 cancelTagRun(env.db,run.id);
 env.db.prepare("UPDATE projects SET status='archived' WHERE id=?").run(p.id);
 expect(()=>retryTagRun(env.db,run.id,true)).toThrow(/项目.*归档/);
 expect(getTagRun(env.db,run.id).status).toBe('cancelled');
 env.db.prepare('UPDATE projects SET status=? WHERE id=?').run(p.status,p.id);
 retryTagRun(env.db,run.id,true);
 const call=vi.fn(caller());await executeTagRun(env.db,run.id,{call,read:async()=>{
  env.db.prepare('UPDATE creators SET archived=1 WHERE id=?').run(c.id);return notes();
 }});
 expect(getTagRun(env.db,run.id).items[0].error).toMatch(/达人已归档/);
 expect(call).not.toHaveBeenCalled();expect(getTagHistory(env.db,c.id)).toEqual([]);
 expect(()=>retryTagRun(env.db,run.id,true)).toThrow(/达人已归档/);
});

function sampleRun(c:ReturnType<typeof person>,key:string){
 return createTagRun(env.db,{accountIds:[c.accounts[0].id],consent:true,sampleConsent:true,idempotencyKey:key},now);
}
// Supply rendered synthetic cards, with an immediate per-detail gate for tests unrelated to pacing.
function readDates(dates:string[],visibleListingDates=false,visited?:string[],texts?:string[]){
 return (profile:string,start:string,end:string,controls:TagReadControls)=> {
  const links=dates.map((_,i)=>profile+'/note'+i+'?xsec_token=local-only');
  const home:VisibleXhsPage={url:profile,blocked:null,note:null,noteLinks:links,
   postedFeed:{newest:visibleListingDates,end:visibleListingDates,cards:links.map((url,i)=>({url,pinned:false,dateText:visibleListingDates?dates[i]:''}))}};
  return collectVisibleRecentNotes(profile,start,end,{
   async visit(url){
    visited?.push(url);
    if(url===profile)return home;
    const i=links.indexOf(url);
    return {url,blocked:null,noteLinks:[],note:{title:'样本'+i,text:texts?.[i]??'今天跑步之后分享我的运动训练记录'+i,dateText:dates[i],authorUrl:profile,mediaType:'text_image'}};
   },async scroll(){return home;},
  },now,{...controls,beforeDetail:async()=>undefined});
 };
}

it('accepts the single-detail diagnostic only for one recent-only account and preserves that limit on retry',()=>{
 const a=person(),b=secondPerson(),input={accountIds:[a.accounts[0].id],consent:true,detailLimit:1 as const,idempotencyKey:'diagnostic'};
 for(const invalid of [{sampleConsent:true},{detailLimit:2 as never},{accountIds:[...input.accountIds,b.accounts[0].id]}]){
  expect(()=>createTagRun(env.db,{...input,...invalid},now)).toThrow(/单篇/);
 }
 expect(env.db.prepare('SELECT count(*) FROM tagging_runs').pluck().get()).toBe(0);
 const run=createTagRun(env.db,input,now);expect(run.detailLimit).toBe(1);
 cancelTagRun(env.db,run.id);expect(()=>retryTagRun(env.db,run.id,true,true)).toThrow(/单篇/);
 expect(retryTagRun(env.db,run.id,true)).toMatchObject({detailLimit:1,sampleConsent:false});
});

it.each([
 {date:'2026-09-30',activity:'unknown',status:'noted',calls:0},
 {date:'',activity:'unknown',status:'noted',calls:0},
 {date:'2026-10-01',activity:'recent',status:'ready',calls:2},
])('records only trusted single-detail progress and never sends a date outside the window ($date)',async({date,activity,status,calls})=>{
 const c=person(),profile=c.accounts[0].profileUrl!,visited:string[]=[],call=vi.fn(caller());
 const run=createTagRun(env.db,{accountIds:[c.accounts[0].id],consent:true,detailLimit:1,idempotencyKey:'diagnostic'},now);
 const {items:[item]}=await executeTagRun(env.db,run.id,{read:readDates([date,'2026-10-15'],false,visited),call});
 expect(visited).toEqual([profile,profile+'/note0?xsec_token=local-only']);
 expect(item).toMatchObject({activity,status,attemptedCount:1,noteCount:calls?1:0});
 expect(item.checkedPublishedAt).toBe(date||undefined);expect(call).toHaveBeenCalledTimes(calls);
 expect(getTagHistory(env.db,c.id)).toHaveLength(calls?1:0);
 expect(JSON.stringify(call.mock.calls)).not.toMatch(/2026-09-30|local-only|运动训练记录1/);
});

it('locally checks undated cards in order, stops at the first older ordinary note and classifies only earlier verified window notes',async()=>{
 const c=person(),run=make(c),visited:string[]=[],call=vi.fn(caller()),profile=c.accounts[0].profileUrl!;
 const completed=await executeTagRun(env.db,run.id,{read:readDates([run.windowEnd,run.windowStart,'2026-09-30','2026-10-18'],false,visited),call});
 expect(visited).toEqual([profile,...[0,1,2].map(i=>profile+'/note'+i+'?xsec_token=local-only')]);
 const payloads=call.mock.calls.map(([,input])=>input);
 expect(payloads.map(p=>p.phase)).toEqual(['note','note','summary']);
 expect(payloads.slice(0,2).map(p=>[p.note.id,p.note.publishedAt,p.scope])).toEqual([['note0',run.windowEnd,'recent'],['note1',run.windowStart,'recent']]);
 expect(JSON.stringify(payloads)).not.toMatch(/运动训练记录[23]|local-only|2026-09-30/);
 expect(completed.items[0]).toMatchObject({status:'ready',activity:'recent',scope:'recent',noteCount:2});
 expect(getTagHistory(env.db,c.id)[0].notes.map(n=>n.id)).toEqual(['note0','note1']);
});

it('stops after three matching sample classifications, reuses each validated result and preserves unknown publication dates',async()=>{
 const c=person(),run=sampleRun(c,'sample-three'),call=vi.fn(caller());
 await executeTagRun(env.db,run.id,{read:readDates(['','2026-08-01','2026-08-02','2026-08-03','2026-08-04']),call});
 const item=getTagRun(env.db,run.id).items[0];
 expect(item).toMatchObject({status:'ready',scope:'sample',activity:'unknown',noteCount:3});
 expect(item.checkedAt).toBeTruthy();
 const version=getTagHistory(env.db,c.id)[0];
 expect(version).toMatchObject({scope:'sample',activity:'unknown',tags:['跑步'],taxonomyVersion:PGY_DICTIONARY_VERSION});
 expect(version.notes.map(n=>n.publishedAt)).toEqual(['','2026-08-01','2026-08-02']);
 expect(version.notes.every(n=>n.url.includes('xsec_token'))).toBe(true);
 expect(call.mock.calls.map(([,input])=>[input.phase,input.scope])).toEqual([['note','sample'],['note','sample'],['note','sample'],['summary','sample']]);
 expect(JSON.stringify(call.mock.calls)).not.toContain('local-only');
});
it('rejects a canonical sample summary label supported by only one verified note',async()=>{
 const c=person(),run=sampleRun(c,'sample-singleton');
 const call=vi.fn(async(instruction:string,input:any)=>{
  expect(instruction).toContain(PGY_TAG_PROMPT);
  if(input.phase==='note')return {tags:input.note.id==='note0'?['跑步','游泳']:['跑步'],reason:'训练记录',quoteId:1};
  expect(input.candidateTags).toEqual(['跑步']);return {tags:['游泳'],reason:'出现一次'};
 });
 const {items:[item]}=await executeTagRun(env.db,run.id,{read:readDates(Array(4).fill('2026-08-01'),false,undefined,['今天先跑步，再去泳池游泳。']),call});
 expect(item).toMatchObject({status:'error',scope:'sample',noteCount:3,versionId:null});expect(item.error).toContain('缺少逐篇依据');
 expect(getTagHistory(env.db,c.id)).toEqual([]);
});

it('ends homepage sampling at three if a model citation fails, without opening extra notes or retrying the model',async()=>{
 const c=person(),run=sampleRun(c,'bad-sample-reference'),visits:string[]=[];
 const call=vi.fn(async(_system:string,input:any)=>({tags:['跑步'],quoteId:input.note.id==='note1'?23:1,reason:'运动记录'}));
 const {items:[item]}=await executeTagRun(env.db,run.id,{read:readDates(Array(5).fill('2026-08-01'),false,visits),call});
 expect(item).toMatchObject({status:'noted',analyzedCount:3,noteCount:3});
 expect(item.coverage).toContain('样本不足 3 篇');
 expect(call).toHaveBeenCalledTimes(3);
 expect(visits.length).toBe(4);
 expect(getTagHistory(env.db,c.id)).toHaveLength(0);
});

it('reads up to five for mixed samples and keeps old labels when no topic recurs',async()=>{
 const c=person();await executeTagRun(env.db,make(c).id,{read:async()=>notes(),call:caller()});
 const prior=getTagHistory(env.db,c.id),run=sampleRun(c,'five');
 const themes=['跑步','游泳','职场干货','美食教程','探店'];
 const call=vi.fn(async(_s:string,input:any)=>({tags:[themes[Number(input.note.id.slice(4))]],reason:'合成主题',quoteId:1}));
 await executeTagRun(env.db,run.id,{read:readDates(Array(7).fill('2026-08-01'),false,undefined,themes.map(topic=>'这篇分享的实际内容是'+topic+'，并且逐步讲解。')),call});
 expect(getTagRun(env.db,run.id).items[0]).toMatchObject({status:'noted',scope:'sample',activity:'sample_no_recent',noteCount:5,versionId:null});
 expect(call.mock.calls.map(([,input])=>input.note.id)).toEqual(['note0','note1','note2','note3','note4']);
 expect(getTagHistory(env.db,c.id)).toEqual(prior);
});

it('notes confirmed inactivity and insufficient samples without a model call or tag version',async()=>{
 const c=person();await executeTagRun(env.db,make(c).id,{read:async()=>notes(),call:caller()});
 const prior=getTagHistory(env.db,c.id),call=vi.fn(caller());
 const a=sampleRun(c,'checked');
 await executeTagRun(env.db,a.id,{call,read:readDates(['2026-09-01'],true)});
 expect(getTagRun(env.db,a.id).items[0]).toMatchObject({scope:'recent',activity:'no_recent',status:'noted',noteCount:0,checkedAt:expect.any(String),versionId:null});
 expect(()=>retryTagRun(env.db,a.id,true,true)).toThrow(/没有可重试/);
 const b=sampleRun(c,'insufficient');await executeTagRun(env.db,b.id,{call,read:readDates(['2026-10-10',''])});
 expect(getTagRun(env.db,b.id).items[0]).toMatchObject({scope:'sample',activity:'recent',status:'noted',noteCount:2,versionId:null});
 expect(call).not.toHaveBeenCalled();expect(getTagHistory(env.db,c.id)).toEqual(prior);
});

it('stops at a verified recent publication without a usable body, records activity, and never classifies it',async()=>{
 const creator=person(),run=make(creator),call=vi.fn(caller()),visited:string[]=[];
 const completed=await executeTagRun(env.db,run.id,{call,read:(profile,start,end,controls)=>{
  const url=profile+'/recent',dateText='2026-10-29',links=[url,profile+'/another'];
  const home:VisibleXhsPage={url:profile,blocked:null,note:null,noteLinks:links,postedFeed:{newest:true,end:true,cards:links.map(link=>({url:link,pinned:false,dateText}))}};
  return collectVisibleRecentNotes(profile,start,end,{
   async visit(target){visited.push(target);return target===profile?home:{url:target,blocked:null,noteLinks:[],note:{title:'样本',text:target===url?'':'不应继续读取的下一篇正文。',authorUrl:profile,dateText,mediaType:'text_image'}};},
   async scroll(){return home;},
  },now,{...controls,beforeDetail:async()=>undefined});
 }});
 expect(completed.items[0]).toMatchObject({activity:'recent',status:'noted',noteCount:0,versionId:null});
 expect(tagResultState(env.db)).toMatchObject({revision:1,active:false});
 expect(visited).toEqual([creator.accounts[0].profileUrl,creator.accounts[0].profileUrl+'/recent']);
 expect(completed.items[0].coverage).toContain('正文不足');
 expect(call).not.toHaveBeenCalled();
 expect(getTagHistory(env.db,creator.id)).toEqual([]);
});

it('rejects forged activity and mismatched owner provenance even when a provider requests sample classification',async()=>{
 const c=person(),call=vi.fn(caller()),run=sampleRun(c,'wrong-source');
 const readOther=readDates(['','','','']);
 await executeTagRun(env.db,run.id,{call,read:(_profile,start,end,controls)=>readOther('https://www.xiaohongshu.com/user/profile/other',start,end,controls)});
 expect(getTagRun(env.db,run.id).items[0]).toMatchObject({status:'error',versionId:null});
 const retry=retryTagRun(env.db,run.id,true,true);
 await executeTagRun(env.db,retry.id,{call,read:async()=>({scope:'recent',activity:'no_recent',notes:[],complete:true,coverage:'伪造覆盖'})});
 const item=getTagRun(env.db,retry.id).items[0];
 expect(item.status).toBe('error');expect(item.activity).not.toBe('no_recent');expect(item.coverage).not.toContain('伪造');
 expect(call).not.toHaveBeenCalled();expect(getTagHistory(env.db,c.id)).toEqual([]);
});

it('snapshots settings and consent on creation and retry, refuses stale confirmations, and aborts a pending manual gate',async()=>{
 const c=person(),manual=saveTagReadSettings(env.db,{mode:'manual',intervalSeconds:9});
 const input={accountIds:[c.accounts[0].id],consent:true,sampleConsent:true,idempotencyKey:'paced'};
 expect(()=>createTagRun(env.db,{...input,readSettings:{mode:'interval',intervalSeconds:3}},now)).toThrow(/更改/);
 const run=createTagRun(env.db,{...input,readSettings:manual},now);
 const interval=saveTagReadSettings(env.db,{mode:'interval',intervalSeconds:5});
 const call=vi.fn(caller());let opened=0;
 const work=executeTagRun(env.db,run.id,{call,read:async(_profile,_start,_end,controls)=>{
  for(let i=0;i<3;i++){await controls.beforeDetail();opened++;}
  return notes();
 }});
 await vi.waitFor(()=>expect(getNextTagNote(run.id)).toBeDefined());expect(opened).toBe(1);
 const first=getNextTagNote(run.id)!;
 allowNextTagNote(run.id,first.requestId);
 await vi.waitFor(()=>expect(opened).toBe(2));
 cancelTagRun(env.db,run.id);await work;
 expect(getNextTagNote(run.id)).toBeUndefined();expect(opened).toBe(2);
 expect(getTagRun(env.db,run.id)).toMatchObject({status:'cancelled',readSettings:manual,sampleConsent:true});
 expect(()=>retryTagRun(env.db,run.id,true,true,manual)).toThrow(/更改/);
 expect(retryTagRun(env.db,run.id,true,false,interval)).toMatchObject({readSettings:interval,sampleConsent:false});
 const visited:string[]=[];
 await executeTagRun(env.db,run.id,{call,read:readDates(['2026-08-01','','2026-07-01','2026-06-01'],false,visited)});
 expect(visited).toEqual([c.accounts[0].profileUrl,c.accounts[0].profileUrl+'/note0?xsec_token=local-only']);
 expect(getTagRun(env.db,run.id).items[0]).toMatchObject({status:'noted',scope:'recent',activity:'unknown',versionId:null});
 expect(call).not.toHaveBeenCalled();expect(getTagHistory(env.db,c.id)).toEqual([]);
});

it('stops the whole batch on a trusted platform gate and preserves earlier finished items on retry',async()=>{
 const people=['p1','p2','p3'].map(id=>createCreator(env.db,{displayName:id,accounts:[{platform:'xiaohongshu',nickname:id,platformUserId:id,profileUrl:'https://www.xiaohongshu.com/user/profile/'+id}]}));
 const run=createTagRun(env.db,{accountIds:people.map(p=>p.accounts[0].id),consent:true,sampleConsent:true,idempotencyKey:'multi'},now);
 const reads:string[]=[],call=vi.fn(caller());
 await executeTagRun(env.db,run.id,{call,read:async(url,start,end,controls)=>{
  reads.push(url);
  if(reads.length===1)return readDates(['2026-08-01'],true)(url,start,end,controls);
  const blocked:VisibleXhsPage={url,blocked:'rate_limit',noteLinks:[],note:null};
  return collectVisibleRecentNotes(url,start,end,{async visit(){return blocked;},async scroll(){throw Error('no scroll');}},now,controls);
 }});
 const stopped=getTagRun(env.db,run.id);
 expect(stopped.status).toBe('interrupted');expect(stopped.items.map(i=>i.status)).toEqual(['noted','error','cancelled']);
 expect(reads).toHaveLength(2);expect(call).not.toHaveBeenCalled();
 expect(retryTagRun(env.db,run.id,true,true).items[0]).toEqual(stopped.items[0]);
 expect(getTagRun(env.db,run.id).items.map(i=>i.status)).toEqual(['noted','queued','queued']);
});

it('ignores a late sample classification after cancellation, including when a new retry already obtained consent',async()=>{
 const c=person(),run=sampleRun(c,'late-sample');
 let complete!:(value:Record<string,unknown>)=>void;
 const pending=vi.fn(()=>new Promise<Record<string,unknown>>(resolve=>{complete=resolve;}));
 const work=executeTagRun(env.db,run.id,{read:readDates(Array(5).fill('2026-08-01')),call:pending});
 await vi.waitFor(()=>expect(pending).toHaveBeenCalledTimes(1));
 cancelTagRun(env.db,run.id);await work;
 expect(getTagHistory(env.db,c.id)).toEqual([]);
 retryTagRun(env.db,run.id,true,true);
 await executeTagRun(env.db,run.id,{read:async()=>notes('游泳'),call:caller('游泳')});
 const version=getTagHistory(env.db,c.id)[0];
 complete({tags:['过期结果'],reason:'不再采用',quote:'不存在'});
 await Promise.resolve();
 expect(getTagHistory(env.db,c.id)).toEqual([version]);
 expect(version.tags).toEqual(['游泳']);expect(pending).toHaveBeenCalledTimes(1);
});

it('runs historical queued jobs without newer settings fields under the original recent-only consent',async()=>{
 const c=person(),run=make(c,'legacy'),legacy={...run};
 delete legacy.sampleConsent;delete legacy.readSettings;
 env.db.prepare('UPDATE tagging_runs SET run_json=? WHERE id=?').run(JSON.stringify(legacy),run.id);
 const visited:string[]=[],call=vi.fn(caller());
 await executeTagRun(env.db,run.id,{read:readDates(['2026-10-03','2026-08-01','2026-07-01'],true,visited),call});
 const item=getTagRun(env.db,run.id).items[0];
 expect(item).toMatchObject({status:'ready',scope:'recent',activity:'recent',noteCount:1});
 expect(call.mock.calls.filter(([,input])=>input.phase==='note').map(([,input])=>input.note.publishedAt)).toEqual(['2026-10-03']);
 expect(visited).toEqual([c.accounts[0].profileUrl,c.accounts[0].profileUrl+'/note0?xsec_token=local-only']);
 expect(getTagHistory(env.db,c.id)[0].notes).toHaveLength(1);
});
