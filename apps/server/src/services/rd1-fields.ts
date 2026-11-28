import type {Db} from '../db/connection.js';
import {err} from '../domain/errors.js';
import {nowIso} from '../domain/ids.js';
import {command,requestHash} from './rd1-core.js';
import {listDefinitions,listFieldValues,setFieldValue,type CustomFieldEntity} from './custom-field-service.js';
function target(db:Db,type:CustomFieldEntity,id:string){
 if(type==='creator')return db.prepare('SELECT id,archived,version FROM creators WHERE id=?').get(id) as {id:string;archived:number;version:number}|undefined;
 if(type==='account')return db.prepare('SELECT a.id,c.archived,c.version FROM platform_accounts a JOIN creators c ON c.id=a.creator_id WHERE a.id=?').get(id) as {id:string;archived:number;version:number}|undefined;
 if(type==='opportunity')return db.prepare("SELECT o.id,p.status='archived' archived,p.updated_at version FROM opportunities o JOIN projects p ON p.id=o.project_id WHERE o.id=?").get(id) as {id:string;archived:number;version:string}|undefined;
 throw err.validation('字段对象类型无效');
}
export function getEntityFields(db:Db,type:CustomFieldEntity,id:string){
 const record=target(db,type,id);if(!record)throw err.notFound('字段对应档案不存在');
 const definitions=listDefinitions(db,type),values=listFieldValues(db,type,id);
 return {readonly:!!record.archived,version:requestHash({record,definitions,values}),fields:definitions.map(def=>({...def,value:values.find(v=>v.fieldId===def.id)?.value??null}))};
}
export function saveEntityFields(db:Db,type:CustomFieldEntity,id:string,input:{version:string;values:{fieldId:string;value:unknown}[];idempotencyKey:string}){
 return command(db,input.idempotencyKey,{action:'saveFields',type,id,...input},()=>{
  const current=getEntityFields(db,type,id);if(current.readonly)throw err.state('已归档，补充字段只读');if(current.version!==input.version)throw err.conflict('字段或档案已更新，请重新读取后核对');
  if(!Array.isArray(input.values)||new Set(input.values.map(v=>v.fieldId)).size!==input.values.length)throw err.validation('字段列表无效');
  for(const item of input.values){if(!current.fields.some(f=>f.id===item.fieldId&&f.active))throw err.validation('字段不属于当前对象或已停用');setFieldValue(db,{...item,entityId:id});}
  if(type==='creator')db.prepare('UPDATE creators SET version=version+1,updated_at=? WHERE id=?').run(nowIso(),id);
  if(type==='account')db.prepare('UPDATE creators SET version=version+1,updated_at=? WHERE id=(SELECT creator_id FROM platform_accounts WHERE id=?)').run(nowIso(),id);
  if(type==='opportunity'){const p=db.prepare('SELECT p.id,p.updated_at FROM projects p JOIN opportunities o ON o.project_id=p.id WHERE o.id=?').get(id) as {id:string;updated_at:string};db.prepare('UPDATE projects SET updated_at=? WHERE id=?').run(new Date(Math.max(Date.now(),Date.parse(p.updated_at)+1)).toISOString(),p.id);}
  return getEntityFields(db,type,id);
 });
}
