import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {freshTestDb} from './helpers.js';
import {createCreator} from '../src/services/creator-service.js';
import {createAnalysisRun,executeAnalysisRun,getAnalysisRun,saveEvidence,listEvidence,acceptAnalysisTags,cancelAnalysisRun,retryAnalysisRun,interruptAnalysisRuns,hasActiveAnalysis} from '../src/services/ai-creator-analysis.js';
import {MIGRATION_009_SQL} from '../src/db/migrations/009_ai_workspace.js';
import * as model from '../src/services/ai-model.js';
import * as publicContent from '../src/services/xhs-public-content.js';
import {err} from '../src/domain/errors.js';
import {PGY_DICTIONARY_VERSION} from '../src/domain/pgy-tag-dictionary.js';
import {mergeResources,previewResourceMerge} from '../src/services/rd1-merge.js';
let f:ReturnType<typeof freshTestDb>;
beforeEach(()=>{f=freshTestDb();if(!f.db.prepare("SELECT name FROM sqlite_master WHERE name='ai_analysis_runs'").get())f.db.exec(MIGRATION_009_SQL);vi.spyOn(publicContent,'readXhsPublicContent').mockResolvedValue({items:[],coverage:'隔离测试未读取公开内容'});});
afterEach(()=>{vi.restoreAllMocks();f.cleanup();});
function setup(criteria=['加拿大旅行']){const c=createCreator(f.db,{displayName:'合成达人',tags:['原有标签'],accounts:[{platform:'xiaohongshu',nickname:'合成达人',profileUrl:'https://www.xiaohongshu.com/user/profile/abc123'}]});const run=createAnalysisRun(f.db,{name:'合成任务',creatorIds:[c.id],criteria,consent:true,idempotencyKey:'run'});return {c,run};}
it('persists evidence idempotently, validates source URL, and preserves original creator tags',async()=>{
 const {c,run}=setup();const input={creatorId:c.id,url:'https://www.xiaohongshu.com/explore/123',title:'旅行自述',text:'去年我去加拿大旅行了两周。',idempotencyKey:'evidence'};
 const e=saveEvidence(f.db,input);expect(saveEvidence(f.db,input)).toEqual(e);expect(listEvidence(f.db,c.id)).toEqual([e]);
 expect(()=>saveEvidence(f.db,{...input,url:'https://xiaohongshu.com.evil.test/explore/123',idempotencyKey:'bad-url'})).toThrow();
 const readContent=vi.fn(),criterion='加拿大旅行',quote='我去加拿大旅行了两周',evidenceId=e.id;
 const callJson=vi.fn(async(_instruction:string)=>({results:[{criterion,verdict:'match',reason:'明确自述',evidence:[{id:e.id,quote}]}],suggestedTags:[
  {tag:'旅行',criterion,quote,evidenceId},{tag:'外貌30岁',criterion,quote,evidenceId},{tag:'留学背景',criterion,quote,evidenceId},
  {tag:'开箱',criterion,quote:'张冠李戴',evidenceId},{tag:'测评',criterion,quote,evidenceId:'another'},{tag:'跑步',criterion:'无匹配条件',quote,evidenceId},
 ]}));
 await executeAnalysisRun(f.db,run.id,{readContent,callJson});
 expect(callJson.mock.calls[0][0]).toContain('蒲公英标签字典');expect(readContent).toHaveBeenCalledOnce();
 const item=getAnalysisRun(f.db,run.id).items![0];expect(item).toMatchObject({status:'ready',suggestedTags:['旅行'],eligibleSuggestedTags:['旅行'],results:[
  {criterion,verdict:'match',taxonomyVersion:PGY_DICTIONARY_VERSION,suggestedTagEvidence:[{tag:'旅行',evidenceId,quote}]},
 ]});expect(item.evidence[0].text).toBe(input.text);
 const accepted=acceptAnalysisTags(f.db,item.id,{tags:['旅行'],version:item.version,idempotencyKey:'accept'});expect(accepted.acceptedTags).toEqual(['旅行']);expect(f.db.prepare('SELECT tags FROM creators WHERE id=?').get(c.id)).toEqual({tags:'["原有标签"]'});
 expect(()=>acceptAnalysisTags(f.db,item.id,{tags:[],version:item.version,idempotencyKey:'stale'})).toThrow();
 expect(acceptAnalysisTags(f.db,item.id,{tags:[],version:accepted.version,idempotencyKey:'clear'}).acceptedTags).toEqual([]);
});
it('downgrades fabricated quotes and missing criteria to unknown without guessed tags',async()=>{
 const {c,run}=setup(['30岁以上','加拿大旅行']);const e=saveEvidence(f.db,{creatorId:c.id,url:'',title:'本人内容',text:'我喜欢加拿大风景',idempotencyKey:'e'});
 await executeAnalysisRun(f.db,run.id,{callJson:async()=>({results:[{criterion:'加拿大旅行',verdict:'match',reason:'假推断',evidence:[{id:e.id,quote:'去年我去加拿大'}]}],suggestedTags:['加拿大旅行']})});
 const item=getAnalysisRun(f.db,run.id).items![0];expect(item.results.map(x=>x.verdict)).toEqual(['unknown','unknown']);expect(item.suggestedTags).toEqual([]);
});
it('keeps historical recommendations and adoptions readable, permits supported dictionary additions, and forbids re-adding a revoked legacy tag',()=>{
 const {c,run}=setup(['开箱','旧自定义条件','测评','留学背景']);
 const evidence=saveEvidence(f.db,{creatorId:c.id,url:'',title:'旅行分享',text:'我去加拿大旅行时开箱了一部手机。',idempotencyKey:'history-evidence'});
 const quote=evidence.text;
 const results=run.criteria.map(criterion=>({criterion,verdict:'match',reason:'历史记录',evidence:[{id:evidence.id,url:'',quote:criterion==='测评'?'不存在的引用':quote}]}));
 const id=run.items![0].id,oldSuggestions=['开箱','旧自定义条件','测评','留学背景'];
 f.db.prepare("UPDATE ai_creator_analyses SET status='ready',results_json=?,suggested_tags_json=?,accepted_tags_json=?,evidence_json=? WHERE id=?").run(
  JSON.stringify(results),JSON.stringify(oldSuggestions),JSON.stringify(['旧自定义条件']),JSON.stringify([evidence]),id);
 const item=getAnalysisRun(f.db,run.id).items![0];
 expect(item).toMatchObject({suggestedTags:oldSuggestions,eligibleSuggestedTags:['开箱'],acceptedTags:['旧自定义条件']});
 const keep=acceptAnalysisTags(f.db,id,{tags:['开箱','旧自定义条件'],version:item.version,idempotencyKey:'keep'});
 for(const invalid of ['测评','留学背景','从未建议']){
  expect(()=>acceptAnalysisTags(f.db,id,{tags:[invalid],version:keep.version,idempotencyKey:'invalid-'+invalid})).toThrow(/内容依据/);
 }
 const revoke=acceptAnalysisTags(f.db,id,{tags:[],version:keep.version,idempotencyKey:'revoke'});
 expect(()=>acceptAnalysisTags(f.db,id,{tags:['旧自定义条件'],version:revoke.version,idempotencyKey:'revive'})).toThrow(/蒲公英字典/);
 expect(getAnalysisRun(f.db,run.id).items![0]).toMatchObject({results,suggestedTags:oldSuggestions,acceptedTags:[]});
});
it('only binds a persona to a positive result citing the author’s own statement in its original context',async()=>{
 const criteria=['作者提到自己的职业','作者有法考经历'],{c,run}=setup(criteria);
 const text='我是一名程序员。我采访的同事说：“我是医生。”';
 const source=saveEvidence(f.db,{creatorId:c.id,url:'',title:'工作日记',text,idempotencyKey:'bio'});
 const quotes=['我是一名程序员','我是医生'];
 await executeAnalysisRun(f.db,run.id,{callJson:async()=>({results:[
  {criterion:criteria[0],verdict:'match',reason:'有自述',evidence:quotes.map(quote=>({id:source.id,quote}))},
  {criterion:criteria[1],verdict:'unknown',reason:'没有直接证据',evidence:[]},
 ],suggestedTags:[
  {tag:'程序员',criterion:criteria[0],evidenceId:source.id,quote:quotes[0]},
  {tag:'医生',criterion:criteria[0],evidenceId:source.id,quote:quotes[1]},
  {tag:'法考过来人',criterion:criteria[1],evidenceId:source.id,quote:quotes[0]},
 ]})});
 const item=getAnalysisRun(f.db,run.id).items![0];
 expect(item.suggestedTags).toEqual(['程序员']);expect(item.eligibleSuggestedTags).toEqual(['程序员']);
 expect(item.results.map(r=>r.verdict)).toEqual(['match','unknown']);
 expect(item.results.map(r=>r.taxonomyVersion)).toEqual([PGY_DICTIONARY_VERSION,undefined]);
});
it('records inaccessible content as unknown rather than a negative result',async()=>{
 const {run}=setup();const model=vi.fn();await executeAnalysisRun(f.db,run.id,{readContent:async()=>({items:[],coverage:'公开页面需要登录，未读取到笔记'}),callJson:model});
 const item=getAnalysisRun(f.db,run.id).items![0];expect(item.results[0].verdict).toBe('unknown');expect(item.coverage).toContain('未读取');expect(model).not.toHaveBeenCalled();
});
it('explains missing source material without claiming a public request and allows retry after manual evidence',async()=>{
 const creator=createCreator(f.db,{displayName:'无主页合成达人'});
 const run=createAnalysisRun(f.db,{name:'缺来源任务',creatorIds:[creator.id],criteria:['加拿大旅行'],consent:true,idempotencyKey:'missing-source'});
 const readContent=vi.fn(),callJson=vi.fn(async()=>({results:[{criterion:'加拿大旅行',verdict:'unknown',reason:'补充内容未能核实旅行经历',evidence:[]}]}));
 await executeAnalysisRun(f.db,run.id,{readContent,callJson});
 const item=getAnalysisRun(f.db,run.id).items![0];
 expect(item.status).toBe('error');expect(item.error).toMatch(/缺少.*主页.*可分析内容.*补充.*主页.*本人笔记.*重试/);
 expect(item.results).toEqual([{criterion:'加拿大旅行',verdict:'unknown',reason:item.error,evidence:[]}]);
 expect(item.coverage).toContain('未发起公开采样');expect(item.evidence).toEqual([]);expect(item.suggestedTags).toEqual([]);
 expect(JSON.stringify(item)).not.toMatch(/采样失败|页面可能不可用|未读取到可归属/);expect(readContent).not.toHaveBeenCalled();expect(callJson).not.toHaveBeenCalled();
 saveEvidence(f.db,{creatorId:creator.id,url:'',title:'本人笔记',text:'我喜欢加拿大的风景。',idempotencyKey:'missing-source-manual'});
 retryAnalysisRun(f.db,run.id);await executeAnalysisRun(f.db,run.id,{readContent,callJson});
 const recovered=getAnalysisRun(f.db,run.id).items![0];expect(recovered.status).toBe('ready');expect(recovered.error).toBeUndefined();expect(recovered.evidence).toHaveLength(1);
 expect(readContent).not.toHaveBeenCalled();expect(callJson).toHaveBeenCalledOnce();
});
it('ignores late model results after cancellation, and permits retry',async()=>{
 const {c,run}=setup();saveEvidence(f.db,{creatorId:c.id,url:'',title:'本人内容',text:'我去加拿大旅行',idempotencyKey:'e'});
 let resolve!:(v:any)=>void;let started!:(v?:unknown)=>void;const ready=new Promise(r=>started=r);const pending=executeAnalysisRun(f.db,run.id,{callJson:()=>{started();return new Promise(r=>resolve=r);}});await ready;
 expect(()=>retryAnalysisRun(f.db,run.id)).toThrow();cancelAnalysisRun(f.db,run.id);resolve({results:[],suggestedTags:[]});await pending;expect(getAnalysisRun(f.db,run.id).items![0].status).toBe('cancelled');expect(retryAnalysisRun(f.db,run.id).status).toBe('queued');
});
it('rolls back invalid creator selections and marks restart interruption for retry',()=>{
 const {run,c}=setup();expect(()=>createAnalysisRun(f.db,{name:'invalid',creatorIds:[c.id,'absent'],criteria:['旅行'],consent:true,idempotencyKey:'bad'})).toThrow();expect(f.db.prepare('SELECT COUNT(*) AS n FROM ai_analysis_runs').get()).toEqual({n:1});
 interruptAnalysisRuns(f.db);expect(getAnalysisRun(f.db,run.id).status).toBe('cancelled');expect(retryAnalysisRun(f.db,run.id).items![0].status).toBe('queued');
});
it('does not turn a topical mention into personal travel or age evidence',async()=>{
 const {c,run}=setup(['加拿大旅行','30岁以上']);const e=saveEvidence(f.db,{creatorId:c.id,url:'',title:'普通话题',text:'我喜欢加拿大风景。30岁女性可以看这款衣服。',idempotencyKey:'e'});
 await executeAnalysisRun(f.db,run.id,{callJson:async()=>({results:[{criterion:'加拿大旅行',verdict:'match',reason:'有提及',evidence:[{id:e.id,quote:'我喜欢加拿大风景'}]},{criterion:'30岁以上',verdict:'match',reason:'有提及',evidence:[{id:e.id,quote:'30岁女性可以看这款衣服'}]}],suggestedTags:['加拿大旅行','30岁以上']})});
 expect(getAnalysisRun(f.db,run.id).items![0].results.map(r=>r.verdict)).toEqual(['unknown','unknown']);
});
it('does not duplicate execution and stores only a safe failure message',async()=>{
 const {c,run}=setup();saveEvidence(f.db,{creatorId:c.id,url:'',title:'本人内容',text:'我去加拿大旅行',idempotencyKey:'e'});let release!:()=>void;const latch=new Promise<void>(r=>release=r);const call=vi.fn(async()=>{await latch;throw new Error('provider body SECRET-KEY');});
 const pending=executeAnalysisRun(f.db,run.id,{callJson:call});await Promise.resolve();await executeAnalysisRun(f.db,run.id,{callJson:call});release();await pending;
 expect(call).toHaveBeenCalledTimes(1);const item=getAnalysisRun(f.db,run.id).items![0];expect(item.status).toBe('error');expect(JSON.stringify(item)).not.toContain('SECRET-KEY');expect(retryAnalysisRun(f.db,run.id).status).toBe('queued');
});
it('keeps active status until a cancelled in-flight call actually settles',async()=>{
 const {c,run}=setup();saveEvidence(f.db,{creatorId:c.id,url:'',title:'本人内容',text:'我去加拿大旅行',idempotencyKey:'e'});let release!:(v:any)=>void;let started!:()=>void;const ready=new Promise<void>(r=>started=r);const pending=executeAnalysisRun(f.db,run.id,{callJson:()=>{started();return new Promise(r=>release=r);}});await ready;
 expect(hasActiveAnalysis(f.db)).toBe(true);cancelAnalysisRun(f.db,run.id);expect(hasActiveAnalysis(f.db)).toBe(true);release({results:[]});await pending;expect(hasActiveAnalysis(f.db)).toBe(false);
});

