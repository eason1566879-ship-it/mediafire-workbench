import type {Db} from '../db/connection.js';
import {err} from '../domain/errors.js';
import {newId,nowIso} from '../domain/ids.js';
import {command,requestHash} from './rd1-core.js';
import {identityResource} from './rd1-identity.js';
type Row=Record<string,any>;
type Pair={sourceId:string;targetId:string};
const profileFields:Record<string,string>={displayName:'display_name',type:'type',aliases:'aliases',tags:'tags',note:'note',source:'source',assetStatus:'asset_status'};
export function resolveResourceRedirect(db:Db,id:string){const visited=new Set<string>();let current=id;while(true){if(visited.has(current))throw err.state('合并重定向异常');visited.add(current);const row=db.prepare("SELECT new_id FROM merge_redirects WHERE old_id=? AND entity_type='creator'").get(current) as {new_id:string}|undefined;if(!row)return current;current=row.new_id;}}
export function previewResourceMerge(db:Db,input:Pair){
 if(input.sourceId===input.targetId)throw err.validation('请选择两个不同的达人档案');
 for(const id of [input.sourceId,input.targetId])if(resolveResourceRedirect(db,id)!==id)throw err.state('该档案已合并，请打开合并后的主档案');
 const source=identityResource(db,input.sourceId),target=identityResource(db,input.targetId);
 if(source.archived||target.archived)throw err.state('请先恢复已归档档案，再核对合并');
 const rawSource=db.prepare('SELECT * FROM creators WHERE id=?').get(source.id) as Row,rawTarget=db.prepare('SELECT * FROM creators WHERE id=?').get(target.id) as Row;
 const fields:{field:string;source:unknown;target:unknown}[]=[];
 for(const [field,col]of Object.entries(profileFields))if(rawSource[col]!==rawTarget[col])fields.push({field,source:rawSource[col],target:rawTarget[col]});
 const relationSql='SELECT r.*,c.name contact_name,o.name organization_name FROM relationships r LEFT JOIN contacts c ON c.id=r.contact_id LEFT JOIN organizations o ON o.id=r.organization_id WHERE r.creator_id=? ORDER BY r.id';
 const relationships={source:db.prepare(relationSql).all(source.id),target:db.prepare(relationSql).all(target.id)};
 const projectRefs=db.prepare('SELECT o.*,p.name project_name FROM opportunities o JOIN projects p ON p.id=o.project_id WHERE creator_id IN (?,?) ORDER BY o.id').all(source.id,target.id) as Row[];
 const cooperationRows=db.prepare('SELECT c.* FROM cooperations c JOIN opportunities o ON o.id=c.opportunity_id WHERE o.creator_id IN (?,?) ORDER BY c.opportunity_id,c.sequence,c.id').all(source.id,target.id) as Row[];
 const sequenceMap:{cooperationId:string;projectId:string;sourceOpportunityId:string;targetOpportunityId:string;oldSequence:number;newSequence:number}[]=[];
 const customValues=db.prepare('SELECT v.*,d.entity_type,d.display_name FROM custom_field_values v JOIN custom_field_definitions d ON d.id=v.field_id WHERE v.entity_id IN (?,?) OR v.entity_id IN(SELECT id FROM opportunities WHERE creator_id IN(?,?)) ORDER BY v.id').all(source.id,target.id,source.id,target.id) as Row[];
 function customConflicts(sourceEntity:string,targetEntity:string){for(const value of customValues.filter(v=>v.entity_id===sourceEntity)){const existing=customValues.find(v=>v.entity_id===targetEntity&&v.field_id===value.field_id);if(existing)fields.push({field:'custom:'+value.id,source:value,target:existing});}}
 customConflicts(source.id,target.id);
 for(const opp of projectRefs.filter(o=>o.creator_id===source.id)){
  const dest=projectRefs.find(o=>o.creator_id===target.id&&o.project_id===opp.project_id);if(!dest)continue;
  for(const field of ['note','primary_contact_id'])if(opp[field]!==dest[field])fields.push({field:`opportunity:${opp.id}:${field}`,source:opp[field],target:dest[field]});
  customConflicts(opp.id,dest.id);
  let seq=Math.max(0,...cooperationRows.filter(c=>c.opportunity_id===dest.id).map(c=>c.sequence));
  for(const c of cooperationRows.filter(c=>c.opportunity_id===opp.id))sequenceMap.push({cooperationId:c.id,projectId:opp.project_id,sourceOpportunityId:opp.id,targetOpportunityId:dest.id,oldSequence:c.sequence,newSequence:++seq});
 }
 const previewHash=requestHash({source:rawSource,target:rawTarget,accounts:[...source.accounts,...target.accounts],relationships,projectRefs,cooperationRows,customValues});
 return {source,target,sourceVersion:source.version,targetVersion:target.version,fields,relationships,projectRefs,sequenceMap,previewHash,warnings:['此操作将保留两边所有独立合作、历史及快照；同项目的合作序号会按预览续编。','合并前创建完整备份；整体恢复备份会撤销备份之后的其他修改。']};
}
export interface MergeResourceInput extends Pair {sourceVersion:number;targetVersion:number;previewHash:string;fieldChoices:Record<string,'source'|'target'>;idempotencyKey:string}
export function mergeResources(db:Db,input:MergeResourceInput,backup:()=>{id:string}){
 return command(db,input.idempotencyKey,{action:'mergeResource',...input},()=>{
  const preview=previewResourceMerge(db,input);
  if(input.sourceVersion!==preview.sourceVersion||input.targetVersion!==preview.targetVersion||input.previewHash!==preview.previewHash)throw err.state('资料或项目引用已变化，请重新预览合并');
  for(const field of preview.fields)if(!['source','target'].includes(input.fieldChoices?.[field.field]))throw err.validation('请逐项选择保留哪一侧的值',{field:field.field});
  const safety=backup();if(!safety?.id)throw err.state('完整备份未成功，不能合并');
  const stamp=nowIso(),auditId=newId('merge');
  for(const [field,col]of Object.entries(profileFields))if(input.fieldChoices[field]==='source')db.prepare(`UPDATE creators SET ${col}=(SELECT ${col} FROM creators WHERE id=?) WHERE id=?`).run(input.sourceId,input.targetId);
  for(const table of ['platform_accounts','relationships','interactions','reference_quotes','resource_facts'])db.prepare(`UPDATE ${table} SET creator_id=? WHERE creator_id=?`).run(input.targetId,input.sourceId);
  const sheetSnapshots = db.prepare(`
    SELECT id, rows_json, changes_json FROM project_sheet_sources s
    WHERE EXISTS (SELECT 1 FROM json_each(s.rows_json) r WHERE json_extract(r.value,'$.creatorId')=?)
       OR EXISTS (SELECT 1 FROM json_each(s.changes_json) c WHERE json_extract(c.value,'$.creatorId')=?)
  `).all(input.sourceId,input.sourceId) as {id:string;rows_json:string;changes_json:string}[];
  const updateSheet = db.prepare('UPDATE project_sheet_sources SET rows_json=?,changes_json=?,version=version+1 WHERE id=?');
  const reassign = (json:string) => JSON.stringify((JSON.parse(json) as {creatorId?:string}[]).map(row =>
    row.creatorId === input.sourceId ? {...row, creatorId:input.targetId} : row));
  for (const sheet of sheetSnapshots) updateSheet.run(reassign(sheet.rows_json), reassign(sheet.changes_json), sheet.id);
  function moveCustom(from:string,to:string){
   const values=db.prepare('SELECT * FROM custom_field_values WHERE entity_id=?').all(from) as Row[];
   for(const value of values){const target=db.prepare('SELECT * FROM custom_field_values WHERE entity_id=? AND field_id=?').get(to,value.field_id) as Row|undefined;
    if(target){if(input.fieldChoices['custom:'+value.id]==='source'){db.prepare('DELETE FROM custom_field_values WHERE id=?').run(target.id);db.prepare('UPDATE custom_field_values SET entity_id=? WHERE id=?').run(to,value.id);}else db.prepare('DELETE FROM custom_field_values WHERE id=?').run(value.id);}
    else db.prepare('UPDATE custom_field_values SET entity_id=? WHERE id=?').run(to,value.id);
   }
  }
  moveCustom(input.sourceId,input.targetId);
  for(const opp of preview.projectRefs.filter(o=>o.creator_id===input.sourceId)){
   const dest=preview.projectRefs.find(o=>o.creator_id===input.targetId&&o.project_id===opp.project_id);
   if(!dest){db.prepare('UPDATE opportunities SET creator_id=?,updated_at=? WHERE id=?').run(input.targetId,stamp,opp.id);continue;}
   for(const field of ['note','primary_contact_id'])if(input.fieldChoices[`opportunity:${opp.id}:${field}`]==='source')db.prepare(`UPDATE opportunities SET ${field}=? WHERE id=?`).run(opp[field],dest.id);
   for(const map of preview.sequenceMap.filter(m=>m.sourceOpportunityId===opp.id))db.prepare('UPDATE cooperations SET opportunity_id=?,sequence=?,version=version+1,updated_at=? WHERE id=?').run(dest.id,map.newSequence,stamp,map.cooperationId);
   for(const table of ['deliverables','quote_revisions','interactions','next_actions','submission_items','confirmations'])db.prepare(`UPDATE ${table} SET opportunity_id=? WHERE opportunity_id=?`).run(dest.id,opp.id);
   moveCustom(opp.id,dest.id);
   db.prepare('DELETE FROM opportunities WHERE id=?').run(opp.id);
   db.prepare('INSERT INTO merge_redirects(old_id,new_id,entity_type,merge_id,created_at) VALUES(?,?,?,?,?)').run(opp.id,dest.id,'opportunity',auditId,stamp);
  }
  for(const projectId of new Set(preview.projectRefs.map(o=>o.project_id)))db.prepare("UPDATE projects SET updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','+0.001 seconds') WHERE id=?").run(projectId);
  db.prepare('UPDATE creators SET archived=1,version=version+1,updated_at=? WHERE id=?').run(stamp,input.sourceId);
  db.prepare('UPDATE creators SET version=version+1,updated_at=? WHERE id=?').run(stamp,input.targetId);
  db.prepare('INSERT INTO merge_redirects(old_id,new_id,entity_type,merge_id,created_at) VALUES(?,?,?,?,?)').run(input.sourceId,input.targetId,'creator',auditId,stamp);
  db.prepare('INSERT INTO merge_audit(id,source_creator_id,target_creator_id,conflict_choices,created_at) VALUES(?,?,?,?,?)').run(auditId,input.sourceId,input.targetId,JSON.stringify(input.fieldChoices),stamp);
  db.prepare('INSERT INTO rd1_audit(id,entity_type,entity_id,action,snapshot,created_at) VALUES(?,?,?,?,?,?)').run(auditId,'creator',input.sourceId,'merge',JSON.stringify({preview,choices:input.fieldChoices,safetyBackup:safety.id}),stamp);
  if((db.pragma('foreign_key_check') as unknown[]).length)throw err.state('合并关系校验失败，已回滚');
  return {targetId:input.targetId,sourceId:input.sourceId,sequenceMap:preview.sequenceMap,safetyBackup:safety.id};
 });
}
