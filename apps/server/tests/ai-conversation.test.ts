import {expect,it} from 'vitest';
import {converse,conversationInstructions} from '../src/services/ai-conversation.js';
import {openDatabase,runMigrations} from '../src/db/connection.js';
import {createConversation,sendConversationMessage} from '../src/services/ai-library-chat.js';
import {createProject} from '../src/services/rd1-projects.js';
import {bindProjectSheet} from '../src/services/project-sheets.js';
import {saveResource} from '../src/services/rd1-identity.js';

it('accepts minimal tool arguments and supplies alternative field evidence after an empty query',async()=>{
 const db=openDatabase(':memory:');
 try{
  runMigrations(db);saveResource(db,{displayName:'本机候选',tags:['合成类别'],idempotencyKey:'person'});
  const chat=createConversation(db,{idempotencyKey:'chat'});
  let calls=0;
  const result=await sendConversationMessage(db,chat.id,{text:'找合成类别的达人',businessEnabled:true,consent:true,idempotencyKey:'question'},{
   callJson:async(_system,input)=>{
    if(++calls===1)return {intent:'consult',query:{dataset:'creators',filters:[{field:'aiCurrentTags',op:'contains',value:'合成类别'}]}};
    expect(input).toMatchObject({observations:[{summary:{matchedRows:0,alternativeFieldMatches:expect.arrayContaining([{originalField:'aiCurrentTags',field:'tags',label:expect.any(String),matchedRows:1}])}}]});
    return {intent:'answer',text:'原资料分类里有一位匹配的达人。'};
   }
  });
  expect(result.messages!.at(-1)).toMatchObject({modelCalls:2,text:'原资料分类里有一位匹配的达人。'});
 }finally{db.close();}
});

it('keeps arbitrary ordinary questions and tagging discussion in the general conversation until enabled',async()=>{
 const db=openDatabase(':memory:');
 try{
  runMigrations(db);
  const chat=createConversation(db,{idempotencyKey:'chat'});
  const first={text:'如何理解 Git 分支？',consent:true,idempotencyKey:'first'};
  await sendConversationMessage(db,chat.id,first,{callJson:async(system,input)=>{
   expect(system).not.toContain('JSON');
   expect(input).toEqual({plainMessages:[{role:'user',content:first.text}]});
   return {intent:'answer',text:'分支可以保存一条独立的修改路线。'};
  }});
  const reply=await sendConversationMessage(db,chat.id,{text:'给他打标吧',consent:true,idempotencyKey:'second'},{
   callJson:async(system,input)=>{
    expect(system).not.toContain('prepare_tagging');
    expect(input).toMatchObject({plainMessages:[{role:'user',content:first.text},{role:'assistant',content:'分支可以保存一条独立的修改路线。'},{role:'user',content:'给他打标吧'}]});
    return {intent:'answer',text:'你可以从工具菜单开启 AI 打标。'};
   }
  });
  expect(reply.messages!.at(-1)).not.toHaveProperty('plan');
  expect(reply.messages!.at(-1)?.modelCalls).toBe(1);
  expect(db.prepare('SELECT count(*) FROM tagging_runs').pluck().get()).toBe(0);
 }finally{db.close();}
});

it('uses the person from an authored answer when preparing a tagging follow-up',async()=>{
 const db=openDatabase(':memory:');
 try{
  runMigrations(db);
  const person=saveResource(db,{displayName:'合成甲',idempotencyKey:'person'});
  const chat=createConversation(db,{idempotencyKey:'chat'});
  let calls=0;
  await sendConversationMessage(db,chat.id,{text:'合成甲现在有什么标签',businessEnabled:true,consent:true,idempotencyKey:'lookup'},{
   callJson:async()=>++calls===1?{intent:'read_records',dataset:'creators',targetName:'合成甲',fields:['aiCurrentTags']}:
     {intent:'answer',text:'[[1.1]]'}
  });
  const follow=await sendConversationMessage(db,chat.id,{text:'给他打标吧',taggingEnabled:true,consent:true,idempotencyKey:'tag'},{
   callJson:async()=>{throw Error('verified subject should resolve locally');}
  });
  expect(follow.messages!.at(-1)).toMatchObject({modelCalls:0,plan:{action:'prepare_tagging',taggingCreatorIds:[person.id]}});
  expect(db.prepare('SELECT count(*) FROM tagging_runs').pluck().get()).toBe(0);
 }finally{db.close();}
});

