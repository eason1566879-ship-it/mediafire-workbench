import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import type {Db} from '../db/connection.js';
import type {TagNextNote,TagReadSettings} from '../domain/tagging-contracts.js';
import {err} from '../domain/errors.js';

const preferenceKey='tagging-read-settings';
const defaults:TagReadSettings={mode:'interval',intervalSeconds:60};

function validate(input:unknown):TagReadSettings {
 if(!input||typeof input!=='object'||Array.isArray(input))throw err.validation('请选择读取方式和间隔');
 const {mode,intervalSeconds}=input as Partial<TagReadSettings>;
 if(mode!=='interval'&&mode!=='manual')throw err.validation('读取方式无效');
 if(typeof intervalSeconds!=='number'||!Number.isInteger(intervalSeconds)||intervalSeconds<3||intervalSeconds>3600)throw err.validation('读取间隔须为 3 到 3600 秒之间的整数');
 return {mode,intervalSeconds};
}

export function getTagReadSettings(db:Db,expected?:TagReadSettings):TagReadSettings {
 const row=db.prepare('SELECT value_json FROM ui_drafts WHERE key=?').pluck().get(preferenceKey) as string|undefined;
 const settings=row===undefined?{...defaults}:validate(JSON.parse(row));
 if(expected!==undefined){
  const shown=validate(expected);
  if(shown.mode!==settings.mode||shown.intervalSeconds!==settings.intervalSeconds)
   throw err.conflict('读取设置已在另一窗口更改，请刷新并重新确认。');
 }
 return settings;
}

export function saveTagReadSettings(db:Db,input:unknown):TagReadSettings {
 const settings=validate(input);
 const json=JSON.stringify(settings);
 db.prepare(`INSERT INTO ui_drafts(key,value_json,version,updated_at) VALUES(?,?,1,?)
 ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,version=ui_drafts.version+1,updated_at=excluded.updated_at
 WHERE ui_drafts.value_json<>excluded.value_json`).run(preferenceKey,json,new Date().toISOString());
 return settings;
}

interface ReadSession {
 controller:AbortController;
 pending?:TagNextNote & {proceed:()=>void};
}
const sessions=new Map<string,ReadSession>();
// The dedicated browser is shared. Back-to-back interval runs also observe the last navigation.
let lastDetailAt:number|undefined;

export function getNextTagNote(id:string):TagNextNote|undefined {
 const pending=sessions.get(id)?.pending;
 return pending&&{requestId:pending.requestId,accountId:pending.accountId};
}

export function allowNextTagNote(id:string,requestId:unknown) {
 const state=sessions.get(id),pending=state?.pending;
 if(!state||!pending||pending.requestId!==requestId)throw err.state('当前没有这条待打开的笔记，请刷新任务。');
 state.pending=undefined;
 pending.proceed();
 return {accepted:true};
}

export function abortTagReadSession(id:string){sessions.get(id)?.controller.abort();}

export function createTagReadSession(id:string,settings:TagReadSettings) {
 if(sessions.has(id))throw err.state('该打标任务正在读取');
 const state:ReadSession={controller:new AbortController()};
 const {signal}=state.controller;
 sessions.set(id,state);
 let first=true;
 return {signal,
  async beforeDetail(accountId:string){
   signal.throwIfAborted();
   if(settings.mode==='manual'&&!first){
    await new Promise<void>((resolve,reject)=>{
     const abort=()=>{state.pending=undefined;reject(signal.reason);};
     signal.addEventListener('abort',abort,{once:true});
     state.pending={requestId:randomUUID(),accountId,proceed:()=>{signal.removeEventListener('abort',abort);resolve();}};
    });
   }
   if(settings.mode==='interval'){
    while(lastDetailAt!==undefined){
     const remaining=settings.intervalSeconds*1000-(performance.now()-lastDetailAt);
     if(remaining<=0)break;
     await delay(Math.ceil(remaining),undefined,{signal});
    }
   }
   signal.throwIfAborted();
   first=false;
   lastDetailAt=performance.now();
  },
  close(){
   state.controller.abort();
   if(sessions.get(id)===state)sessions.delete(id);
  },
 };
}
