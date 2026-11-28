import type {Db} from '../db/connection.js';
import type {AiWorkspaceDraft,SaveUiDraftInput,UiDraft} from '../domain/ui-draft-contracts.js';
import {err} from '../domain/errors.js';
import {nowIso} from '../domain/ids.js';
function validKey(key:string):asserts key is 'ai-workspace' {if(key!=='ai-workspace')throw err.validation('不支持此任务草稿');}
function validate(value:AiWorkspaceDraft):AiWorkspaceDraft {
 if(!value||typeof value!=='object'||Array.isArray(value))throw err.validation('草稿格式无效');
 const fields={chatText:10000,criteria:10000,runName:120,projectId:200,sourceQuestion:10000,conversationId:200} as const;
 const allowed=new Set([...Object.keys(fields),'creatorIds','sourceUnresolved','tab']);
 if(Object.keys(value).some(k=>!allowed.has(k)))throw err.validation('草稿含不支持的字段，请不要保存密钥或外发同意');
 for(const [key,max]of Object.entries(fields))if(typeof value[key as keyof typeof fields]!=='string'||value[key as keyof typeof fields].length>max)throw err.validation('草稿文字无效或过长');
 if(!Array.isArray(value.creatorIds)||value.creatorIds.length>100||value.creatorIds.some(v=>typeof v!=='string'||!v.trim()||v.length>200)||new Set(value.creatorIds).size!==value.creatorIds.length)throw err.validation('草稿名单最多100位且不能重复');
 if(!Array.isArray(value.sourceUnresolved)||value.sourceUnresolved.length>50||value.sourceUnresolved.some(v=>typeof v!=='string'||v.length>2000))throw err.validation('待核实条件无效');
 if(!['chat','tagging'].includes(value.tab))throw err.validation('草稿任务类型无效');
 // Canonical order makes retried saves independent of JSON object key order.
 return {chatText:value.chatText,criteria:value.criteria,runName:value.runName,creatorIds:value.creatorIds,projectId:value.projectId,sourceQuestion:value.sourceQuestion,sourceUnresolved:value.sourceUnresolved,conversationId:value.conversationId,tab:value.tab};
}
export function getUiDraft(db:Db,key:string):UiDraft {
 validKey(key);
 const row=db.prepare('SELECT value_json,version,updated_at FROM ui_drafts WHERE key=?').get(key) as {value_json:string;version:number;updated_at:string}|undefined;
 return {key,value:row?JSON.parse(row.value_json):null,version:row?.version??0,updatedAt:row?.updated_at??null};
}
export function saveUiDraft(db:Db,key:string,input:SaveUiDraftInput):UiDraft {
 validKey(key);
 if(!input||!Number.isInteger(input.version)||input.version<0)throw err.validation('草稿版本无效');
 const value=validate(input.value),json=JSON.stringify(value);
 return db.transaction(()=>{
  const old=getUiDraft(db,key);
  if(JSON.stringify(old.value)===json)return old;
  if(old.version!==input.version)throw err.conflict('草稿已在其他页面更新。当前输入已保留，请先核对另一页面，不会自动覆盖。');
  const version=old.version+1,updatedAt=nowIso();
  db.prepare('INSERT INTO ui_drafts(key,value_json,version,updated_at) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,version=excluded.version,updated_at=excluded.updated_at').run(key,json,version,updatedAt);
  return {key,value,version,updatedAt};
 })();
}