const publicNote=(id:string,text='本人公开笔记 '+id)=>({url:'https://www.xiaohongshu.com/explore/'+id,title:'笔记 '+id,text,publishedAt:null,source:'public_page' as const});
const unknownAnswer=async()=>({results:[{criterion:'加拿大旅行',verdict:'unknown',reason:'未提及本人旅行经历',evidence:[]}]});
it('supplements saved public evidence with manual and fresh public notes without changing earlier snapshots',async()=>{
 const {c,run}=setup();
 await executeAnalysisRun(f.db,run.id,{readContent:async()=>({items:[publicNote('old')],coverage:'已采样公开笔记'}),callJson:unknownAnswer});
 const oldItem=getAnalysisRun(f.db,run.id).items![0];
 saveEvidence(f.db,{creatorId:c.id,url:'',title:'本人补充',text:'人工补充的本人内容',idempotencyKey:'manual'});
 const next=createAnalysisRun(f.db,{name:'补充后分析',creatorIds:[c.id],criteria:['加拿大旅行'],consent:true,idempotencyKey:'next'});
 await executeAnalysisRun(f.db,next.id,{readContent:async()=>({items:[{...publicNote('old'),url:'https://xiaohongshu.com/discovery/item/old?xsec_token=changed'},publicNote('new')],coverage:'采样2篇公开笔记'}),callJson:unknownAnswer});
 const item=getAnalysisRun(f.db,next.id).items![0];
 expect(item.evidence.map(e=>e.text).sort()).toEqual(['人工补充的本人内容','本人公开笔记 new','本人公开笔记 old'].sort());
 expect(item.coverage).toMatch(/人工.*1/);expect(item.coverage).toMatch(/已存公开.*1/);expect(item.coverage).toMatch(/新增公开.*1/);expect(item.coverage).toMatch(/重复.*1/);
 expect(listEvidence(f.db,c.id)).toHaveLength(3);expect(getAnalysisRun(f.db,run.id).items![0]).toEqual(oldItem);
});
it('continues using existing content after public access failure and reports the missing coverage safely',async()=>{
 const {c,run}=setup();saveEvidence(f.db,{creatorId:c.id,url:'',title:'本人补充',text:'本人内容',idempotencyKey:'manual'});
 await executeAnalysisRun(f.db,run.id,{readContent:async()=>{throw new Error('provider SECRET raw login response');},callJson:unknownAnswer});
 const item=getAnalysisRun(f.db,run.id).items![0];expect(item.status).toBe('ready');expect(item.evidence).toHaveLength(1);expect(item.coverage).toMatch(/公开.*失败/);expect(item.coverage).toContain('手动');expect(JSON.stringify(item)).not.toContain('SECRET');
});
it.each([
 ['AI 服务请求失败（HTTP 401），请检查模型配置后重试。',/身份验证.*设置/],
 ['AI 服务请求失败（HTTP 429），请检查模型配置后重试。',/限流.*稍后/],
 ['AI 服务请求失败（HTTP 503），请检查模型配置后重试。',/HTTP 503.*稍后/],
 ['AI 请求超时，请重试；没有采用超时结果。',/模型分析.*超时.*重试/],
 ['AI 返回格式无效，未采用结果，请重试。',/返回格式.*重试/],
])('preserves actionable model failure category and captured evidence: %s',async(message,pattern)=>{
 const {run}=setup();await executeAnalysisRun(f.db,run.id,{readContent:async()=>({items:[publicNote('safe')],coverage:'公开采样完成'}),callJson:async()=>{throw err.state(message);}});
 const item=getAnalysisRun(f.db,run.id).items![0];expect(item.status).toBe('error');expect(item.error).toMatch(pattern);expect(item.evidence).toHaveLength(1);expect(item.coverage).toContain('新增公开');expect(item.suggestedTags).toEqual([]);expect(item.results[0].verdict).toBe('unknown');
});
it('marks malformed model output as retryable instead of a successful analysis',async()=>{
 const {c,run}=setup();saveEvidence(f.db,{creatorId:c.id,url:'',title:'本人内容',text:'内容',idempotencyKey:'manual'});
 await executeAnalysisRun(f.db,run.id,{callJson:async()=>({unexpected:'SECRET raw response'})});
 const item=getAnalysisRun(f.db,run.id).items![0];expect(item.status).toBe('error');expect(item.error).toMatch(/返回格式/);expect(JSON.stringify(item)).not.toContain('SECRET');expect(retryAnalysisRun(f.db,run.id).status).toBe('queued');
});
it('bounds mixed evidence to 30 notes and 60000 characters with explicit omitted counts',async()=>{
 const {c,run}=setup();for(let i=0;i<20;i++)saveEvidence(f.db,{creatorId:c.id,url:'',title:'人工 '+i,text:('本人内容 '+i+' ').repeat(500),idempotencyKey:'manual-'+i});
 await executeAnalysisRun(f.db,run.id,{readContent:async()=>({items:Array.from({length:20},(_,i)=>publicNote('new'+i,'公开内容 '+i+' '+ '字'.repeat(4000))),coverage:'采样20篇'}),callJson:unknownAnswer});
 const item=getAnalysisRun(f.db,run.id).items![0];expect(item.evidence.length).toBeLessThanOrEqual(30);expect(item.evidence.reduce((n,e)=>n+e.text.length,0)).toBeLessThanOrEqual(60000);expect(new Set(item.evidence.map(e=>e.source))).toEqual(new Set(['manual','public_page']));expect(item.coverage).toMatch(/30.*60000/);expect(item.coverage).toMatch(/未纳入.*\d+/);expect(item.coverage).toMatch(/截断.*\d+/);
});
it('does not persist late public evidence after cancellation',async()=>{
 const {c,run}=setup();let finish!:(value:any)=>void;const pending=executeAnalysisRun(f.db,run.id,{readContent:()=>new Promise(r=>finish=r),callJson:unknownAnswer});cancelAnalysisRun(f.db,run.id);finish({items:[publicNote('late')],coverage:'晚到采样'});await pending;
 expect(listEvidence(f.db,c.id)).toEqual([]);expect(getAnalysisRun(f.db,run.id).items![0].status).toBe('cancelled');
});
it.each([
 ['login_required',/采样失败.*登录.*手动/],
 ['timeout',/采样失败.*超时.*重试/],
 ['unavailable',/采样失败.*未读取到.*核对链接/],
] as const)('keeps the precise public %s failure as the recoverable task error',async(kind,pattern)=>{
 const {run}=setup();const callJson=vi.fn();
 await executeAnalysisRun(f.db,run.id,{readContent:async()=>{throw new publicContent.PublicContentError(kind);},callJson});
 const item=getAnalysisRun(f.db,run.id).items![0];expect(item.error).toMatch(pattern);expect(item.results[0].verdict).toBe('unknown');expect(callJson).not.toHaveBeenCalled();expect(retryAnalysisRun(f.db,run.id).status).toBe('queued');
});
it('preserves distinct changed content at the same URL instead of dropping contradictory evidence',async()=>{
 const {c,run}=setup();await executeAnalysisRun(f.db,run.id,{readContent:async()=>({items:[publicNote('same','我没有去过加拿大。')],coverage:'旧公开内容'}),callJson:unknownAnswer});
 const next=createAnalysisRun(f.db,{name:'新内容',creatorIds:[c.id],criteria:['加拿大旅行'],consent:true,idempotencyKey:'changed'});
 await executeAnalysisRun(f.db,next.id,{readContent:async()=>({items:[publicNote('same','去年我去加拿大旅行了两周。')],coverage:'新公开内容'}),callJson:unknownAnswer});
 expect(getAnalysisRun(f.db,next.id).items![0].evidence.map(e=>e.text)).toEqual(['我没有去过加拿大。','去年我去加拿大旅行了两周。']);expect(listEvidence(f.db,c.id)).toHaveLength(2);
});
it('canonicalizes and deduplicates merged creator selections without rewriting historical evidence',()=>{
 const source=createCreator(f.db,{displayName:'合成旧档'}),target=createCreator(f.db,{displayName:'合成主档'});
 const evidence=saveEvidence(f.db,{creatorId:source.id,url:'',title:'本人旧内容',text:'旧内容',idempotencyKey:'old-e'});
 const preview=previewResourceMerge(f.db,{sourceId:source.id,targetId:target.id});mergeResources(f.db,{sourceId:source.id,targetId:target.id,sourceVersion:preview.sourceVersion,targetVersion:preview.targetVersion,previewHash:preview.previewHash,fieldChoices:Object.fromEntries(preview.fields.map(x=>[x.field,'target' as const])),idempotencyKey:'merge'},()=>({id:'isolated-backup'}));
 const run=createAnalysisRun(f.db,{name:'合并后分析',creatorIds:[source.id,target.id],criteria:['旅行'],consent:true,idempotencyKey:'merged-run'});expect(run.creatorIds).toEqual([target.id]);expect(run.items).toHaveLength(1);
 expect(listEvidence(f.db,source.id)).toEqual([evidence]);expect(listEvidence(f.db,target.id)[0].creatorId).toBe(source.id);
 const next=saveEvidence(f.db,{creatorId:source.id,url:'',title:'本人新内容',text:'新内容',idempotencyKey:'new-e'});expect(next.creatorId).toBe(target.id);
});
it('rejects missing default model configuration before running instead of marking success',async()=>{
 const {run}=setup();vi.spyOn(model,'ensureAiConfigured').mockImplementation(()=>{throw new Error('请先配置 AI');});
 await expect(executeAnalysisRun(f.db,run.id)).rejects.toThrow(/配置.*设置/);expect(getAnalysisRun(f.db,run.id).status).toBe('completed');expect(getAnalysisRun(f.db,run.id).items![0].status).toBe('error');expect(retryAnalysisRun(f.db,run.id).status).toBe('queued');
});
it('clears the current attempt snapshot when retry is blocked by configuration while preserving saved evidence',async()=>{
 const {c,run}=setup();await executeAnalysisRun(f.db,run.id,{readContent:async()=>({items:[publicNote('retry')],coverage:'首次采样完成'}),callJson:async()=>{throw err.state('AI 请求超时，请重试；没有采用超时结果。');}});
 expect(getAnalysisRun(f.db,run.id).items![0].evidence).toHaveLength(1);retryAnalysisRun(f.db,run.id);
 vi.spyOn(model,'ensureAiConfigured').mockImplementation(()=>{throw err.state('AI 未配置或已关闭');});
 await expect(executeAnalysisRun(f.db,run.id)).rejects.toThrow(/配置/);
 const item=getAnalysisRun(f.db,run.id).items![0];expect(item.status).toBe('error');expect(item.evidence).toEqual([]);expect(item.suggestedTags).toEqual([]);expect(item.coverage).toContain('未发起');expect(listEvidence(f.db,c.id)).toHaveLength(1);
});
it('captures public evidence with immutable attribution and rejects unapproved tags',async()=>{
 const {c,run}=setup();const read=vi.fn(async()=>({items:[{url:'https://www.xiaohongshu.com/explore/synthetic',title:'旅行记录',text:'去年我去加拿大旅行了两周。',publishedAt:'2025-06-01',source:'public_page' as const}],coverage:'读取1条公开笔记'}));
 await executeAnalysisRun(f.db,run.id,{readContent:read,callJson:async(_system,input)=>{const e=(input as any).evidence[0];return {results:[{criterion:'加拿大旅行',verdict:'match',reason:'明确自述',evidence:[{id:e.id,quote:e.text}]}]};}});
 const item=getAnalysisRun(f.db,run.id).items![0];expect(item.coverage).toContain('未转录视频');expect(item.evidence[0]).toMatchObject({creatorId:c.id,source:'public_page',publishedAt:'2025-06-01'});expect(listEvidence(f.db,c.id)).toHaveLength(1);
 expect(item.results).toMatchObject([{criterion:'加拿大旅行',verdict:'match'}]);expect(item.suggestedTags).toEqual([]);
 expect(()=>acceptAnalysisTags(f.db,item.id,{tags:['任意推断'],version:item.version,idempotencyKey:'bad-tag'})).toThrow();
 saveEvidence(f.db,{creatorId:c.id,url:'',title:'后补内容',text:'新内容',idempotencyKey:'later'});expect(getAnalysisRun(f.db,run.id).items![0].evidence).toEqual(item.evidence);
});
it('persists unknown per condition and missing coverage when public reading throws',async()=>{
 const {run}=setup();await executeAnalysisRun(f.db,run.id,{callJson:vi.fn(),readContent:async()=>{throw new Error('raw login page SECRET');}});const item=getAnalysisRun(f.db,run.id).items![0];expect(item.status).toBe('error');expect(item.results[0].verdict).toBe('unknown');expect(item.coverage).toContain('未获取');expect(JSON.stringify(item)).not.toContain('SECRET');
});