it('keeps nested tool arguments and the primary answer scope after a comparison',async()=>{
 const db=openDatabase(':memory:');
 try{
  runMigrations(db);
  const project=createProject(db,{name:'样本',idempotencyKey:'project'});
  await bindProjectSheet(db,project.id,{url:'https://example.feishu.cn/sheets/demoBook',sheetId:'s1',
   mapping:{fields:{name:'昵称',confirmed:'二核'},oneMeansYes:{confirmed:true}}},
   async()=>({sheets:[{title:'合成表',sheetId:'s1',revision:'1',rows:[['昵称','二核'],['甲','1'],['乙','']]}]}));
  const thread=createConversation(db,{idempotencyKey:'chat'});
  let calls=0;
  const answer=await sendConversationMessage(db,thread.id,{text:'二核确认合作多少条？',businessEnabled:true,consent:true,idempotencyKey:'message'},{
   callJson:async(_system,input)=>{
    if(++calls===1)return {intent:'query_project_sheet',query:{table:'rows',mode:'count',filters:[{field:'progress:confirmed',op:'eq',value:'确认合作'}]}};
    expect(input).toMatchObject({observations:[{observationId:1,summary:{matchedRows:1}},...(calls===3?[{observationId:2,summary:{matchedRows:2}}]:[])]});
    if(calls===2)return {intent:'consult',query:{intent:'query_project_sheet',mode:'count',scopeFromPrevious:'none'}};
    return {intent:'answer',basis:1,text:'二核确认合作有 1 条，总共提号 2 条。'};
   }
  });
  expect(answer.messages!.at(-1)).toMatchObject({text:'二核确认合作有 1 条，总共提号 2 条。',projectSheetPlan:{filters:[{field:'progress:confirmed',value:'二核确认合作'}]}});
 }finally{db.close();}
});

it('uses private cells in the authored answer without exposing them in observations or provider history',async()=>{
 const q={intent:'consult',query:{intent:'query_project_sheet'}};
 let n=0;
 const result=await converse(q,async(_system,input)=>{
  expect(JSON.stringify(input)).not.toContain('私有场景');
  return ++n===1?q:{intent:'answer',text:'二核确认后共两种场景，分别是[[2.1]]。'};
 },conversationInstructions,{},async()=>({
  replyKind:'answer',text:'私有场景甲、乙',observation:{distinctCount:2},
  localValues:[{kind:'场景名称',value:'私有场景甲、乙'}],
 }));
 expect(result.text).toBe('二核确认后共两种场景，分别是私有场景甲、乙。');
 expect(result).not.toHaveProperty('localValues');expect(result).toHaveProperty('dialogueText','二核确认后共两种场景，分别是（本地资料）。');
});

it('preserves free-form answers through the chat service and accepts a bare tool call before the final response',async()=>{
 const db=openDatabase(':memory:');
 try{
  runMigrations(db);
  const thread=createConversation(db,{idempotencyKey:'chat'});
  const prose='这是活动方案草稿。\n'+'按用户需要展开讨论。'.repeat(220);
  const options={text:'帮我展开讨论活动方案',consent:true,idempotencyKey:'write'};
  const free=await sendConversationMessage(db,thread.id,options,{callJson:async()=>({intent:'answer',text:prose})});
  expect(free.messages!.at(-1)?.text).toBe(prose);
  let calls=0;
  const facts=await sendConversationMessage(db,thread.id,{...options,businessEnabled:true,text:'当前资源库有多少人？',idempotencyKey:'query'},{callJson:async(_s,input)=>{
   if(++calls===1)return {dataset:'creators',filters:[],explanation:'查看当前资源',unresolved:[]};
   expect(input).toMatchObject({observations:[{matchedRows:0}]});
   return {intent:'answer',text:'当前资源库里还没有达人。'};
  }});
  expect(facts.messages!.at(-1)).toMatchObject({text:'当前资源库里还没有达人。',modelCalls:2,result:{total:0}});
 }finally{db.close();}
});
