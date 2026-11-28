import {afterEach,describe,expect,it} from 'vitest';
import {openDatabase,runMigrations,type Db} from '../src/db/connection.js';
import {createConversation,sendLibraryMessage} from '../src/services/ai-library-chat.js';
import {saveResource} from '../src/services/rd1-identity.js';
import type {LibraryFilter,LibraryQuery} from '../src/domain/library-contracts.js';

const open:Db[]=[];
afterEach(()=>{open.splice(0).forEach(db=>db.close());});
const word='居家科技';
const eq=(field:string,value:string):LibraryFilter=>({field,op:'eq',value});
const base=():LibraryQuery=>({dataset:'cooperation',filters:[eq('projectName','甲项目')]});
const proposal=(field='aiCurrentTags')=>({dataset:'cooperation',filters:[eq(field,word)],explanation:'数据有 9999 人',unresolved:[]});
function fixture(withProfile=false){
 const db=openDatabase(':memory:');open.push(db);runMigrations(db);
 const a=saveResource(db,{displayName:'假名A',idempotencyKey:'a'});
 const b=saveResource(db,{displayName:'假名B',tags:withProfile?[word]:[],idempotencyKey:'b'});
 const row=db.prepare("INSERT INTO resource_facts(id,kind,creator_id,project_name,title,payload,created_at,updated_at) VALUES(?,'cooperation',?,?,?,?,'2026','2026')");
 const add=(id:string,who:string|null,project:string,type:string)=>row.run(id,who,project,'从未给模型的私有资料',JSON.stringify({unknownColumns:{达人类型:type}}));
 add('a1',a.id,'甲项目',word);add('a2',a.id,'甲项目',word);add('unknown',null,'甲项目',word);add('b1',b.id,'甲项目','其他');
 add('excluded',b.id,'乙项目',word);
 const thread=createConversation(db,{idempotencyKey:'thread'});
 let seq=0;
 const send=(text:string,raw:Record<string,unknown>,queryContext=base())=>sendLibraryMessage(db,thread.id,{
  text,queryContext,consent:true,lockDataset:true,idempotencyKey:'m'+ ++seq,
 },{callJson:async(_system,input)=>{expect(JSON.stringify(input)).not.toContain('从未给模型的私有资料');return raw;}});
 return {db,thread,a,b,send};
}
describe('grounded conversational library search',()=>{
 it('uses the only locally verified category, keeps manual conditions and counts identities rather than rows',async()=>{
  const {send}=fixture();
  const first=(await send('这个分类“'+word+'”下有多少达人？',proposal())).messages!.at(-1)!;
  expect(first).toMatchObject({replyKind:'answer',modelCalls:1,result:{total:3}});
  expect(first.text).toContain('合作记录');expect(first.text).toContain('达人类型');
  expect(first.text).toContain('3 条记录，已关联 1 位达人，另有 1 条');expect(first.text).not.toContain('9999');
  expect(first.plan?.query.filters).toEqual([eq('projectName','甲项目'),eq('original:达人类型',word)]);
 });
 it('checks the whole business term when a planner shortens a simple head-count request or asks without returning a term',async()=>{
  const {db,send}=fixture();
  db.prepare("UPDATE resource_facts SET payload=replace(payload,?,?)").run(word,'手作记录');
  const current={...base(),q:'甲项目'};
  const vague={...proposal(),q:'手作',filters:[],unresolved:['可能指项目或标签，口径不明确']};
  const question='看看有多少手作记录的达人';
  const first=(await send(question,vague,current)).messages!.at(-1)!;
  expect(first.plan?.query.q).toBe('甲项目');expect(first.plan?.query.filters).toContainEqual(eq('original:达人类型','手作记录'));
  expect(first.result?.total).toBe(3);
  const plain=(await send(question,vague)).messages!.at(-1)!;
  expect(plain.plan?.query.q).toBeUndefined();
  const asked=(await send(question,{intent:'clarify',question:'你问的是哪种分类？'})).messages!.at(-1)!;
  expect(asked.plan?.query.filters).toContainEqual(eq('original:达人类型','手作记录'));
  const price=(await send('看看有多少报价在五千元以内的达人',{intent:'clarify',question:'要查视频还是图文报价？'})).messages!.at(-1)!;
  expect(price.text).toBe('要查视频还是图文报价？');
 });
 it('retains multiple choices across an explanation and an out-of-range ordinal, and recalculates the chosen field',async()=>{
  const {send,db}=fixture(true);
  const first=(await send('这个分类“'+word+'”有多少达人？',proposal())).messages!.at(-1)!;
  expect(first.clarification!.defaultIndex).toBeUndefined();
  expect(first.clarification!.options.map(c=>c.label)).toEqual(['最新 AI 标签','原表·达人类型','达人档案分类']);
  const ambiguous=(await send('是',{})).messages!.at(-1)!;
  expect(ambiguous.replyKind).toBe('clarification');expect(ambiguous.clarification!.options).toHaveLength(3);
  const why=(await send('为什么这么算？',{intent:'explain'})).messages!.at(-1)!;
  expect(why.clarification!.options).toHaveLength(3);
  const invalid=(await send('第七个',{})).messages!.at(-1)!;expect(invalid.replyKind).toBe('clarification');
  db.prepare("UPDATE resource_facts SET retracted_at='2026' WHERE id='unknown'").run();
  const selected=(await send('对，看第二个',{})).messages!.at(-1)!;
  expect(selected.result?.total).toBe(2);expect(selected.text).toContain('1 位达人（2 条记录）');
 });
 it('replaces a prior applied category of the same term only when switching fields, and never drops a new manual constraint',async()=>{
  const {send,db,thread,a}=fixture();
  const old={...base(),filters:[eq('projectName','甲项目'),eq('aiCurrentTags',word)]};
  const plan={query:old,explanation:'上次查最新标签',unresolved:[]};
  db.prepare("INSERT INTO ai_chat_messages(id,conversation_id,role,text,payload_json,created_at) VALUES('legacy',?,'assistant','旧答案',?,'2026')").run(thread.id,JSON.stringify({plan,result:{total:0}}));
  const now=(await send('看下有多少达人类型是'+word+'的达人',{...proposal('original:达人类型'),unresolved:['无法在查询计划中去重；近期内容是否属实仍需核实']},old)).messages!.at(-1)!;
  expect(now.result?.total).toBe(3);
  expect(now.plan?.unresolved).toEqual(['近期内容是否属实仍需核实']);
  expect(now.plan?.query.filters).not.toContainEqual(eq('aiCurrentTags',word));
  const constrained={...base(),creatorIds:[a.id],filters:[...base().filters!,eq('aiCurrentTags','其他词')]};
  const empty=(await send('只看达人类型为“'+word+'”的达人',proposal('original:达人类型'),constrained)).messages!.at(-1)!;
  expect(empty.result?.total).toBe(0);
  expect(empty.plan?.query).toMatchObject({creatorIds:[a.id],filters:expect.arrayContaining([eq('aiCurrentTags','其他词'),eq('projectName','甲项目')])});
 });
 it('resolves the saved cooperation plan’s row-grain, deduplication and original-field notes but keeps open business questions',async()=>{
  const {send}=fixture();
  const unresolved=[
   '合作历史表每行是一条合作记录；按“达人类型”匹配得到的是记录候选，“达人数量”需系统按达人去重后统计，当前无法在查询计划中直接汇总',
   '“达人类型”采用飞书原表人工分类，而不是最新 AI 标签',
  ];
  const question='看下有多少达人类型是'+word+'的达人';
  const reply=(await send(question,{...proposal('original:达人类型'),unresolved})).messages!.at(-1)!;
  expect(reply.text).toContain('3 条记录，已关联 1 位达人，另有 1 条记录的达人身份待核实');
  expect(reply.text).not.toContain('仍需核实');expect(reply.plan?.unresolved).toEqual([]);
  const pending='合作是否已履约需查合同';
  const partial=(await send(question,{...proposal('original:达人类型'),unresolved:[...unresolved,pending]})).messages!.at(-1)!;
  expect(partial.plan?.unresolved).toEqual([pending]);expect(partial.text).toContain(pending);
 });
 it('will not reinterpret an explicit field or restore a previous scope after the selected people change',async()=>{
  const {send,a,b}=fixture(true);
  const onlyAi=(await send('最新 AI 标签是“'+word+'”的达人有多少？',proposal('original:达人类型'))).messages!.at(-1)!;
  expect(onlyAi.result?.total).toBe(0);expect(onlyAi.plan?.query.filters).toContainEqual(eq('aiCurrentTags',word));
  const wrongField=(await send('按最新 AI 标签“'+word+'”找人',proposal('displayName'))).messages!.at(-1)!;
  expect(wrongField.plan?.query.filters).toEqual([eq('projectName','甲项目'),eq('aiCurrentTags',word)]);
  await send('这个分类“'+word+'”有多少达人？',proposal(),{...base(),creatorIds:[a.id,b.id]});
  const changed=(await send('第二个',{}, {...base(),creatorIds:[b.id]})).messages!.at(-1)!;
  expect(changed.clarification?.scope.creatorIds).toEqual([b.id]);expect(changed.result).toBeUndefined();expect(changed.modelCalls).toBe(0);
 });
 it('keeps an OR query intact and asks instead of representing an unexpressible combination as AND',async()=>{
  const {send}=fixture(true);
  const orPlan={...proposal('original:达人类型'),filters:[eq('original:达人类型',word),eq('original:达人类型','其他')],match:'any'};
  const any=(await send('达人类型为“'+word+'”或其他',orPlan,{dataset:'cooperation'})).messages!.at(-1)!;
  expect(any.plan?.query.match).toBe('any');expect(any.result?.total).toBe(5);
  const manual={dataset:'cooperation' as const,filters:[eq('projectName','甲项目'),eq('projectName','乙项目')],match:'any' as const};
  const clarify=(await send('还要这个分类“'+word+'”',proposal(),manual)).messages!.at(-1)!;
  expect(clarify.replyKind).toBe('clarification');expect(clarify.clarification?.scope).toEqual(manual);
 });
 it('lets the model ask a real question and does not call an unfiltered candidate list matches',async()=>{
  const {send}=fixture();
  const literal=(await send(word+'这个分类有多少？',{intent:'clarify',question:'你指的是哪种分类？'})).messages!.at(-1)!;
  expect(literal.plan?.query.filters).toContainEqual(eq('original:达人类型',word));
  expect(literal.text).toContain('3 条记录，已关联 1 位达人');
  const clarify=(await send('我想找适合新品的达人',{intent:'clarify',question:'主要想看哪个平台的达人？'})).messages!.at(-1)!;
  expect(clarify).toMatchObject({text:'主要想看哪个平台的达人？',replyKind:'clarification'});expect(clarify.result).toBeUndefined();
  const unsupported=(await send('找实际住过加拿大的达人',{dataset:'cooperation',filters:[],unresolved:['居住经历需要公开内容证明'],explanation:'相关人员'}, {dataset:'cooperation'})).messages!.at(-1)!;
  expect(unsupported.replyKind).toBe('clarification');expect(unsupported.result).toBeUndefined();expect(unsupported.plan?.unresolved).toHaveLength(1);
 });
 it('reflects on an observed empty query with minimized evidence, the same profile, and summed provider usage',async()=>{
  const {db,thread}=fixture();let calls=0;
  const values:unknown[]=[];
  const result=await sendLibraryMessage(db,thread.id,{text:'有哪个达人叫合成未命中姓名？',consent:true,idempotencyKey:'reflect',profileId:'preferred',lockDataset:true,queryContext:base()},{callWithMetadata:async(_s,input,opts)=>{
   calls++;values.push(input);
   expect(opts?.profileId).toBe(calls===1?'preferred':'resolved');
   return {data:calls===1?{dataset:'cooperation',filters:[eq('displayName','合成未命中姓名')],explanation:'按达人名查',unresolved:[]}:{question:'想换一个昵称再次查找吗？'},
    model:'fixture',profileId:'resolved',contextWindow:4096,usage:{inputTokens:200,outputTokens:15}};
  }});
  expect(calls).toBe(2);expect(values[1]).toMatchObject({matchedRows:0,dataset:'cooperation'});expect(JSON.stringify(values[1])).not.toContain('假名');
  expect(result.messages!.at(-1)).toMatchObject({modelCalls:2,lastInputTokens:200,usage:{inputTokens:400,outputTokens:30},result:{total:0}});
  expect(result.messages!.at(-1)?.text).toContain('想换一个昵称');
 });
});
