import {createHash} from 'node:crypto';
import type {Db} from '../db/connection.js';
import {err} from '../domain/errors.js';
import {nowIso} from '../domain/ids.js';
import type {CommunicationStatus} from '../domain/types.js';

export function readJson<T>(value: string|null|undefined, fallback:T):T {
 if(!value) return fallback;
 try{return JSON.parse(value) as T;}catch{return fallback;}
}
export function requireText(value:unknown,label:string):string {
 if(typeof value!=='string'||!value.trim())throw err.validation(label+'必填');
 return value.trim();
}
export function localDay(date=new Date()):string {
 return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}
function stable(value:unknown):unknown {
 if(Array.isArray(value))return value.map(stable);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,stable(v)]));
 return value;
}
export function requestHash(value:unknown):string {return createHash('sha256').update(JSON.stringify(stable(value))??'null').digest('hex');}
/** Receipt, writes, and failure rollback share one SQLite transaction. */
export function command<T>(db:Db,key:string,payload:unknown,fn:()=>T):T {
 requireText(key,'请求标识');
 if(key.length>200)throw err.validation('请求标识过长');
 const hash=requestHash(payload);
 return db.transaction(()=>{
   const old=db.prepare('SELECT request_hash,result_json FROM rd1_receipts WHERE key=?').get(key) as {request_hash:string;result_json:string}|undefined;
   if(old){if(old.request_hash!==hash)throw err.state('相同请求标识不能用于不同内容');return JSON.parse(old.result_json) as T;}
   const result=fn();
   if(result instanceof Promise)throw err.state('事务内不能等待外部操作');
   db.prepare('INSERT INTO rd1_receipts(key,request_hash,result_json,created_at) VALUES(?,?,?,?)').run(key,hash,JSON.stringify(result??null),nowIso());
   return result;
 }).immediate();
}
export interface CooperationRow {
 id:string;opportunity_id:string;project_id:string;creator_id:string;sequence:number;title:string;
 communication_status:CommunicationStatus;primary_contact_id:string|null;archived:number;version:number;created_at:string;updated_at:string;
}
export function assertWritableCooperation(db:Db,id:string,version?:number):CooperationRow {
 const row=db.prepare('SELECT c.*,o.project_id,o.creator_id,p.status AS project_status FROM cooperations c JOIN opportunities o ON o.id=c.opportunity_id JOIN projects p ON p.id=o.project_id WHERE c.id=?').get(id) as (CooperationRow&{project_status:string})|undefined;
 if(!row)throw err.notFound('本次合作不存在');
 if(row.archived||row.project_status==='archived')throw err.state('已归档，当前只读');
 if(version!==undefined&&row.version!==version)throw err.state('内容已更新，请刷新后重新确认');
 return row;
}
export function touchCooperation(db:Db,id:string):number {
 db.prepare('UPDATE cooperations SET version=version+1,updated_at=? WHERE id=?').run(nowIso(),id);
 const project=db.prepare('SELECT p.id,p.updated_at FROM projects p JOIN opportunities o ON o.project_id=p.id JOIN cooperations c ON c.opportunity_id=o.id WHERE c.id=?').get(id) as {id:string;updated_at:string}|undefined;
 if(project){const stamp=new Date(Math.max(Date.now(),Date.parse(project.updated_at)+1)).toISOString();db.prepare('UPDATE projects SET updated_at=? WHERE id=?').run(stamp,project.id);}
 return (db.prepare('SELECT version FROM cooperations WHERE id=?').get(id) as {version:number}).version;
}
