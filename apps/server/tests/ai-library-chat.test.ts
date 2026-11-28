import {afterEach,describe,expect,it,vi} from 'vitest';
import {openDatabase,runMigrations,type Db} from '../src/db/connection.js';
import {createConversation,deleteConversation,sendLibraryMessage,getChatMessage,getConversation,interruptAiChats,listConversations} from '../src/services/ai-library-chat.js';
import {taggingRequest,targetedTaggingReply} from '../src/services/ai-chat-tagging.js';
import {createProject} from '../src/services/rd1-projects.js';
import {saveResource} from '../src/services/rd1-identity.js';
const opened:Db[]=[];function setup(){const db=openDatabase(':memory:');runMigrations(db);opened.push(db);return db;}afterEach(()=>{opened.splice(0).forEach(db=>db.close());});
describe('full-library AI query boundary',()=>{
 it('uses the current manual query as context and preserves explicit list scope through AI planning',async()=>{
  const db=setup(),a=saveResource(db,{displayName:'范围内',idempotencyKey:'a'} as any);saveResource(db,{displayName:'范围外',idempotencyKey:'b'} as any);
  const c=createConversation(db,{idempotencyKey:'c'});let sent:any;
  const input={text:'放宽粉丝条件',consent:true,idempotencyKey:'m',queryContext:{dataset:'creators' as const,creatorIds:[a.id],filters:[{field:'followers',op:'gte' as const,value:'1000'}]}};
  const result=await sendLibraryMessage(db,c.id,input,{callJson:async(_s,i)=>{sent=i;return {dataset:'creators',filters:[],explanation:'放宽条件',unresolved:[]};}});
  expect(sent.currentQuery.filters).toEqual(input.queryContext.filters);
  expect(sent.schema.map((table:{dataset:string})=>table.dataset)).toContain('feishu');
  expect(sent.schema.map((table:{dataset:string})=>table.dataset)).not.toContain('source');
  expect(JSON.stringify(sent)).not.toContain(a.id);
  expect(result.messages?.at(-1)?.plan?.query.creatorIds).toEqual([a.id]);
  expect(result.messages?.at(-1)?.result?.total).toBe(1);
  await expect(sendLibraryMessage(db,c.id,{...input,queryContext:{...input.queryContext,creatorIds:[]}},{callJson:async()=>({})})).rejects.toThrow();
 });
 it('rejects invalid manual context before model invocation and cannot widen an empty scope',async()=>{
  const db=setup(),c=createConversation(db,{idempotencyKey:'c'});let calls=0;
  const callJson=async()=>{calls++;return {dataset:'creators',filters:[],explanation:'候选',unresolved:[]};};
  await expect(sendLibraryMessage(db,c.id,{text:'查找',consent:true,idempotencyKey:'bad',queryContext:{dataset:'creators',filters:[{field:'invented',op:'eq',value:'x'}]}} as any,{callJson})).rejects.toThrow();
  await expect(sendLibraryMessage(db,c.id,{text:'查找',consent:true,idempotencyKey:'old',queryContext:{dataset:'source'}},{callJson})).rejects.toThrow(/来源已停用/);
  expect(calls).toBe(0);
  const r=await sendLibraryMessage(db,c.id,{text:'查找',consent:true,idempotencyKey:'good',queryContext:{dataset:'creators',creatorIds:[]}} as any,{callJson});
  expect(r.messages?.at(-1)?.plan?.query.creatorIds).toEqual([]);
 });
 it('persists interrupted replies once on workspace reopen and permits a fresh question',async()=>{
  const db=setup(),c=createConversation(db,{idempotencyKey:'c'});
  db.prepare('INSERT INTO ai_chat_messages(id,conversation_id,role,text,created_at) VALUES(?,?,?,?,?)').run('orphan',c.id,'user','全部达人',new Date().toISOString());
  interruptAiChats(db);interruptAiChats(db);expect(getConversation(db,c.id).messages).toHaveLength(2);expect(getConversation(db,c.id).messages?.at(-1)?.error).toContain('中断');
  const result=await sendLibraryMessage(db,c.id,{text:'全部达人',consent:true,idempotencyKey:'fresh'},{callJson:async()=>({dataset:'creators',filters:[],explanation:'全部',unresolved:[]})});expect(result.messages?.at(-1)?.result?.total).toBe(0);
 });
 it('queries locally before pagination, excludes row values from model input, and replays a message once',async()=>{
  const db=setup();for(let i=0;i<35;i++)saveResource(db,{displayName:'private-fixture-'+i,tags:['亲子'],idempotencyKey:'seed'+i} as any);
  const c=createConversation(db,{idempotencyKey:'conversation'});let calls=0;let sent='';
  const callJson=async(_s:string,input:unknown)=>{calls++;sent=JSON.stringify(input);return {dataset:'creators',filters:[{field:'tags',op:'contains',value:'亲子'}],match:'all',explanation:'查询已有亲子标签',unresolved:[]};};
  const result=await sendLibraryMessage(db,c.id,{text:'找亲子达人',consent:true,idempotencyKey:'message'},{callJson});
  expect(result.messages?.at(-1)?.result?.total).toBe(35);expect(result.messages?.at(-1)?.result?.items).toHaveLength(30);expect(sent).not.toContain('private-fixture');
  await sendLibraryMessage(db,c.id,{text:'找亲子达人',consent:true,idempotencyKey:'message'},{callJson});expect(calls).toBe(1);expect(getConversation(db,c.id).messages).toHaveLength(2);
 });
 it('keeps unsupported criteria visible and rejects invented fields or SQL',async()=>{
  const db=setup(),c=createConversation(db,{idempotencyKey:'c'});
  const result=await sendLibraryMessage(db,c.id,{text:'找去过加拿大的',consent:true,idempotencyKey:'m'},{callJson:async()=>({dataset:'creators',filters:[],explanation:'已有资料不足',unresolved:['是否去过加拿大，需内容分析']})});
  expect(result.messages?.at(-1)?.plan?.unresolved).toHaveLength(1);
  const bad=await sendLibraryMessage(db,c.id,{text:'预算',consent:true,idempotencyKey:'m2'},{callJson:async()=>({dataset:'creators',filters:[{field:'invented',op:'eq',value:'yes'}],explanation:'',unresolved:[]})});
  expect(bad.messages?.at(-1)?.error).toBeTruthy();expect(db.prepare('SELECT count(*) n FROM creators').get()).toBeTruthy();
 });
 it('repairs a planner table error and queries an independently selected raw sheet with its own headers',async()=>{
  const db=setup(),thread=createConversation(db,{idempotencyKey:'auto-chat'});
  const sheet=db.prepare('INSERT INTO feishu_sheets VALUES(?,?,0,0,?,?)');
  sheet.run('side','活动档案','other','["活动代号"]');
  db.prepare("INSERT INTO feishu_rows(row_key,row_no,values_json,sheet_id) VALUES('side-row',2,'[\"合成活动\"]','side')").run();
  let calls=0;
  const reply=(await sendLibraryMessage(db,thread.id,{text:'找一下原表里有活动代号的记录',consent:true,idempotencyKey:'auto-query'},{
   callJson:async(_s,payload)=>{
    const input=payload as {sheets:{id:string}[];toolFeedback?:{status:string}};
    expect(input.sheets.map(s=>s.id)).toContain('side');
    if(++calls===1)return {dataset:'原表'};
    expect(input.toolFeedback?.status).toBe('invalid_query');
    return {dataset:'feishu',feishuSheetId:'side',filters:[{field:'original:活动代号',op:'not_empty'}],explanation:'核对活动代号',unresolved:[]};
   }
  })).messages!.at(-1)!;
  expect(reply.plan?.query.feishuSheetId).toBe('side');expect(reply.result?.items[0].id).toBe('side-row');
 });
 it('rejects missing consent and does not invoke the model',async()=>{
  const db=setup(),c=createConversation(db,{idempotencyKey:'c'});let calls=0;
  await expect(sendLibraryMessage(db,c.id,{text:'hello',consent:false,idempotencyKey:'m'},{callJson:async()=>{calls++;return {};}})).rejects.toThrow();expect(calls).toBe(0);
 });
 it('keeps explicit table and identity scope, records actual provider usage, and checks current account tags',async()=>{
  const db=setup(),thread=createConversation(db,{idempotencyKey:'thread'});
  const person=(name:string)=>saveResource(db,{displayName:name,idempotencyKey:name,accounts:[{platform:'xiaohongshu',nickname:name,profileUrl:'https://www.xiaohongshu.com/user/profile/'+name}]});
  const current=person('current'),former=person('former'),out=person('outside');
  function tag(creator:typeof current,when:string,tags:string[]){
   const id=creator.id+when;
   db.prepare("INSERT INTO tagging_runs VALUES(?,'{}','completed',?,?)").run(id,when,when);
   db.prepare("INSERT INTO creator_tag_versions VALUES(?,?,?,?,?,'{}',?)").run(id,creator.id,creator.accounts[0].id,id,JSON.stringify(tags),when);
  }
  tag(current,'2026-11-29',['测评','家电']);tag(out,'2026-11-29',['测评']);
  tag(former,'2026-11-28',['测评']);tag(former,'2026-11-29',['家电']);
  const options={text:'最新 AI 标签有测评',consent:true,idempotencyKey:'tags',profileId:'review',lockDataset:true,
   queryContext:{dataset:'creators' as const,creatorIds:[current.id,former.id]}};
  const reply=await sendLibraryMessage(db,thread.id,options,{callWithMetadata:async(system,input,config)=>{
   expect(config?.profileId).toBe('review');
   expect(system).toContain('aiCurrentTags');expect(system).toContain('测评');
   const request=input as {schema:{dataset:string;columns:{key:string}[]}[];previous:unknown[]};
   expect(request.schema.map(t=>t.dataset)).toEqual(['creators']);
   expect(request.schema[0].columns.map(c=>c.key)).toContain('aiCurrentTags');
   expect(request.previous).toEqual([]);expect(JSON.stringify(input)).not.toContain(current.id);
   return {model:'test-model',contextWindow:32768,usage:{inputTokens:497,outputTokens:39},data:{
    dataset:'creators',filters:[{field:'aiCurrentTags',op:'eq',value:'测评'}],unresolved:[],explanation:'按最新账号标签选人'}};
  }});
  const last=reply.messages!.at(-1)!;
  expect(last.result?.items.map(item=>item.creatorId)).toEqual([current.id]);
  expect(getChatMessage(db,thread.id,last.id)).toMatchObject({model:'test-model',usage:{inputTokens:497,outputTokens:39},contextWindow:32768,historyMessageCount:0});
  await expect(sendLibraryMessage(db,thread.id,{...options,profileId:'different'})).rejects.toThrow('不同内容');
  const failure=await sendLibraryMessage(db,thread.id,{...options,idempotencyKey:'escape'},{callWithMetadata:async()=>({
   data:{dataset:'suppliers',filters:[],explanation:'跨表',unresolved:[]},model:'test-model',contextWindow:null})});
  expect(failure.messages!.at(-1)).toMatchObject({error:expect.stringContaining('不支持的数据表'),historyMessageCount:2});
  expect(failure.messages!.at(-1)?.usage).toBeUndefined();
  await expect(sendLibraryMessage(db,thread.id,{...options,queryContext:undefined})).rejects.toThrow('请指定');
 });
 it('pages a long legacy conversation, loads an old snapshot on demand, and sends only 12 recent messages',async()=>{
  const db=setup(),thread=createConversation(db,{idempotencyKey:'long'}),other=createConversation(db,{idempotencyKey:'other'});
  const insert=db.prepare('INSERT INTO ai_chat_messages(id,conversation_id,role,text,payload_json,created_at) VALUES(?,?,?,?,?,?)');
  const plan={query:{dataset:'creators',creatorIds:[]},explanation:'已有条件',unresolved:[]};
  const storedResult={total:1,items:[{id:'local-only',creatorId:'confidential-row'}]};
  // Equal timestamps exercise the cursor tie breaker on older databases.
  for(let turn=1;turn<=21;turn++){
   insert.run('u'+turn,thread.id,'user','问题'+turn,'{}','2026-11-29');
   insert.run('a'+turn,thread.id,'assistant','回复'+turn,JSON.stringify({plan,result:storedResult}),'2026-11-29');
  }
  const last=getConversation(db,thread.id);
  expect(last.hasMoreMessages).toBe(true);
  expect(last.messages?.[0].id).toBe('u12');
  expect(last.messages?.at(-1)?.result).toEqual(storedResult);
  expect(last.messages?.find(m=>m.id==='a12')).toMatchObject({plan});
  expect(last.messages?.find(m=>m.id==='a12')?.result).toBeUndefined();
  const middle=getConversation(db,thread.id,last.messages![0].id);
  const first=getConversation(db,thread.id,middle.messages![0].id);
  expect(middle.messages?.[0].id).toBe('u2');
  expect(first).toMatchObject({hasMoreMessages:false,messages:[{id:'u1'},{id:'a1',plan}]});
  expect(getChatMessage(db,thread.id,'a1')).toMatchObject({plan,result:storedResult});
  expect(()=>getChatMessage(db,other.id,'a1')).toThrow('此对话');
  expect(()=>getConversation(db,other.id,'a1')).toThrow('此对话');
  const completed=await sendLibraryMessage(db,thread.id,{text:'再查一次',lockDataset:true,queryContext:{dataset:'creators',creatorIds:[]},consent:true,idempotencyKey:'followup'},{callJson:async(_system,input)=>{
   const previous=(input as {previous:{text:string}[]}).previous;
   expect(previous).toHaveLength(12);expect(previous[0].text).toBe('问题16');expect(previous.at(-1)?.text).toBe('此前已在本机查询资料。');
   expect(JSON.stringify(input)).not.toContain('confidential-row');
   expect(JSON.stringify(previous)).not.toContain('creatorIds');
   return {dataset:'creators',filters:[],explanation:'沿用名单',unresolved:[]};
  }});
  expect(completed.messages?.at(-1)).toMatchObject({historyMessageCount:12,plan:{query:{creatorIds:[]}}});
 });
 it('binds the initial project only and preserves the most recent effective profile across retries, errors and missing projects',async()=>{
  const db=setup(),a=createProject(db,{name:'合成项目甲',idempotencyKey:'pa'}),b=createProject(db,{name:'合成项目乙',idempotencyKey:'pb'});
  const thread=createConversation(db,{idempotencyKey:'thread'});
  const first={text:'找人',consent:true,lockDataset:true,queryContext:{dataset:'creators' as const},idempotencyKey:'first',projectId:a.id};
  const call=(profileId:string)=>async(_system:string,input:unknown)=>{
   expect(JSON.stringify(input)).not.toContain(a.id);expect(JSON.stringify(input)).not.toContain(b.id);
   return {profileId,model:'fixture-model',contextWindow:null,data:{dataset:'creators',filters:[],unresolved:[],explanation:'合成条件'}};
  };
  await expect(sendLibraryMessage(db,thread.id,{...first,projectId:'missing'},{callWithMetadata:call('default')})).rejects.toThrow('项目不存在');
  expect(getConversation(db,thread.id).messages).toEqual([]);
  const initial=await sendLibraryMessage(db,thread.id,first,{callWithMetadata:call('default')});
  expect(initial).toMatchObject({projectId:a.id,projectStatus:'active',profileId:'default'});
  await expect(sendLibraryMessage(db,thread.id,{...first,projectId:b.id},{callWithMetadata:call('other')})).rejects.toThrow('不同内容');
  await expect(sendLibraryMessage(db,thread.id,{...first,projectId:b.id,idempotencyKey:'rebind'},{callWithMetadata:call('other')})).rejects.toThrow('归属已确定');
  const follow={...first,idempotencyKey:'follow',projectId:undefined,profileId:'chosen'};
  const change=await sendLibraryMessage(db,thread.id,follow,{callWithMetadata:call('chosen')});
  expect(change).toMatchObject({projectId:a.id,profileId:'chosen'});
  db.prepare("UPDATE projects SET status='archived' WHERE id=?").run(a.id);
  await sendLibraryMessage(db,thread.id,{...first,idempotencyKey:'failed',profileId:'offline'},{callWithMetadata:async()=>{throw Error('unavailable');}});
  expect(listConversations(db)).toEqual([expect.objectContaining({id:thread.id,projectId:a.id,projectStatus:'archived',profileId:'chosen'})]);
  db.prepare('DELETE FROM projects WHERE id=?').run(a.id);
  expect(getConversation(db,thread.id)).toMatchObject({projectId:a.id,projectStatus:'unavailable',profileId:'chosen'});
  const replay=await sendLibraryMessage(db,thread.id,first,{callWithMetadata:async()=>{throw Error('must not call again');}});
  expect(replay.messages?.at(-1)?.id).toBe(initial.messages?.at(-1)?.id);
  expect(replay).toMatchObject({projectId:a.id,projectStatus:'unavailable'});
  const standalone=createConversation(db,{idempotencyKey:'standalone'});
  await sendLibraryMessage(db,standalone.id,{...first,idempotencyKey:'no-project',projectId:undefined},{callWithMetadata:call('default')});
  await expect(sendLibraryMessage(db,standalone.id,{...first,idempotencyKey:'retroactive',projectId:b.id},{callWithMetadata:call('default')})).rejects.toThrow('归属已确定');
  expect(getConversation(db,standalone.id).projectId).toBeUndefined();
 });
 it('prepares a specifically named creator across past temporary filters, never outside explicit scope, without creating tasks',async()=>{
  const db=setup(),thread=createConversation(db,{idempotencyKey:'thread'});
  const target=saveResource(db,{displayName:'示例达人甲',idempotencyKey:'target'});
  db.prepare('UPDATE creators SET aliases=? WHERE id=?').run('["样本同学"]',target.id);
  const other=saveResource(db,{displayName:'其他',idempotencyKey:'other'});
  const query={dataset:'creators' as const,q:'完全不同的昵称',filters:[{field:'aiCurrentTags',op:'eq' as const,value:'测评'}]};
  const input={text:'给示例达人甲这个达人重新打个标吧',consent:true,queryContext:query,lockDataset:true,idempotencyKey:'targeted',selectedCreatorIds:[other.id]};
  const oldModel=async(_system:string,payload:unknown)=>{
   expect(JSON.stringify(payload)).not.toContain(other.id);
   return {dataset:'creators',filters:[],unresolved:[],explanation:'查找'};
  };
  const first=(await sendLibraryMessage(db,thread.id,input,{callJson:oldModel})).messages!.at(-1)!;
  expect(first.plan).toMatchObject({action:'prepare_tagging',taggingCreatorIds:[target.id],taggingScope:{dataset:'creators'}});
  expect(first.result?.items.map(r=>r.creatorId)).toEqual([target.id]);
  const excluded=(await sendLibraryMessage(db,thread.id,{...input,idempotencyKey:'scoped',queryContext:{...query,creatorIds:[other.id]}},{callJson:oldModel})).messages!.at(-1)!;
  expect(excluded.plan?.action).toBeUndefined();expect(excluded.result?.total).toBe(0);
  const ambiguous=saveResource(db,{displayName:'样本同学',idempotencyKey:'ambiguous'});
  const choice=(await sendLibraryMessage(db,thread.id,{...input,idempotencyKey:'ambiguous-name',text:'请帮我给样本同学更新一下AI标签'},{callJson:async()=>({intent:'prepare_tagging',targetName:'样本同学'})})).messages!.at(-1)!;
  expect(choice.plan?.action).toBeUndefined();expect(choice.text).toContain('同名');
  expect(new Set(choice.result?.items.map(r=>r.creatorId))).toEqual(new Set([ambiguous.id,target.id]));
  const selected=(await sendLibraryMessage(db,thread.id,{...input,idempotencyKey:'selection',text:'给已选中的人重新打标',selectedCreatorIds:[ambiguous.id,other.id]},{callJson:async(_s,data)=>{
   expect(JSON.stringify(data)).not.toContain(ambiguous.id);expect(JSON.stringify(data)).not.toContain(other.id);
   return {intent:'prepare_tagging',targetName:'示例达人甲'};
  }})).messages!.at(-1)!;
  expect(new Set(selected.plan?.taggingCreatorIds)).toEqual(new Set([ambiguous.id,other.id]));
  const none=(await sendLibraryMessage(db,thread.id,{...input,idempotencyKey:'selection-empty',text:'给这些达人打标',selectedCreatorIds:[]},{callJson:oldModel})).messages!.at(-1)!;
  expect(none.text).toContain('先勾选');expect(none.plan?.action).toBeUndefined();
  const question=(await sendLibraryMessage(db,thread.id,{...input,idempotencyKey:'just-asking',text:'能否给示例达人甲打标？'},{callJson:async()=>({intent:'prepare_tagging',targetName:'示例达人甲'})})).messages!.at(-1)!;
  expect(question.text).toContain('需要打标时');expect(question.plan).toBeUndefined();expect(question.error).toBeUndefined();
  expect(db.prepare('SELECT count(*) FROM tagging_runs').pluck().get()).toBe(0);
 });
 it.each(['他都有哪些已打标记录','不要给示例达人甲打标','能否给示例达人甲打标','给示例达人甲打标了吗','怎么打标','如果给示例达人甲打标会怎样','找打了测评标签的人','看看重新打标以后的情况'])('does not propose a task for %s',text=>{
  expect(taggingRequest(text,{intent:'prepare_tagging',targetName:'示例达人甲'})).toBeUndefined();
 });
 it('interprets consecutive requests for the current checked people and then for a different named person',async()=>{
  const db=setup(),thread=createConversation(db,{idempotencyKey:'thread'});
  const [one,two,zhang]=['合成甲','合成乙','张三'].map(name=>saveResource(db,{displayName:name,idempotencyKey:name}));
  const base={consent:true,lockDataset:true,queryContext:{dataset:'creators' as const},selectedCreatorIds:[one.id,two.id]};
  const callJson=async()=>({dataset:'creators',filters:[],explanation:'旧式查询',unresolved:[]});
  const group=await sendLibraryMessage(db,thread.id,{...base,text:'把这几个也重新打一下标签',idempotencyKey:'these'},{callJson});
  expect(new Set(group.messages?.at(-1)?.plan?.taggingCreatorIds)).toEqual(new Set([one.id,two.id]));
  const person=await sendLibraryMessage(db,thread.id,{...base,text:'给张三重新打个标签吧',idempotencyKey:'zhang'},{callJson});
  expect(person.messages?.at(-1)).toMatchObject({historyMessageCount:2,plan:{action:'prepare_tagging',taggingCreatorIds:[zhang.id]}});
  expect(db.prepare('SELECT count(*) FROM tagging_runs').pluck().get()).toBe(0);
 });
 it.each(['feishu','cooperation'] as const)('verifies identities in repeated %s records in two reads',dataset=>{
  const db=setup();
  const [one,two]=['合成甲','合成乙'].map(name=>saveResource(db,{displayName:name,idempotencyKey:name}));
  const scope=dataset==='feishu'?{dataset,feishuSheetId:'people'}:{dataset};
  if(dataset==='feishu'){
   db.prepare("INSERT INTO feishu_sheets VALUES('people','测试表',0,0,'other','[\"昵称\"]')").run();
   const add=db.prepare("INSERT INTO feishu_rows(row_key,row_no,values_json,creator_id,sheet_id) VALUES(?,?,'[\"测试\"]',?,'people')");
   for(let i=0;i<931;i++)add.run('r'+i,i+2,i===930?two.id:one.id);
  }else{
   const add=db.prepare("INSERT INTO resource_facts(id,creator_id,kind,title,created_at,updated_at) VALUES(?,?,'cooperation','测试','2026','2026')");
   for(let i=0;i<931;i++)add.run(String(i).padStart(4,'0'),i===930?two.id:one.id);
  }
  const sql=vi.spyOn(db,'prepare');
  try{
   const reply=targetedTaggingReply(db,{kind:'selected'},scope,true,[one.id,two.id]);
   expect(new Set(reply.plan.taggingCreatorIds)).toEqual(new Set([one.id,two.id]));
   expect(reply.result.total).toBe(931);expect(reply.result.items).toHaveLength(30);
   const select=dataset==='feishu'?'SELECT row_key,row_no,values_json,creator_id FROM feishu_rows':'SELECT * FROM resource_facts WHERE kind=?';
   expect(sql.mock.calls.filter(([text])=>text.includes(select))).toHaveLength(2);
  }finally{sql.mockRestore();}
 });
 it('verifies selections across pages and never lets a name or selected IDs escape a specified Feishu row',async()=>{
  const db=setup(),thread=createConversation(db,{idempotencyKey:'thread'});
  const people=Array.from({length:36},(_,i)=>saveResource(db,{displayName:'达人'+i,idempotencyKey:'creator'+i}));
  db.prepare("UPDATE feishu_source SET default_sheet_id='people',headers_json='[\"昵称\"]'").run();
  db.prepare("INSERT INTO feishu_sheets VALUES('people','测试表',0,0,'other','[\"昵称\"]')").run();
  const add=db.prepare("INSERT INTO feishu_rows(row_key,row_no,values_json,creator_id,sheet_id) VALUES(?,?,?,?,'people')");
  people.forEach((p,i)=>add.run('r'+i,i+2,JSON.stringify(['达人'+i]),p.id));
  const context={dataset:'feishu' as const,feishuSheetId:'people'};
  const base={text:'给选中的人重新打标',idempotencyKey:'page',consent:true,queryContext:context,lockDataset:true,selectedCreatorIds:people.map(p=>p.id)};
  const callJson=async()=>({intent:'prepare_tagging'});
  const many=(await sendLibraryMessage(db,thread.id,base,{callJson})).messages!.at(-1)!;
  expect(many.result?.items.length).toBe(30);
  expect(new Set(many.plan?.taggingCreatorIds)).toEqual(new Set(base.selectedCreatorIds));
  const narrow={...base,queryContext:{...context,feishuRowKey:'r0'}};
  const inconsistent=(await sendLibraryMessage(db,thread.id,{...narrow,idempotencyKey:'subset'},{callJson})).messages!.at(-1)!;
  expect(inconsistent.result?.total).toBe(1);expect(inconsistent.plan?.action).toBeUndefined();expect(inconsistent.plan?.query.creatorIds).toEqual([people[0].id]);
  const outside=(await sendLibraryMessage(db,thread.id,{...narrow,idempotencyKey:'outside',text:'请给达人3重新打标'},{callJson})).messages!.at(-1)!;
  expect(outside.result?.total).toBe(0);expect(outside.plan?.action).toBeUndefined();expect(outside.plan?.query.creatorIds).toEqual([]);
  const inside=(await sendLibraryMessage(db,thread.id,{...narrow,idempotencyKey:'inside',text:'给达人0打标'},{callJson})).messages!.at(-1)!;
  expect(inside.plan).toMatchObject({action:'prepare_tagging',taggingCreatorIds:[people[0].id],query:{feishuRowKey:'r0',feishuSheetId:'people'}});
 });
 it('deletes only the selected conversation and its chat draft, preserving unrelated work, then rejects stale creation receipts',async()=>{
  const db=setup(),thread=createConversation(db,{idempotencyKey:'create-target'}),other=createConversation(db,{idempotencyKey:'create-other'});
  const input={text:'查找',consent:true,idempotencyKey:'first',queryContext:{dataset:'creators' as const},lockDataset:true};
  const queryPlan={dataset:'creators',filters:[],unresolved:[],explanation:'查找'};
  let release!:()=>void;
  const writing=sendLibraryMessage(db,thread.id,input,{callJson:async()=>{
   await new Promise<void>(resolve=>{release=resolve;});return queryPlan;
  }});
  expect(()=>deleteConversation(db,thread.id)).toThrow('正在回复');
  release();await writing;
  await sendLibraryMessage(db,other.id,{...input,idempotencyKey:'other'},{callJson:async()=>queryPlan});
  const save=db.prepare('INSERT INTO ui_drafts(key,value_json,version,updated_at) VALUES(?,?,3,?)');
  save.run('ai-workspace',JSON.stringify({conversationId:thread.id,chatText:'私有草稿',criteria:'已有任务条件'}),'2026');
  save.run('assistant:'+thread.id,'{}','2026');save.run('assistant:'+other.id,'{}','2026');
  db.prepare("INSERT INTO tagging_runs VALUES('independent','{}','completed','2026','2026')").run();
  expect(deleteConversation(db,thread.id)).toEqual({deleted:true});
  expect(deleteConversation(db,thread.id)).toEqual({deleted:true});
  expect(listConversations(db).map(row=>row.id)).toEqual([other.id]);
  expect(()=>createConversation(db,{idempotencyKey:'create-target'})).toThrow('已删除');
  expect(()=>getConversation(db,thread.id)).toThrow('不存在');
  expect(getConversation(db,other.id).messages).toHaveLength(2);
  expect(db.prepare("SELECT value_json,version FROM ui_drafts WHERE key='ai-workspace'").get()).toEqual({value_json:JSON.stringify({conversationId:'',chatText:'',criteria:'已有任务条件'}),version:4});
  expect(db.prepare("SELECT key FROM ui_drafts WHERE key LIKE 'assistant:%'").pluck().all()).toEqual(['assistant:'+other.id]);
  expect(db.prepare("SELECT id FROM tagging_runs").pluck().all()).toEqual(['independent']);
 });
});
