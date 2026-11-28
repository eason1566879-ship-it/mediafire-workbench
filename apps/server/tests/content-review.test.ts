import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {freshTestDb} from './helpers.js';
import {createCreator} from '../src/services/creator-service.js';
import {reviewAccounts,createReviewTask,getReviewTask,listReviewTasks,addReviewNote,beginReviewAnalysis,executeReviewAnalysis,cancelReviewTask,interruptContentReviews,hasActiveContentReview,reviewWindow} from '../src/services/content-review.js';
let f:ReturnType<typeof freshTestDb>;
beforeEach(()=>{f=freshTestDb();});afterEach(()=>{vi.restoreAllMocks();f.cleanup();});
function setup(){
 const c=createCreator(f.db,{displayName:'合成账号测试',accounts:[{platform:'xiaohongshu',nickname:'A',profileUrl:'https://www.xiaohongshu.com/user/profile/abc123'},{platform:'xiaohongshu',nickname:'B',profileUrl:'https://www.xiaohongshu.com/user/profile/def456'}]});
 const choices=reviewAccounts(f.db,[c.id]);const input={name:'逐篇测试',accountIds:[choices[0].accountId],criteria:['健身内容'],idempotencyKey:'note-task'};
 return {c,choices,input,task:createReviewTask(f.db,input,new Date('2026-10-29T02:00:00Z'))};
}
function add(task:ReturnType<typeof getReviewTask>,suffix='123'){return addReviewNote(f.db,task.id,{version:task.version,accountId:task.accounts[0].accountId,url:'https://www.xiaohongshu.com/explore/'+suffix,publishedAt:'2026-10-20',title:'合成笔记',text:'今天我做了力量训练。',mediaType:'video',evidenceKind:'transcript'});}
it('freezes exact account URL and a Shanghai 30-day calendar window, with idempotent creation',()=>{
 const {task,choices,input}=setup();expect(choices).toHaveLength(2);expect(task.accounts).toHaveLength(1);expect(task.accounts[0].accountId).toBe(choices[0].accountId);expect(task.windowStart).toBe('2026-09-30');expect(task.windowEnd).toBe('2026-10-29');
 f.db.prepare('UPDATE platform_accounts SET profile_url=? WHERE id=?').run('https://www.xiaohongshu.com/user/profile/changed',choices[0].accountId);
 expect(getReviewTask(f.db,task.id).accounts[0].profileUrl).toBe(choices[0].profileUrl);expect(createReviewTask(f.db,input).id).toBe(task.id);
 expect(task.rule).toEqual({id:'custom-criteria',version:'1',criteria:['健身内容']});expect(task.accounts[0].coverage).toBe('unverified');
 expect(reviewWindow(new Date('2026-10-28T16:01:00Z'))).toEqual({windowStart:'2026-09-30',windowEnd:'2026-10-29'});
});
it('rejects missing/foreign accounts atomically and refuses conflicting idempotency keys',()=>{
 const {input}=setup();expect(()=>createReviewTask(f.db,{...input,idempotencyKey:'bad',accountIds:[...input.accountIds,'absent']})).toThrow();expect(listReviewTasks(f.db)).toHaveLength(1);
 expect(()=>createReviewTask(f.db,{...input,criteria:['另一规则']})).toThrow();
});
it('validates note account, date window, URL identity and evidence kind without corrupting the task',()=>{
 const {task,choices}=setup();const input={version:task.version,accountId:choices[1].accountId,url:'https://www.xiaohongshu.com/explore/123',publishedAt:'2026-10-20',title:'标题',text:'正文',mediaType:'video' as const,evidenceKind:'text' as const};
 expect(()=>addReviewNote(f.db,task.id,input)).toThrow();
 for(const publishedAt of ['2026-09-29','2026-10-30','2026-02-30',''])expect(()=>addReviewNote(f.db,task.id,{...input,accountId:choices[0].accountId,publishedAt})).toThrow();
 for(const url of ['http://127.0.0.1/explore/123','https://www.xiaohongshu.com.evil.test/explore/123','https://www.xiaohongshu.com/user/profile/abc123'])expect(()=>addReviewNote(f.db,task.id,{...input,accountId:choices[0].accountId,url})).toThrow();
 expect(getReviewTask(f.db,task.id).notes).toEqual([]);
 const saved=add(task);expect(saved.notes[0].source).toBe('manual');expect(()=>add(task,'another')).toThrow(/更新/);
 expect(()=>addReviewNote(f.db,task.id,{...input,version:saved.version,accountId:choices[0].accountId,url:'https://xiaohongshu.com/discovery/item/123?xsec_token=other'})).toThrow(/重复/);
});
it('analyzes each note separately, preserves quotes and only retries unfinished notes',async()=>{
 let {task}=setup();task=add(task);task=add(task,'456');
 const caller=vi.fn(async()=>({results:[{criterion:'健身内容',verdict:'match',reason:'明确描述训练',quote:'我做了力量训练'}]}));
 task=beginReviewAnalysis(f.db,task.id,task.version,true);await executeReviewAnalysis(f.db,task.id,caller);
 task=getReviewTask(f.db,task.id);expect(caller).toHaveBeenCalledTimes(2);expect(task.status).toBe('reviewed');expect(task.notes.every(n=>n.status==='ready')).toBe(true);expect(task.notes[0].results[0].verdict).toBe('match');
 expect(task.accounts[0].coverage).toBe('unverified');expect(()=>beginReviewAnalysis(f.db,task.id,task.version,true)).toThrow();
 task=add(task,'789');beginReviewAnalysis(f.db,task.id,task.version,true);await executeReviewAnalysis(f.db,task.id,caller);expect(caller).toHaveBeenCalledTimes(3);
});
it('downgrades invented quotes and missing criteria to unknown, never changing original tags',async()=>{
 let {task,c}=setup();task=add(task);beginReviewAnalysis(f.db,task.id,task.version,true);await executeReviewAnalysis(f.db,task.id,async()=>({results:[{criterion:'健身内容',verdict:'match',reason:'猜测',quote:'不存在原文'}]}));
 expect(getReviewTask(f.db,task.id).notes[0].results[0].verdict).toBe('unknown');expect(f.db.prepare('SELECT tags FROM creators WHERE id=?').get(c.id)).toEqual({tags:'[]'});
});
it('keeps freeform manual review criteria as verdicts and ignores model-proposed tags entirely',async()=>{
 const {task,c}=setup(),withNote=add(task);
 beginReviewAnalysis(f.db,task.id,withNote.version,true);
 await executeReviewAnalysis(f.db,task.id,async()=>({results:[{criterion:'健身内容',verdict:'match',reason:'直接描述训练',quote:'我做了力量训练',tags:['字典外虚构标签']}],suggestedTags:['字典外虚构标签']}));
 const saved=getReviewTask(f.db,task.id);
 expect(saved.notes[0].results).toEqual([{criterion:'健身内容',verdict:'match',reason:'直接描述训练',quote:'我做了力量训练'}]);
 expect(JSON.stringify(saved)).not.toContain('字典外虚构标签');
 expect(f.db.prepare('SELECT tags FROM creators WHERE id=?').pluck().get(c.id)).toBe('[]');
 expect(f.db.prepare('SELECT COUNT(*) FROM creator_tag_versions').pluck().get()).toBe(0);
});
it('requires per-run consent and ignores late results after cancel while keeping restore blocked',async()=>{
 let {task}=setup();task=add(task);expect(()=>beginReviewAnalysis(f.db,task.id,task.version,false)).toThrow();task=beginReviewAnalysis(f.db,task.id,task.version,true);
 let release!:(v:any)=>void;let started!:()=>void;const start=new Promise<void>(r=>started=r);
 const promise=executeReviewAnalysis(f.db,task.id,()=>{started();return new Promise(r=>release=r);});await start;
 let current=getReviewTask(f.db,task.id);cancelReviewTask(f.db,task.id,current.version);expect(hasActiveContentReview(f.db)).toBe(true);expect(()=>beginReviewAnalysis(f.db,task.id,getReviewTask(f.db,task.id).version,true)).toThrow();
 release({results:[]});await promise;current=getReviewTask(f.db,task.id);expect(current.status).toBe('cancelled');expect(current.notes[0].results).toEqual([]);expect(hasActiveContentReview(f.db)).toBe(false);
});
it('recovers interrupted tasks and keeps safe per-note failures for retry',async()=>{
 let {task}=setup();task=add(task);task=beginReviewAnalysis(f.db,task.id,task.version,true);interruptContentReviews(f.db);task=getReviewTask(f.db,task.id);expect(task.status).toBe('interrupted');
 task=beginReviewAnalysis(f.db,task.id,task.version,true);await executeReviewAnalysis(f.db,task.id,async()=>{throw Error('secret raw provider payload');});task=getReviewTask(f.db,task.id);expect(task.notes[0].status).toBe('error');expect(JSON.stringify(task)).not.toContain('secret');expect(task.status).toBe('collecting');
});
