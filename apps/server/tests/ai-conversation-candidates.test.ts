import {expect,it} from 'vitest';
import type {LookupReply} from '../src/services/ai-chat-lookup.js';
import {conversationInstructions,converse} from '../src/services/ai-conversation.js';
const query={dataset:'creators',limit:10};
function sample():LookupReply{
 const items=Array.from({length:12},(_,i)=>({id:'row-'+i,creatorId:'private-'+i,values:{nickname:'样本达人'+i,followers:1200-i}}));
 items.splice(3,0,{...items[0],id:'second-account'});
 return {replyKind:'answer',text:'有 12 位达人。',plan:{query:{dataset:'creators',sort:{field:'followers',direction:'desc'}},explanation:'',unresolved:[]},
  result:{columns:[{key:'followers',type:'number',label:'粉丝数',origin:'standard',defaultVisible:true}],items,total:13,totalBeforeFilter:13,
   page:1,pageSize:30,sources:[],grain:'账号'}};
}
it('makes individual candidates usable in a model-written answer and finalizes repeated evidence',async()=>{
 const first={intent:'consult',query};
 let n=0;
 const reply=await converse(first,async(_system,input:any)=>{
  expect(JSON.stringify(input)).not.toMatch(/private-|样本达人|second-account|1200/);
  const latest=input.observations.at(-1);
  expect(latest.candidates).toHaveLength(12);
  expect(latest.candidates[0].availableFields).toEqual(['粉丝数']);
  if(++n===1)return {intent:'consult',query:{...query,explanation:'改用另一种表述'}};
  expect(input.finalAnswerRequired).toBe(true);
  return {intent:'answer',text:latest.candidates.slice(0,10).map((r:any)=>r.nameRef+' '+r.detailsRef).join('\n')};
 },conversationInstructions,{},async()=>sample());
 expect(reply.text.split('\n')).toHaveLength(10);
 expect(reply.text.split('\n')[9]).toBe('样本达人9 粉丝数 1191');
 expect(reply).toHaveProperty('discussedCreators',Array.from({length:10},(_,i)=>({id:'private-'+i,name:'样本达人'+i})));
 expect(reply).not.toHaveProperty('localValues');
 expect((reply as any).dialogueText).not.toContain('样本达人');
});
it('retains a verified list if the synthesis service fails',async()=>{
 const reply=await converse({intent:'consult',query},async()=>{throw Error('offline');},conversationInstructions,{},async()=>sample());
 expect(reply.text).toContain('10. 样本达人9');
 expect(reply.text).not.toContain('样本达人10');
 expect(reply.text).toContain('未能整理');
 expect((reply as any).dialogueText).not.toContain('样本达人');
});
