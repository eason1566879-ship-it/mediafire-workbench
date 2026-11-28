import {afterEach,describe,expect,it} from 'vitest';
import {openDatabase,runMigrations,type Db} from '../src/db/connection.js';
import type {LibraryQuery} from '../src/domain/library-contracts.js';
import {createConversation,sendLibraryMessage} from '../src/services/ai-library-chat.js';
import {saveResource} from '../src/services/rd1-identity.js';

const open:Db[]=[];
afterEach(()=>open.splice(0).forEach(db=>db.close()));
type Step=(input:any)=>Record<string,unknown>;
function setup(){
 const db=openDatabase(':memory:');open.push(db);runMigrations(db);
 const person=saveResource(db,{displayName:'是测试甲',idempotencyKey:'p'});
 const other=saveResource(db,{displayName:'样本乙',idempotencyKey:'o'});
 const add=db.prepare("INSERT INTO resource_facts(id,kind,creator_id,project_name,price_cents,payload,title,created_at,updated_at) VALUES(?,'cooperation',?,?,?,?,'核证记录','2026','2026')");
 add.run('f1',person.id,'红色样本',12000,JSON.stringify({contactName:'合成对接员一'}));
 add.run('f2',person.id,'黄色样本',23000,JSON.stringify({contactName:'合成对接员二'}));
 add.run('f3',other.id,'蓝色样本',50000,'{}');
 const thread=createConversation(db,{idempotencyKey:'chat'});let i=0;
 const send=async(text:string,steps:Step[],queryContext:LibraryQuery={dataset:'creators'},selectedCreatorIds?:string[])=>{
  let call=0;
  const answer=(await sendLibraryMessage(db,thread.id,{text,queryContext,selectedCreatorIds,lockDataset:true,consent:true,idempotencyKey:'m'+(++i)},
   {callJson:async(_s,input)=>{if(!steps[call])throw new Error('unexpected model call');return steps[call++](input);}})).messages!.at(-1)!;
  expect(call).toBe(steps.length);return answer;
 };
 return {send,person,other,db,thread};
}
const detail=(fields:string[],targetName?:string)=>({intent:'read_records',dataset:'cooperation',fields,...(targetName?{targetName}:{subject:'previous'})});
describe('read-only tools in the workspace conversation',()=>{
 it('carries one verified person from cooperation through current tags into the real tagging preparation plan',async()=>{
  const {send,person,db,other}=setup();
  await send('是测试甲合作过哪个项目',[()=>detail(['projectName'],'是测试甲')]);
  const tags=await send('他现在的打标是什么',[()=>({intent:'read_records',subject:'previous',dataset:'creators',fields:['aiCurrentTags','aiTagState','aiTaggedAt','aiTags','latestAnalysisTags']})]);
  expect(tags.text).toBe('「是测试甲」目前还没有 AI 标签。');
  const prepared=await send('给他打标吧',[],undefined,[other.id]);
  expect(prepared.plan).toMatchObject({action:'prepare_tagging',taggingCreatorIds:[person.id]});
  expect(prepared.text).toContain('是测试甲');
  const outside=await send('给这位达人打标',[],{dataset:'creators',creatorIds:[other.id]});
  expect(outside.replyKind).toBe('clarification');expect(outside.result).toBeUndefined();
  expect(db.prepare('SELECT count(*) FROM tagging_runs').pluck().get()).toBe(0);
 });
 it('recovers an existing conversation immediately after the legacy missing-name response',async()=>{
  const {send,db,thread,person}=setup();
  await send('是测试甲合作过什么',[()=>detail(['projectName'],'是测试甲')]);
  const add=db.prepare('INSERT INTO ai_chat_messages(id,conversation_id,role,text,payload_json,created_at) VALUES(?,?,?,?,?,?)');
  add.run('old',thread.id,'user','给他打标吧','{}','2026');
  add.run('reply_old',thread.id,'assistant','请告诉我达人姓名，或先勾选达人，再说“给选中的人打标”。','{"result":{"items":[],"total":0}}','2026');
  const prepared=await send('给他打标吧',[]);
  expect(prepared.plan?.taggingCreatorIds).toEqual([person.id]);
 });
 it('compares the full set of past prices with an explicitly stated budget and rejects invented thresholds',async()=>{
  const {send}=setup();
  const proposal={...detail(['projectName','price'],'是测试甲'),budgetQuote:'预算200元'};
  const verdict=await send('是测试甲之前接的项目，我预算200元够吗？',[()=>proposal]);
  expect(verdict.text).toContain('1 笔在预算内，1 笔超出预算');expect(verdict.text).toContain('黄色样本');
  const plain=await send('是测试甲之前的价格是多少？',[()=>proposal]);
  expect(plain.text).not.toContain('在预算内');
 });
 it('asks for a missing person naturally and uses a supplied project clue on the following turn',async()=>{
  const {send}=setup();
  const first=await send('他合作的哪个项目',[()=>({intent:'clarify',question:'还无法确定“他”是谁。可以告诉我达人昵称吗？'})]);
  expect(first.text).toBe('可以告诉我达人昵称吗？');
  const next=await send('合作的项目名字是红色样本',[]);
  expect(next.text).toContain('是测试甲');expect(next.text).not.toContain('样本乙');
  const follow=await send('他还有什么项目',[input=>{
   expect(input.previousSubjectAvailable).toBe(true);return detail(['projectName']);
  }]);
  expect(follow.text).toContain('黄色样本');
 });
 it('replans a technical question and executes the corrected proposal',async()=>{
  const {send}=setup();
  const answer=await send('是测试甲做过哪些案子',[()=>({intent:'clarify',question:'按哪个字段查？'}),input=>{
   expect(input.toolFeedback.status).toBe('clarification_needs_review');
   return detail(['projectName'],'是测试甲');
  }]);
  expect(answer.text).toContain('黄色样本');
 });
 it('reads the selected person locally even when the preceding answer referred to someone else',async()=>{
  const {send,person}=setup();
  await send('样本乙参加了哪些项目',[()=>detail(['projectName'],'样本乙')]);
  const answer=await send('勾选的这位合作过什么项目',[input=>{
   expect(input.selectedCount).toBe(1);expect(JSON.stringify(input)).not.toContain(person.id);
   return {...detail(['projectName']),subject:'selected'};
  }],{dataset:'creators'},[person.id]);
  expect(answer.text).toContain('红色样本');expect(answer.text).not.toContain('蓝色样本');
 });
 it('follows the identity into related records and carries the local subject without sending observed cells back',async()=>{
  const {send,person,other}=setup();
  const first=await send('是测试甲接过哪些案子、各找谁？',[input=>{
   expect(input.schema.map((t:any)=>t.dataset)).toEqual(['creators']);expect(input.relatedRecordSchemas.supplierFields.length).toBeGreaterThan(0);
   return detail(['projectName','contactName'],'是测试甲');
  }]);
  expect(first).toMatchObject({replyKind:'answer',localFacts:{creatorId:person.id,dataset:'cooperation'}});
  expect(first.text).toContain('红色样本');expect(first.text).toContain('黄色样本');expect(first.text).toContain('合成对接员一');
  expect(first.text).not.toContain('蓝色样本');expect(first.plan).toBeUndefined();
  const follow=await send('她之前每次多少钱？',[input=>{
   const sent=JSON.stringify(input);for(const secret of ['红色样本','合成对接员',person.id])expect(sent).not.toContain(secret);
   expect(input.previousSubjectAvailable).toBe(true);return detail(['price'],'是测试甲');
  }]);
  expect(follow.text).toContain('120');expect(follow.text).toContain('230');
  const restricted=await send('还是刚才的人呢？',[()=>detail(['projectName'])],{dataset:'creators',creatorIds:[other.id]});
  expect(restricted.text).not.toContain('红色样本');expect(restricted.text).not.toContain('蓝色样本');
 });
 it('repairs an unknown field once with column metadata and does not invent a subject',async()=>{
  const {send}=setup();
  const first=await send('是测试甲之前接过啥项目？',[()=>detail(['nonexistent'],'是测试甲'),input=>{
   expect(input.toolFeedback.status).toBe('invalid_arguments');
   expect(input.toolFeedback.directory.columns.map((c:any)=>c.key)).toContain('projectName');
   expect(JSON.stringify(input)).not.toContain('红色样本');return detail(['projectName'],'是测试甲');
  }]);expect(first.text).toContain('红色样本');expect(first.modelCalls).toBe(2);
  const invalid=await send('另外看看那个人的资料',[()=>detail(['contactName'],'样本乙')]);
  expect(invalid.replyKind).toBe('clarification');expect(invalid.text).not.toContain('蓝色样本');
 });
 it('uses a verified name match to recover from a provider that stops after locating a person',async()=>{
  const {send}=setup();
  const first=await send('是测试甲做过什么项目？',[()=>({dataset:'creators',filters:[{field:'displayName',op:'eq',value:'是测试甲'}],unresolved:['合作项目需要另查'],explanation:'定位身份'}),input=>{
   expect(input.toolFeedback.status).toBe('person_found');return detail(['projectName']);
  }]);expect(first.text).toContain('黄色样本');expect(first.modelCalls).toBe(2);
 });
 it('computes open-ended group projections locally and reuses only requested constraints on follow-up',async()=>{
  const {send}=setup();
  const first=await send('比一下各项目当时的均价',[()=>({intent:'analyze_library',dataset:'cooperation',metrics:[{op:'avg',field:'price'}],groupBy:['projectName'],filters:[{field:'projectName',op:'eq',value:'红色样本'}]})]);
  expect(first.text).toContain('红色样本');expect(first.text).not.toContain('蓝色样本');
  const follow=await send('同一条件下一共几笔？',[input=>{
   expect(JSON.stringify(input)).not.toContain('红色样本');expect(input.previous.at(-1).analysis.groupBy).toEqual(['projectName']);
   return {intent:'analyze_library',dataset:'cooperation',metrics:[{op:'count'}],groupBy:[],inheritFilters:true};
  }]);expect(follow.text).toContain('1 条记录');
 });
 it('combines independent tools, preserves supported answers, and tracks the subject only when every read agrees',async()=>{
  const {send,person}=setup();
  const first=await send('是测试甲先前做过什么项目？又上报过哪些？',[input=>{
   expect(input.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
   return {intent:'research_library',targetName:'是测试甲',steps:[{intent:'read_records',dataset:'cooperation',fields:['projectName']},{intent:'read_records',dataset:'submission',fields:['projectName']}]};
  }]);
  expect(first.localFacts?.creatorId).toBe(person.id);expect(first.localFacts?.sources?.map(s=>s.dataset)).toEqual(['cooperation','submission']);
  expect(first.text).toContain('红色样本');expect(first.text).toContain('提报记录');
  const mixed=await send('这位的项目和样本乙的项目分别看看',[input=>{
   expect(JSON.stringify(input)).not.toContain('黄色样本');
   return {intent:'research_library',steps:[{...detail(['projectName'])},detail(['projectName'],'样本乙'),{intent:'analyze_library',dataset:'cooperation',metrics:[{op:'inexistent'}]}]};
  }]);
  expect(mixed.text).toContain('蓝色样本');expect(mixed.text).toContain('黄色样本');expect(mixed.text).toContain('暂时无法确认');
  expect(mixed.localFacts?.creatorId).toBeUndefined();
 });
 it('answers working-method questions without returning unverified database claims as advice',async()=>{
  const {send}=setup();
  const a=await send('第一次找人，怎么比较合适的候选？',[()=>({intent:'guide',advice:'先确认受众和预算，再看候选近期的内容是否适合。你这次更看重哪一点？'})]);
  expect(a.replyKind).toBe('answer');expect(a.text).toContain('预算');expect(a.result).toBeUndefined();
  const b=await send('找人的方法再讲讲',[()=>({intent:'guide',advice:'我已经查到合作项目，共 20 个。'})]);
  expect(b.replyKind).toBe('clarification');expect(b.text).not.toContain('20');
 });
});
