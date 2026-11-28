import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {freshTestDb} from './helpers.js';
import {saveResource} from '../src/services/rd1-identity.js';
import {previewResourceMerge,mergeResources} from '../src/services/rd1-merge.js';
import {createAnalysisRun,executeAnalysisRun,getAnalysisRun,saveEvidence,listEvidence,listAnalysisRuns} from '../src/services/ai-creator-analysis.js';
import {createConversation,sendLibraryMessage} from '../src/services/ai-library-chat.js';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createWorkspaceBackup,restoreWorkspace,workspacePaths} from '../src/services/rd1-storage.js';

let f:ReturnType<typeof freshTestDb>;
beforeEach(()=>{f=freshTestDb();});
afterEach(()=>{f.cleanup();});
function merge(sourceId:string,targetId:string){
 const p=previewResourceMerge(f.db,{sourceId,targetId});
 mergeResources(f.db,{sourceId,targetId,sourceVersion:p.sourceVersion,targetVersion:p.targetVersion,previewHash:p.previewHash,fieldChoices:Object.fromEntries(p.fields.map(x=>[x.field,'target' as const])),idempotencyKey:'merge'},()=>({id:'isolated-review-backup'}));
}

it('keeps manual evidence and analysis history reachable under the canonical merged creator',async()=>{
 const a=saveResource(f.db,{displayName:'review source',idempotencyKey:'source'}),b=saveResource(f.db,{displayName:'review target',idempotencyKey:'target'});
 const evidence=saveEvidence(f.db,{creatorId:a.id,url:'',title:'本人自述',text:'去年我去加拿大旅行了两周。',idempotencyKey:'evidence'});
 const run=createAnalysisRun(f.db,{name:'before merge',creatorIds:[a.id],criteria:['加拿大旅行'],consent:true,idempotencyKey:'run'});
 await executeAnalysisRun(f.db,run.id,{callJson:async()=>({results:[{criterion:'加拿大旅行',verdict:'match',reason:'自述',evidence:[{id:evidence.id,quote:evidence.text}]}]})});
 const snapshot=getAnalysisRun(f.db,run.id).items![0].evidence;
 merge(a.id,b.id);
 expect(listEvidence(f.db,b.id).map(e=>e.id)).toContain(evidence.id);
 expect(listAnalysisRuns(f.db,{creatorId:b.id}).map(r=>r.id)).toContain(run.id);
 expect(getAnalysisRun(f.db,run.id).items![0].evidence).toEqual(snapshot);
 const next=createAnalysisRun(f.db,{name:'after merge',creatorIds:[b.id],criteria:['加拿大旅行'],consent:true,idempotencyKey:'next'});
 const call=vi.fn(async()=>({results:[]}));
 await executeAnalysisRun(f.db,next.id,{callJson:call});
 expect(call).toHaveBeenCalledOnce();
});

it('never lets the model inject source scope or a page limit into full-library execution',async()=>{
 for(let i=0;i<33;i++)saveResource(f.db,{displayName:`fixture ${i}`,idempotencyKey:`creator ${i}`});
 const chat=createConversation(f.db,{idempotencyKey:'chat'});
 const result=await sendLibraryMessage(f.db,chat.id,{text:'全部达人',consent:true,idempotencyKey:'ask'},{callJson:async()=>({dataset:'creators',creatorId:'fabricated',sourceId:'fabricated',page:3,pageSize:1,filters:[],explanation:'全部达人',unresolved:[]})});
 expect(result.messages!.at(-1)!.result!.total).toBe(33);
 expect(result.messages!.at(-1)!.plan!.query).toMatchObject({page:1,pageSize:30});
 expect(result.messages!.at(-1)!.plan!.query.creatorId).toBeUndefined();
});

it('makes restored in-flight analysis tasks recoverable without requiring an extra restart',async()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'ai-runtime-review-'));
 vi.stubEnv('CREATORDESK_DATA_DIR',dir);vi.resetModules();
 const config=await import('../src/config.js');
 expect(path.resolve(config.DATA_DIR)).toBe(path.resolve(dir));
 const runtime=await import('../src/db/runtime.js');
 try{
  const db=runtime.getFormalDb(),creator=saveResource(db,{displayName:'restore review',idempotencyKey:'creator'});
  const run=createAnalysisRun(db,{name:'in-flight backup',creatorIds:[creator.id],criteria:['户外运动'],consent:true,idempotencyKey:'run'});
  db.prepare("UPDATE ai_analysis_runs SET status='running' WHERE id=?").run(run.id);
  db.prepare("UPDATE ai_creator_analyses SET status='running' WHERE run_id=?").run(run.id);
  const paths=workspacePaths(dir),backup=createWorkspaceBackup(db,paths,'review');
  restoreWorkspace(db,paths,backup.id,{close:runtime.closeFormalDb,reopen:runtime.reopenFormalDbAfterRestore});
  const restored=getAnalysisRun(runtime.getFormalDb(),run.id);
  expect(restored.status).toBe('cancelled');
  expect(restored.items![0].status).toBe('cancelled');
 }finally{runtime.closeFormalDb();vi.unstubAllEnvs();vi.resetModules();if(!path.resolve(dir).startsWith(path.resolve(tmpdir())+path.sep))throw Error('unsafe review cleanup');rmSync(dir,{recursive:true,force:true});}
});
