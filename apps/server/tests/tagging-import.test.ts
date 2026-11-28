import {afterEach,beforeEach,expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {freshTestDb} from './helpers.js';
import {createImportJob,configureImportJob,previewImportJob,commitImportJob} from '../src/services/rd1-import.js';
import {createProject} from '../src/services/rd1-projects.js';
let env:ReturnType<typeof freshTestDb>;
beforeEach(()=>{env=freshTestDb();});afterEach(()=>env.cleanup());
const key=()=>randomUUID();
async function run(csv:string,projectId?:string,purpose:'creator'|'candidate'|'submission'=projectId?'candidate':'creator'){
 const j=await createImportJob(env.db,{fileName:'synthetic.csv',buffer:Buffer.from(csv)});
 configureImportJob(env.db,{id:j.id,configVersion:j.configVersion,configs:[{sheet:'CSV',purpose,projectId,headerRow:1,mapping:{name:'displayName',id:'platformUserId'},platform:'xiaohongshu',namespace:'user_id'}]});
 const p=previewImportJob(env.db,{id:j.id});
 return {j,p,commit:()=>commitImportJob(env.db,{id:j.id,configVersion:p.configVersion,previewVersion:p.previewVersion,selectedRowKeys:p.rows.filter(r=>r.state==='ready').map(r=>r.rowKey),idempotencyKey:key()})};
}
it('records unique creator intake before any row is written and keeps project candidates unsubmitted',async()=>{
 const p=createProject(env.db,{name:'Synthetic A',idempotencyKey:key()});
 const first=(await run('name,id\nA,a\nA,a\nB,b',p.id)).commit();
 expect(first.creatorSummary).toEqual({total:2,newCount:2,existingCount:0});
 expect(first.rowResults.map(r=>r.isNewCreator)).toEqual([true,true,true]);
 expect(env.db.prepare('SELECT COUNT(*) n FROM import_creator_memberships').get()).toEqual({n:2});
 const second=(await run('name,id\nA,a\nC,c',p.id)).commit();
 expect(second.creatorSummary).toEqual({total:2,newCount:1,existingCount:1});
 expect(env.db.prepare('SELECT COUNT(*) n FROM opportunities').get()).toEqual({n:3});
 expect(env.db.prepare('SELECT COUNT(*) n FROM submission_batches').get()).toEqual({n:0});
});
it('can import the same source into another project without changing source purpose or resource values',async()=>{
 const csv='name,id\nA,a';const p=createProject(env.db,{name:'Synthetic B',idempotencyKey:key()});
 const first=(await run(csv,undefined,'submission')).commit();
 const before=env.db.prepare('SELECT * FROM rd1_source_rows').all();
 const resourceBefore=env.db.prepare('SELECT * FROM creators').all();
 const second=await run(csv,p.id);
 expect(second.p.rows[0].state).toBe('ready');
 const receipt=second.commit();
 expect(receipt.creatorSummary).toEqual({total:1,newCount:0,existingCount:1});
 expect(receipt.entities.creators).toBe(0);
 expect(env.db.prepare('SELECT * FROM rd1_source_rows').all()).toEqual(before);
 expect(env.db.prepare('SELECT * FROM creators').all()).toEqual(resourceBefore);
 expect(env.db.prepare('SELECT COUNT(*) n FROM resource_facts').get()).toEqual({n:1});
 expect(receipt.rowResults[0].creatorId).toBe(first.rowResults[0].creatorId);
 const third=(await run(csv,p.id)).commit();
 expect(third.creatorSummary?.existingCount).toBe(1);
 expect(env.db.prepare('SELECT COUNT(*) n FROM opportunities').get()).toEqual({n:1});
});
