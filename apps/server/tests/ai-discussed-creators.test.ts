import {it,expect} from 'vitest';
import {openDatabase,runMigrations} from '../src/db/connection.js';
import {saveResource} from '../src/services/rd1-identity.js';
import {createConversation,getConversation,getChatMessage,sendConversationMessage} from '../src/services/ai-library-chat.js';
import {discussedGroup} from '../src/services/ai-chat-tagging.js';
import {mentionedInSnapshot} from '../src/services/ai-discussed-creators.js';

it('resolves only explicitly mentioned names in the order of the old answer',()=>{
 const row=(id:string,name:string)=>({id,creatorId:id,values:{nickname:name}});
 const rows=[row('a','同名'),row('b','同名'),row('c','五月'),row('d','五月（分享）'),row('e','五月花')];
 expect(mentionedInSnapshot('首推：**五月花**，再选「五月（分享）」。',rows).map(c=>c.id)).toEqual(['e','d']);
 expect(mentionedInSnapshot('推荐「五月」及「同名」。',rows)).toEqual([]);
 expect(mentionedInSnapshot('五月花园与五月份',rows)).toEqual([]);
});
it('recognizes singular-count and plural conversation references without treating checkbox or negated requests as grants',()=>{
 for(const question of ['给这些人打标','给他们打标'])expect(discussedGroup(question)).toEqual({});
 expect(discussedGroup('给刚才推荐的达人打标')).toEqual({earlierList:true});
 for(const question of ['给这十个人打标','给这10位达人打标'])expect(discussedGroup(question)).toEqual({count:10});
 expect(discussedGroup('给刚才推荐的十位达人打标')).toEqual({count:10,earlierList:true});
 for(const question of ['不要给这些人打标','能给这些人打标吗','给选中的人打标'])expect(discussedGroup(question)).toBeUndefined();
});
it('uses ten from a frozen recommendation, rechecks their scope, and prefers explicit selection',async()=>{
 const db=openDatabase(':memory:');runMigrations(db);
 try{
  const people=Array.from({length:13},(_,i)=>saveResource(db,{displayName:'合成推荐'+i,idempotencyKey:'p'+i}));
  const order=[6,0,4,3,2,7,10,8,11,1],ids=order.map(i=>people[i].id);
  const text=order.map((i,pos)=>(pos+1)+'. **合成推荐'+i+'**').join('\n');
  const snapshot={plan:{query:{dataset:'creators'},explanation:'查类型',unresolved:[]},result:{total:325,items:people.map(p=>({id:p.id,creatorId:p.id,values:{nickname:p.displayName}}))}};
  let n=0;
  async function run(options:Record<string,unknown>,question:string,extraNames=false,intervening?:Record<string,unknown>){
   const chat=createConversation(db,{idempotencyKey:'chat'+(++n)});
   const insert=db.prepare("INSERT INTO ai_chat_messages VALUES(?,?,'assistant',?,?,?)");
   insert.run('saved'+n,chat.id,text+(extraNames?'\n备选：**合成推荐5**、**合成推荐9**':''),JSON.stringify(snapshot),'2026');
   expect(getConversation(db,chat.id).messages?.at(-1)?.discussedCreators?.map(c=>c.id)).toEqual(extraNames?[...ids,people[5].id,people[9].id]:ids);
   expect(getChatMessage(db,chat.id,'saved'+n).result?.total).toBe(325);
   if(intervening)insert.run('ack'+n,chat.id,'好的。',JSON.stringify({replyKind:'answer',...intervening}),'2026');
   return (await sendConversationMessage(db,chat.id,{text:question,idempotencyKey:'m'+n,consent:true,taggingEnabled:true,...options},{
    callJson:async()=>{throw Error('unexpected provider call');}
   })).messages!.at(-1)!;
  }
  expect((await run({},'给这10位达人打标')).plan?.taggingCreatorIds).toEqual(ids);
  const mixed=await run({},'给这10位达人打标',true);
  expect(mixed.plan?.action).toBeUndefined();expect(mixed.text).toContain('12 位');
  expect((await run({},'给刚才推荐的十位达人打标',false,{})).plan?.taggingCreatorIds).toEqual(ids);
  expect((await run({},'给这些人打标',false,{})).plan?.action).toBeUndefined();
  expect((await run({},'给刚才推荐的十位达人打标',false,{result:{items:[],total:0}})).plan?.action).toBeUndefined();
  expect((await run({selectedCreatorIds:[people[12].id]},'给这些人打标')).plan?.taggingCreatorIds).toEqual([people[12].id]);
  expect((await run({lockDataset:true,queryContext:{dataset:'creators',creatorIds:ids.slice(1)}},'给这些人打标')).plan?.action).toBeUndefined();
  expect((await run({},'给这两个人打标')).plan?.action).toBeUndefined();
  db.prepare('UPDATE creators SET archived=1 WHERE id=?').run(ids[5]);
  expect((await run({},'给这些人打标')).plan?.action).toBeUndefined();
  expect(db.prepare('SELECT count(*) FROM tagging_runs').pluck().get()).toBe(0);
 }finally{db.close();}
});
