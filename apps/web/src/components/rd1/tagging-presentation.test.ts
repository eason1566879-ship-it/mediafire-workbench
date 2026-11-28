import {describe,expect,it} from 'vitest';
import {QueryClient} from '@tanstack/react-query';
import type {TaggingStatus,TagRun} from '../../../../server/src/domain/tagging-contracts';
import {acceptOpenedBrowser,tagStatusKey,taggingConsentScope,taggingInputBlocker,verifyTagAccountsBeforeStart,taggingActionBlocker,summarizeTagRun,pendingManualNote} from './tagging-presentation';

const connected:TaggingStatus={modelReady:true,browser:{available:true,running:true,message:'窗口已连接'}};
const ready={status:connected,selectedCount:2,consent:true};

describe('打开专用窗口与后台刷新',()=>{
 it.each(['same','profile','owner','removed','failed'])('joins the existing account lookup once before submitting (%s)',async outcome=>{
  const client=new QueryClient({defaultOptions:{queries:{retry:false}}}),key=['rd1','tagging-accounts','scope'];
  const pace={mode:'interval',intervalSeconds:60} as const;
  const account={creatorId:'c',creatorName:'甲',accountId:'a',accountName:'账号甲',profileUrl:'https://www.xiaohongshu.com/user/profile/a'};
  const consent=taggingConsentScope(pace,['a'],[account]);
  client.setQueryData(key,[account]);
  expect(verifyTagAccountsBeforeStart(client,key,pace,['a'],consent)).toBe('');
  let finish!:()=>void,reads=0;
  const request=client.fetchQuery({queryKey:key,queryFn:()=>new Promise<(typeof account)[]>((resolve,reject)=>{
   reads++;
   finish=()=>{
    if(outcome==='failed')reject(new Error('读取失败'));
    else if(outcome==='removed')resolve([]);
    else if(outcome==='profile')resolve([{...account,profileUrl:account.profileUrl+'2'}]);
    else if(outcome==='owner')resolve([{...account,creatorId:'reassigned'}]);
    else resolve([{...account},{...account,accountId:'other'}]);
   };
  })}).catch(()=>undefined);
  const check=verifyTagAccountsBeforeStart(client,key,pace,['a'],consent);
  expect(check).toBeInstanceOf(Promise);
  finish();
  const issue=await check;await request;
  expect(reads).toBe(1);
  if(outcome==='same')expect(issue).toBe('');
  else expect(issue).toContain(outcome==='failed'?'未能核对':'所选账号或主页已变化');
  client.clear();
 });
 it.each(['disconnected','error'])('uses the open reply even when an older %s status request settles afterwards',async(kind)=>{
  const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
  const disconnected={...connected,browser:{available:true,running:false,message:'请打开登录窗口'}};
  client.setQueryData(tagStatusKey,disconnected);
  let finish!:()=>void;
  const pending=client.fetchQuery({queryKey:tagStatusKey,queryFn:()=>new Promise<TaggingStatus>((resolve,reject)=>{
   finish=()=>kind==='error'?reject(new Error('较早的请求失败')):resolve(disconnected);
  })}).catch(()=>undefined);
  await acceptOpenedBrowser(client,connected.browser);
  finish();await pending;
  expect(client.getQueryState(tagStatusKey)?.status).toBe('success');
  expect(client.getQueryData(tagStatusKey)).toEqual(connected);
  await expect(client.fetchQuery({queryKey:tagStatusKey,queryFn:async()=>{throw new Error('新请求失败');}})).rejects.toThrow('新请求失败');
  expect(client.getQueryState(tagStatusKey)?.status).toBe('error');
  await client.fetchQuery({queryKey:tagStatusKey,queryFn:async()=>disconnected});
  expect(client.getQueryData(tagStatusKey)).toEqual(disconnected);
  await client.fetchQuery({queryKey:tagStatusKey,queryFn:async()=>connected});
  expect(client.getQueryState(tagStatusKey)?.status).toBe('success');
  expect(client.getQueryData(tagStatusKey)).toEqual(connected);
  client.clear();
 });
 it('keeps valid cached inputs actionable during refetch while blocking actual errors and first loads',()=>{
  const accounts={data:[],isError:false,isFetching:true};
  const pace={data:{mode:'interval',intervalSeconds:60},isError:false,isFetching:true};
  expect(taggingInputBlocker(accounts,pace,false)).toBe('');
  expect(taggingInputBlocker({...accounts,isError:true},pace,false)).toContain('名单未能载入');
  expect(taggingInputBlocker(accounts,{...pace,isError:true},false)).toContain('设置未能载入');
  expect(taggingInputBlocker({...accounts,data:undefined},pace,false)).toContain('正在读取达人账号');
  expect(taggingInputBlocker(accounts,{...pace,data:undefined},false)).toContain('正在读取设置');
  expect(taggingInputBlocker(accounts,pace,true)).toContain('保存或取消');
 });
 it('ties consent to selected identities and settings, not query refresh or unrelated rows',()=>{
  const pace={mode:'interval',intervalSeconds:60} as const;
  const account={creatorId:'c',creatorName:'甲',accountId:'a',accountName:'账号甲',profileUrl:'https://www.xiaohongshu.com/user/profile/a'};
  const other={...account,creatorId:'d',accountId:'b'};
  const scope=taggingConsentScope(pace,['a'],[account]);
  expect(taggingConsentScope({...pace},['a'],[other,{...account}])).toBe(scope);
  for(const changed of [{...account,profileUrl:null},{...account,creatorId:'d'},{...account,accountName:'账号乙'}]){
   expect(taggingConsentScope(pace,['a'],[changed])).not.toBe(scope);
  }
  expect(taggingConsentScope(pace,['a'],[])).not.toBe(scope);
  expect(taggingConsentScope(pace,['b'],[account,other])).not.toBe(scope);
  expect(taggingConsentScope({...pace,intervalSeconds:90},['a'],[account])).not.toBe(scope);
 });
});

