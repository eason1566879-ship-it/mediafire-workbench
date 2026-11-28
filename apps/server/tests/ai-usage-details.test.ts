import {it,expect} from 'vitest';
import {mkdtempSync,writeFileSync,unlinkSync,rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {requestAiJsonWithMetadata} from '../src/services/ai-model.js';
import {createConversation,sendConversationMessage} from '../src/services/ai-library-chat.js';
import {openDatabase,runMigrations} from '../src/db/connection.js';

it('retains valid DeepSeek and compatible token breakdowns including measured zero',async()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'cd-usage-'));
 const configPath=path.join(dir,'config.json');
 writeFileSync(configPath,JSON.stringify({baseUrl:'https://unit.example/v1',model:'unit',apiKey:'synthetic',enabled:true}));
 try{
  for(const [provider,expected] of [
   [{prompt_cache_hit_tokens:4,prompt_cache_miss_tokens:6,completion_tokens_details:{reasoning_tokens:0}},{cacheReadTokens:4,reasoningTokens:0}],
   [{prompt_tokens_details:{cached_tokens:0},cache_creation_input_tokens:2,completion_tokens_details:{reasoning_tokens:3}},{cacheReadTokens:0,cacheWriteTokens:2,reasoningTokens:3}],
   [{prompt_cache_hit_tokens:'3',cache_creation_input_tokens:1.5,completion_tokens_details:{reasoning_tokens:-1}},{}],
   [{},{}]
  ]){
   const reply=await requestAiJsonWithMetadata('sample',{}, {configPath,fetchImpl:async()=>new Response(JSON.stringify({choices:[{message:{content:'{}'}}],
    usage:{prompt_tokens:10,completion_tokens:5,...provider}}))});
   expect(reply.usage).toEqual({inputTokens:10,outputTokens:5,...expected});
  }
 }finally{unlinkSync(configPath);rmdirSync(dir);}
});
it('sums only buckets measured on every call for a multi-call answer',async()=>{
 const db=openDatabase(':memory:');runMigrations(db);
 try{
  const chat=createConversation(db,{idempotencyKey:'c'});
  let calls=0;
  const final=await sendConversationMessage(db,chat.id,{text:'查达人',idempotencyKey:'m',consent:true,businessEnabled:true},{callWithMetadata:async()=>{
   const first=++calls===1;
   return {model:'unit',contextWindow:null,usage:{inputTokens:10,outputTokens:5,cacheReadTokens:first?0:4,...(first?{cacheWriteTokens:2}:{reasoningTokens:3})},
    data:first?{dataset:'creators',filters:[],explanation:'查达人',unresolved:[]}:{intent:'answer',text:'查询结束。'}};
  }});
  expect(final.messages!.at(-1)?.usage).toEqual({inputTokens:20,outputTokens:10,cacheReadTokens:4});
 }finally{db.close();}
});
