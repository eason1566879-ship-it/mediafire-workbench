import {it,expect} from 'vitest';
import {freshTestDb} from './helpers.js';
import {saveResource} from '../src/services/rd1-identity.js';
import {createProject,addCandidates,addDeliverable,recordFollowup,getCooperation} from '../src/services/rd1-projects.js';
import {previewResourceMerge,mergeResources} from '../src/services/rd1-merge.js';
import {saveBatch,lockBatch} from '../src/services/rd1-commerce.js';
function fixture(){const f=freshTestDb(),a=saveResource(f.db,{displayName:'源达人',idempotencyKey:'a'}),b=saveResource(f.db,{displayName:'主达人',idempotencyKey:'b'}),p=createProject(f.db,{name:'合并验收',idempotencyKey:'p'}),coops=addCandidates(f.db,p.id,{creatorIds:[a.id,b.id],idempotencyKey:'c'});return {...f,a,b,p,coops};}
it('merges same-project candidates retaining two cooperation IDs, todo actions and immutable snapshots',()=>{const f=fixture();try{
 const {db,a,b,coops}=f;for(const c of coops){addDeliverable(db,c.id,{contentType:'video',quantity:1,version:c.version,idempotencyKey:c.id+'d'});recordFollowup(db,c.id,{summary:'独立跟进',occurredAt:'2026-10-20',actionDecision:'replace',nextAction:{text:'独立待办',dueAt:'2026-10-30'},version:getCooperation(db,c.id).version,idempotencyKey:c.id+'f'});}
 const batch=saveBatch(db,{projectId:f.p.id,name:'合并前提报',items:coops.map(c=>({cooperationId:c.id,deliverableIds:getCooperation(db,c.id).deliverables.map(d=>d.id),clientPriceCents:320000,clientTaxBasis:'inclusive'})),idempotencyKey:'batch'});
 lockBatch(db,batch.id,{version:batch.version,idempotencyKey:'lock'});const snapshots=db.prepare('SELECT id,snapshot FROM submission_items ORDER BY id').all();
 const sheetRows=JSON.stringify([{creatorId:a.id,values:{'原值':a.id}}]);
 db.prepare(`INSERT INTO project_sheet_sources(id,project_id,url,sheet_id,sheet_title,headers_json,mapping_json,rows_json,changes_json,synced_at,version) VALUES ('ps',?,'test','tab','Sheet1','[]','{}',?,?,'2026-10-20',1)`).run(f.p.id,sheetRows,sheetRows);
 const preview=previewResourceMerge(db,{sourceId:a.id,targetId:b.id});expect(preview.sequenceMap).toHaveLength(1);expect(preview.sequenceMap[0].newSequence).toBe(2);
 let backups=0;const input={sourceId:a.id,targetId:b.id,sourceVersion:a.version,targetVersion:b.version,previewHash:preview.previewHash,fieldChoices:Object.fromEntries(preview.fields.map(x=>[x.field,'target' as const])),idempotencyKey:'merge'};
 const result=mergeResources(db,input,()=>{backups++;return {id:'verified.zip'};});expect(result.targetId).toBe(b.id);expect(backups).toBe(1);expect(mergeResources(db,input,()=>{throw Error('must not backup twice');})).toEqual(result);
 expect(db.prepare('SELECT COUNT(*) n FROM opportunities').get()).toEqual({n:1});expect(db.prepare('SELECT COUNT(*) n FROM next_actions WHERE status=?').get('todo')).toEqual({n:2});for(const c of coops)expect(getCooperation(db,c.id).creatorId).toBe(b.id);expect(db.pragma('foreign_key_check')).toEqual([]);
 const updatedSheet=db.prepare('SELECT rows_json,changes_json,version FROM project_sheet_sources WHERE id=?').get('ps');
 const updatedRows=JSON.stringify([{creatorId:b.id,values:{'原值':a.id}}]);
 expect(updatedSheet).toEqual({rows_json:updatedRows,changes_json:updatedRows,version:2});
 expect(db.prepare('SELECT id,snapshot FROM submission_items ORDER BY id').all()).toEqual(snapshots);
}finally{f.cleanup();}});
it('blocks stale graph, backup failures and rolls back every move on audit failure',()=>{const f=fixture();try{
 const {db,a,b}=f;let preview=previewResourceMerge(db,{sourceId:a.id,targetId:b.id});let input={sourceId:a.id,targetId:b.id,sourceVersion:a.version,targetVersion:b.version,previewHash:preview.previewHash,fieldChoices:Object.fromEntries(preview.fields.map(x=>[x.field,'target' as const])),idempotencyKey:'merge'};
 const before=db.serialize();expect(()=>mergeResources(db,input,()=>{throw Error('backup failure');})).toThrow('backup failure');expect(db.serialize()).toEqual(before);
 db.exec("CREATE TRIGGER refuse_merge BEFORE INSERT ON merge_audit BEGIN SELECT RAISE(ABORT,'audit failure'); END");const prior=db.serialize();expect(()=>mergeResources(db,input,()=>({id:'safety.zip'}))).toThrow('audit failure');expect(db.serialize()).toEqual(prior);
 db.exec('DROP TRIGGER refuse_merge');db.prepare('UPDATE cooperations SET version=version+1 WHERE id=?').run(f.coops[0].id);expect(()=>mergeResources(db,input,()=>({id:'safety.zip'}))).toThrow(/已变化/);
}finally{f.cleanup();}});
