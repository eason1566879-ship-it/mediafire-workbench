import {afterEach,beforeEach,expect,it} from 'vitest';
import {freshTestDb} from './helpers.js';
import {createCreator} from '../src/services/creator-service.js';
import {saveFact} from '../src/services/rd1-resources.js';
import {analyzeLibrary} from '../src/services/ai-library-analysis.js';

let env:ReturnType<typeof freshTestDb>;
beforeEach(()=>{env=freshTestDb();});afterEach(()=>env.cleanup());
function fixture(){
 const a=createCreator(env.db,{displayName:'合成甲',tags:['工具','旅行'],accounts:[]});
 const b=createCreator(env.db,{displayName:'合成乙',tags:['运动'],accounts:[]});
 for(const [i,[creatorId,projectName,priceCents]] of ([[a.id,'项目甲',12000],[a.id,'项目甲',0],[a.id,'项目甲',null],[b.id,'项目乙',4000]] as const).entries()){
  saveFact(env.db,{kind:'cooperation',creatorId,projectName,priceCents,title:'合成记录'+i,sources:[{note:'样本'}],idempotencyKey:'fact-'+i});
 }
 return a;
}
it('ranks by the requested metric, preserves zero, and separates repeated people and missing values',()=>{
 fixture();
 const r=analyzeLibrary(env.db,{dataset:'cooperation',groupBy:['projectName'],metrics:[{op:'count'},{op:'distinct_creators'},{op:'avg',field:'price'}],orderBy:{metric:2,direction:'desc'},limit:1},{dataset:'creators'});
 expect(r.text).toContain('项目甲：3 条记录，1 位已关联达人');
 expect(r.text).toContain('60（2/3 条有值）');expect(r.text).not.toContain('项目乙');
});
it('applies a different-table identity scope and intersects independent OR conditions with the existing scope',()=>{
 const a=fixture();
 const raw={dataset:'cooperation',metrics:[{op:'sum',field:'price'}],filters:[{field:'projectName',op:'eq',value:'项目乙'},{field:'price',op:'eq',value:'0'}],match:'any'};
 const narrowed=analyzeLibrary(env.db,raw,{dataset:'creators',creatorIds:[a.id],filters:[{field:'tags',op:'eq',value:'旅行'}]});
 expect(narrowed.text).toMatch(/：0。/);
 expect(analyzeLibrary(env.db,raw,{dataset:'creators',creatorIds:[]}).text).toContain('0 条匹配');
 expect(analyzeLibrary(env.db,raw,{dataset:'feishu',feishuSheetId:'x'}).replyKind).toBe('clarification');
});
it('validates fields and limits, distinguishes multiplicity for grouped tags and excludes missing values',()=>{
 fixture();
 const raw={dataset:'creators',groupBy:['tags'],metrics:[{op:'count'}]};
 expect(analyzeLibrary(env.db,raw).text).toContain('同一条记录可计入多个标签组');
 expect(()=>analyzeLibrary(env.db,{...raw,groupBy:['invented']})).toThrow();
 expect(()=>analyzeLibrary(env.db,{...raw,metrics:[{op:'avg',field:'tags'}]})).toThrow();
 expect(()=>analyzeLibrary(env.db,{...raw,limit:-2})).toThrow();
 expect(()=>analyzeLibrary(env.db,{...raw,dataset:'source'})).toThrow();
});
