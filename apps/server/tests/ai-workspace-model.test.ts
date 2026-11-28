import {afterEach,describe,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {saveConfig} from '../src/services/ai-config-store.js';
import {requestAiJson,testStructuredAi} from '../src/services/ai-model.js';
const dirs:string[]=[];function config(enabled=true){const dir=mkdtempSync(path.join(os.tmpdir(),'ai-workspace-'));dirs.push(dir);const file=path.join(dir,'ai.json');if(enabled)saveConfig({enabled:true,baseUrl:'https://model.example/v1',model:'test',apiKey:'unit-test-secret'},file);return file;}
afterEach(()=>dirs.splice(0).forEach(d=>rmSync(d,{recursive:true,force:true})));
describe('AI workspace transport',()=>{
 it('sends ordinary multi-turn roles and preserves unstructured Markdown without output constraints',async()=>{
  const plainMessages=[{role:'user' as const,content:'解释版本控制'},{role:'assistant' as const,content:'版本控制记录每次修改。'},{role:'user' as const,content:'用日常例子展开讲讲'}];
  const prose='## 举个例子\n\n**保存草稿**\n\n'+('你可以随时回看以前的版本。'.repeat(180));
  const result=await requestAiJson('你是助手。',{}, {configPath:config(),conversation:true,plainMessages,fetchImpl:async(_url,init)=>{
   const sent=JSON.parse(String(init?.body));
   expect(sent.messages).toEqual([{role:'system',content:'你是助手。'},...plainMessages]);
   for(const key of ['response_format','temperature','max_tokens','tools'])expect(sent).not.toHaveProperty(key);
   return new Response(JSON.stringify({choices:[{message:{content:prose}}]}));
  }});
  expect(result).toEqual({intent:'answer',text:prose});
 });
 it('verifies JSON task support with synthetic data and rejects a connected but incompatible answer',async()=>{
  const configPath=config();let sent:any;
  const result=await testStructuredAi({configPath,fetchImpl:async(_url,init)=>{sent=JSON.parse(String(init?.body));return new Response(JSON.stringify({choices:[{message:{content:'{"ok":true}'}}]}));}});
  expect(result).toMatchObject({ok:true,model:'test',scope:'structured_response'});
  expect(sent.response_format).toEqual({type:'json_object'});
  expect(JSON.parse(sent.messages[1].content)).toEqual({purpose:'configuration_test',expected:{ok:true}});
  await expect(testStructuredAi({configPath,fetchImpl:async()=>new Response(JSON.stringify({choices:[{message:{content:'{"ok":false}'}}]}))})).rejects.toThrow(/结构化/);
 });
 it('does not call a provider when disabled',async()=>{const fetchImpl=vi.fn();await expect(requestAiJson('json',{}, {configPath:config(false),fetchImpl})).rejects.toThrow('未配置');expect(fetchImpl).not.toHaveBeenCalled();});
 it('redacts contacts and sends credentials only in headers',async()=>{let body='';let auth='';const fetchImpl=vi.fn(async(_url,init)=>{body=String(init?.body);auth=new Headers(init?.headers).get('Authorization')??'';return new Response(JSON.stringify({choices:[{message:{content:'{"ok":true}'}}]}));}) as typeof fetch;expect(await requestAiJson('json',{text:'联系电话13800138000 x@example.com 微信 abcdef123'},{configPath:config(),fetchImpl})).toEqual({ok:true});expect(body).not.toContain('13800138000');expect(body).not.toContain('x@example.com');expect(body).not.toContain('unit-test-secret');expect(auth).toBe('Bearer unit-test-secret');});
 it('does not expose vendor error bodies or malformed model answers',async()=>{const configPath=config();await expect(requestAiJson('json',{}, {configPath,fetchImpl:async()=>new Response('SECRET_PROVIDER_BODY',{status:401})})).rejects.toThrow('HTTP 401');await expect(requestAiJson('json',{}, {configPath,fetchImpl:async()=>new Response(JSON.stringify({choices:[{message:{content:'not-json SECRET_PROVIDER_BODY'}}]}))})).rejects.toThrow('格式');});
 it('times out while the body is still streaming',async()=>{const fetchImpl:typeof fetch=async(_url,init)=>new Response(new ReadableStream({start(controller){init?.signal?.addEventListener('abort',()=>controller.error(new Error('aborted')));}}));await expect(requestAiJson('json',{}, {configPath:config(),fetchImpl,timeoutMs:10})).rejects.toThrow('超时');});
 it('bounds oversized response streams before buffering the whole body',async()=>{let cancelled=false;const fetchImpl:typeof fetch=async()=>new Response(new ReadableStream({pull(controller){controller.enqueue(new Uint8Array(500000));},cancel(){cancelled=true;}}));await expect(requestAiJson('json',{}, {configPath:config(),fetchImpl})).rejects.toThrow('过大');expect(cancelled).toBe(true);});
});