describe('tagging prerequisites and truthful results',()=>{
 it('blocks an installed but disconnected browser before either start or retry',()=>{
  expect(taggingActionBlocker({...ready,status:{...connected,browser:{...connected.browser,running:false}}})).toContain('打开登录窗口');
  expect(taggingActionBlocker({...ready,status:{...connected,browser:{...connected.browser,available:false,running:false}}})).toContain('浏览器暂不可用');
 });
 it('never uses previously cached readiness after a status request fails',()=>{
  expect(taggingActionBlocker({...ready,statusError:true})).toContain('连接状态');
  expect(taggingActionBlocker({...ready,status:undefined})).toContain('检查');
 });
 it('requires a model, explicit selected accounts, fresh consent and a writable project',()=>{
  expect(taggingActionBlocker({...ready,status:{...connected,modelReady:false}})).toContain('配置 AI');
  expect(taggingActionBlocker({...ready,selectedCount:0})).toContain('选择');
  expect(taggingActionBlocker({...ready,consent:false})).toContain('同意');
  expect(taggingActionBlocker({...ready,readonly:true})).toContain('只读');
  expect(taggingActionBlocker({...ready,operation:'opening'})).toContain('登录窗口');
  expect(taggingActionBlocker(ready)).toBe('');
 });
 it('counts completed failures separately from success, and zero reads never imply no posts',()=>{
  const run={status:'completed',items:[{status:'error',noteCount:0},{status:'ready',noteCount:5}]} as TagRun;
  expect(summarizeTagRun(run)).toEqual({ready:1,noted:0,failed:1,retryable:1,pending:0,cancelled:0,total:2,active:false,title:'处理结束 · 有账号未完成'});
 });
 it('keeps interrupted/cancelled work retryable without counting it as success',()=>{
  const run={status:'interrupted',items:[{status:'reading'},{status:'cancelled'},{status:'ready'}]} as TagRun;
  expect(summarizeTagRun(run)).toMatchObject({ready:1,failed:0,retryable:2,pending:1,cancelled:1,active:false,title:'任务已中断'});
  expect(summarizeTagRun({...run,status:'running'})).toMatchObject({active:true,title:'正在处理'});
 });
 it('finishes activity-only outcomes without presenting a new tag version or retry',()=>{
  const run={status:'completed',items:[{status:'noted',activity:'no_recent',noteCount:0,versionId:null}]} as TagRun;
  expect(summarizeTagRun(run)).toMatchObject({active:false,ready:0,noted:1,failed:0,pending:0,retryable:0,title:'本次处理完成'});
 });
 it('only enables the exact pending step for an active manual read',()=>{
  const run={status:'running',readSettings:{mode:'manual',intervalSeconds:60},nextNote:{requestId:'one',accountId:'a'},items:[{accountId:'a',accountName:'示例账号',status:'reading'}]} as TagRun;
  expect(pendingManualNote(run)).toEqual({requestId:'one',accountName:'示例账号'});
  expect(pendingManualNote({...run,nextNote:undefined})).toBeNull();
  expect(pendingManualNote({...run,nextNote:{requestId:'stale',accountId:'another'}})).toBeNull();
  expect(pendingManualNote({...run,readSettings:{mode:'interval',intervalSeconds:60}})).toBeNull();
  expect(pendingManualNote({...run,status:'cancelled'})).toBeNull();
  expect(pendingManualNote({...run,readSettings:undefined})).toBeNull();
 });
});
