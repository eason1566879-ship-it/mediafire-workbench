import {afterEach,beforeEach,describe,expect,it} from 'vitest';
import ExcelJS from 'exceljs';
import {randomUUID} from 'node:crypto';
import {freshTestDb} from './helpers.js';
import {queryLibrary,queryLibraryEvidence,libraryFilterValues,exportLibrary} from '../src/services/rd1-library.js';
import {createCreator} from '../src/services/creator-service.js';
import {saveFact,saveSupplier} from '../src/services/rd1-resources.js';
import {createDefinition,setFieldValue} from '../src/services/custom-field-service.js';
import {createImportJob,configureImportJob,previewImportJob,commitImportJob} from '../src/services/rd1-import.js';
import {createAnalysisRun} from '../src/services/ai-creator-analysis.js';

describe('complete library data queries',()=>{
 let env:ReturnType<typeof freshTestDb>;
 beforeEach(()=>{env=freshTestDb();});afterEach(()=>env.cleanup());
 function creator(name:string,followers?:number){return createCreator(env.db,{displayName:name,tags:['美食','旅行'],accounts:[{platform:'xiaohongshu',nickname:name,followers}]});}
 it('lists selectable field values across pages inside the active scope and refreshes counts after edits',()=>{
  const a=creator('甲'),b=creator('乙');
  const scope:Parameters<typeof queryLibrary>[1]={dataset:'creators',page:2,pageSize:1};
  let request={query:scope,field:'tags',limit:1};
  expect(libraryFilterValues(env.db,request)).toMatchObject({values:[{count:2}],more:true});
  env.db.prepare('UPDATE creators SET tags=? WHERE id=?').run(JSON.stringify([' 学习 ','学习']),a.id);
  request={...request,query:{...scope,creatorIds:[a.id,b.id]}};
  const options=libraryFilterValues(env.db,{...request,search:'学'});
  expect(options).toEqual({values:[{value:'学习',count:1}],more:false});
  expect(queryLibrary(env.db,{...scope,filters:[{field:'tags',op:'eq',value:options.values[0].value}]}).total).toBe(1);
  expect(libraryFilterValues(env.db,{...request,query:{...scope,creatorIds:[]}}).values).toEqual([]);
  expect(libraryFilterValues(env.db,{...request,query:{...scope,filters:[{field:'displayName',op:'eq',value:'乙'}]},search:'学'}).values).toEqual([]);
  expect(()=>libraryFilterValues(env.db,{...request,field:'invalid'})).toThrow();
 });
 it('counts distinct people across all matching pages and respects an empty roster',()=>{
  createCreator(env.db,{displayName:'同一人',tags:['测评'],accounts:[{platform:'xiaohongshu',nickname:'红书账号'},{platform:'douyin',nickname:'抖音账号'}]});
  creator('其他人');
  const query={dataset:'creators' as const,page:2,pageSize:1};
  const evidence=queryLibraryEvidence(env.db,query);
  expect(evidence.result).toEqual(queryLibrary(env.db,query));
  expect(evidence).toMatchObject({creatorCount:2,unlinkedRows:0,result:{total:3}});
  expect(queryLibraryEvidence(env.db,{...query,creatorIds:[]})).toMatchObject({creatorCount:0,result:{total:0}});
 });
 it('distinguishes unanalysed, historical tags and the latest failed review without making old tags current',()=>{
  const c=creator('历史标签'),u=creator('尚未分析');
  const add=(at:string,tags:string[],status='ready')=>{
   const run=createAnalysisRun(env.db,{name:'合成规则',creatorIds:[c.id],criteria:['内容类型'],consent:true,idempotencyKey:randomUUID()});
   env.db.prepare('UPDATE ai_analysis_runs SET created_at=? WHERE id=?').run(at,run.id);
   env.db.prepare('UPDATE ai_creator_analyses SET status=?,accepted_tags_json=?,results_json=?,updated_at=? WHERE run_id=?').run(status,JSON.stringify(tags),JSON.stringify([{verdict:'match'}]),'2030-01-01T00:00:00Z',run.id);
  };
  add('2026-09-01T00:00:00Z',['留学']);add('2026-10-01T00:00:00Z',['健身']);
  let r=queryLibrary(env.db,{dataset:'creators'}),v=r.items.find(r=>r.creatorId===c.id)!.values;
  expect(v).toMatchObject({aiTags:['健身','留学'],latestAnalysisTags:['健身'],lastAnalyzedAt:'2026-10-01T00:00:00Z',analysisCount:2,analysisState:'有历史结果'});
  expect(r.items.find(r=>r.creatorId===u.id)!.values).toMatchObject({analysisState:'未分析',lastAnalyzedAt:null,analysisCount:0});
  add('2026-10-29T00:00:00Z',[],'error');
  r=queryLibrary(env.db,{dataset:'creators'});v=r.items.find(r=>r.creatorId===c.id)!.values;
  expect(v).toMatchObject({analysisState:'待复核',latestAnalysisTags:[],lastAnalyzedAt:'2026-10-29T00:00:00Z',analysisCount:3});
  expect(queryLibrary(env.db,{dataset:'creators',filters:[{field:'analysisState',op:'eq',value:'未分析'}]}).items[0].creatorId).toBe(u.id);
  expect(r.columns.find(c=>c.key==='aiTags')?.label).toContain('历史');
 });
 it('keeps explicit AI shortlists through paging, export and empty selection without widening to the whole library',async()=>{
  const a=creator('名单甲',10),b=creator('名单乙',20);creator('名单外',30);
  expect(queryLibrary(env.db,{dataset:'creators',creatorIds:[a.id,b.id],pageSize:1}).total).toBe(2);
  expect(queryLibrary(env.db,{dataset:'creators',creatorIds:[]}).total).toBe(0);
  expect(queryLibrary(env.db,{dataset:'creators',creatorIds:[a.id],creatorId:b.id}).total).toBe(0);
  const bytes=await exportLibrary(env.db,{dataset:'creators',creatorIds:[a.id],columns:['displayName']});
  const book=new ExcelJS.Workbook();await book.xlsx.load(bytes as any);expect(book.worksheets[0].rowCount).toBe(2);expect(book.worksheets[0].getCell('A2').value).toBe('名单甲');
  expect(()=>queryLibrary(env.db,{dataset:'creators',creatorIds:'bad' as any})).toThrow();
 });
 async function importRows(sheet:string,rows:unknown[][],purpose:'creator'|'submission'='creator'){
  const book=new ExcelJS.Workbook();const ws=book.addWorksheet(sheet);rows.forEach(r=>ws.addRow(r));
  const job=await createImportJob(env.db,{fileName:'合成底表.xlsx',buffer:Buffer.from(await book.xlsx.writeBuffer())});
  const mapping=Object.fromEntries(Object.entries({昵称:'displayName',ID:'platformUserId',项目:'projectName',形式:'contentType',报价:'price'}).filter(([name])=>rows[0].includes(name)));
  configureImportJob(env.db,{id:job.id,configVersion:1,configs:[{sheet,purpose,headerRow:1,platform:'xiaohongshu',namespace:'user_id',mapping}]});
  const p=previewImportJob(env.db,{id:job.id});expect(p.counts.ready).toBe(rows.length-1);
  return commitImportJob(env.db,{id:job.id,configVersion:p.configVersion,previewVersion:p.previewVersion,selectedRowKeys:p.rows.map(r=>r.rowKey),idempotencyKey:randomUUID()});
 }
 it('shows original creator type and backend link with an explicit source label without rewriting normalized fields',async()=>{
  await importRows('来源甲',[['昵称','ID','达人类型','后台链接'],['原列验收','001','留学','https://example.test/001']]);
  const r=queryLibrary(env.db,{dataset:'creators'});
  expect(r.items[0].values['original:达人类型']).toEqual(['留学']);
  expect(r.items[0].values['original:后台链接']).toEqual(['https://example.test/001']);
  expect(r.columns.find(c=>c.key==='original:达人类型')).toMatchObject({origin:'original',defaultVisible:true,label:'原表·达人类型（达人历次来源）'});
  expect(r.items[0].values.tags).toEqual([]);
 });
 it('filters before paging, sorts numerically and keeps absent followers distinct from zero',()=>{
  creator('未知');creator('零',0);creator('二',2);creator('十',10);
  const r=queryLibrary(env.db,{dataset:'creators',pageSize:1,sort:{field:'followers',direction:'desc'},filters:[{field:'followers',op:'gte',value:'0'}]});
  expect(r.total).toBe(3);expect(r.totalBeforeFilter).toBe(4);expect(r.items[0].values.followers).toBe(10);
  expect(queryLibrary(env.db,{dataset:'creators',filters:[{field:'followers',op:'empty'}]}).total).toBe(1);
  expect(queryLibrary(env.db,{dataset:'creators',filters:[{field:'followers',op:'eq',value:'0'}]}).total).toBe(1);
 });
 it('uses exact array membership and never combines two accounts or historical facts to satisfy AND',()=>{
  const c=createCreator(env.db,{displayName:'同一达人',tags:['美食探店'],accounts:[{platform:'xiaohongshu',nickname:'低粉',followers:2},{platform:'douyin',nickname:'高粉',followers:10000}]});
  expect(queryLibrary(env.db,{dataset:'creators',filters:[{field:'tags',op:'eq',value:'美食'}]}).total).toBe(0);
  expect(queryLibrary(env.db,{dataset:'creators',filters:[{field:'platform',op:'eq',value:'小红书'},{field:'followers',op:'gte',value:'100'}]}).total).toBe(0);
  for(const [contentType,priceCents] of [['video',900000],['image',100000]] as const)saveFact(env.db,{creatorId:c.id,kind:'submission',title:contentType,payload:{contentType},priceCents,sources:[{note:'合成依据'}],idempotencyKey:randomUUID()});
  expect(queryLibrary(env.db,{dataset:'submission',filters:[{field:'contentType',op:'eq',value:'视频'},{field:'price',op:'lte',value:'5000'}]}).total).toBe(0);
  expect(queryLibrary(env.db,{dataset:'submission',match:'any',filters:[{field:'contentType',op:'eq',value:'视频'},{field:'price',op:'lte',value:'5000'}]}).total).toBe(2);
 });
 it('discovers all raw columns before filtering and retains original row and source scope',async()=>{
  const receipt=await importRows('首表',[['昵称','ID','粉丝数(w)','城市'],['合成甲','000123',2,'杭州'],['合成乙','000124',10,'上海']]);
  await importRows('新表',[['昵称','ID','新增字段'],['合成丙','000125','允许新增']]);
  const all=queryLibrary(env.db,{dataset:'source',q:'杭州',pageSize:1});
  expect(all.total).toBe(1);expect(all.totalBeforeFilter).toBe(3);expect(all.columns.some(c=>c.key==='original:新增字段')).toBe(true);
  expect(all.items[0].values).toMatchObject({'original:ID':'000123','original:粉丝数(w)':2,sourceFile:'合成底表.xlsx',sourceSheet:'首表',sourceRow:2});
  const scoped=queryLibrary(env.db,{dataset:'source',sourceId:JSON.stringify([receipt.id,'首表']),sort:{field:'original:粉丝数(w)',direction:'desc'}});
  expect(scoped.total).toBe(2);expect(scoped.items[0].values['original:粉丝数(w)']).toBe(10);
  expect(scoped.columns.some(c=>c.key==='original:新增字段')).toBe(false);
  expect(scoped.sources).toHaveLength(2);
 });
 it('retains original unknown historical columns beside distinct normalized records',async()=>{
  await importRows('提报',[['昵称','ID','项目','形式','报价','适用备注'],['合成甲','001','项目甲','视频',3500,'历史原值']], 'submission');
  const r=queryLibrary(env.db,{dataset:'submission'});expect(r.total).toBe(1);
  expect(r.items[0].values).toMatchObject({price:3500,'original:适用备注':'历史原值',sourceSheet:['提报'],sourceRow:['2']});
 });
 it('includes typed current custom creator and account fields and retains disabled fields',()=>{
  const c=creator('字段验收',0);const n=createDefinition(env.db,{entityType:'creator',displayName:'孩子年龄',fieldType:'number'});
  const b=createDefinition(env.db,{entityType:'account',displayName:'可探店',fieldType:'boolean'});
  setFieldValue(env.db,{fieldId:n.id,entityId:c.id,value:0});setFieldValue(env.db,{fieldId:b.id,entityId:c.accounts[0].id,value:false});
  env.db.prepare('UPDATE custom_field_definitions SET active=0 WHERE id=?').run(n.id);
  const r=queryLibrary(env.db,{dataset:'creators',filters:[{field:`custom:${n.id}`,op:'eq',value:'0'},{field:`custom:${b.id}`,op:'eq',value:'false'}]});
  expect(r.total).toBe(1);expect(r.items[0].values[`custom:${b.id}`]).toBe(false);expect(r.columns.find(x=>x.key===`custom:${n.id}`)?.type).toBe('number');
 });
 it('rejects malformed queries, unknown fields and invalid typed comparisons instead of silently widening scope',()=>{
  for(const input of [{dataset:'bad'},{dataset:'creators',pageSize:101},{dataset:'creators',filters:[{field:'missing',op:'eq',value:'x'}]},{dataset:'creators',filters:[{field:'followers',op:'gte',value:'bad'}]},{dataset:'creators',filters:[{field:'displayName',op:'oops'}]},{dataset:'creators',filters:[{field:'displayName',op:'gte',value:'a'}]}])expect(()=>queryLibrary(env.db,input as any)).toThrow();
 });
 it('exports every matched row with exact selected columns, safe strings, textual IDs and hyperlinks',async()=>{
  await importRows('导出',[['昵称','ID','网址','表达式'],['合成甲','000123','https://example.test/creator','=HYPERLINK("https://bad.test")'],['合成乙','000124','javascript:alert(1)','+bad']]);
  const data=await exportLibrary(env.db,{dataset:'source',page:2,pageSize:1,columns:['original:ID','original:网址','original:表达式']});
  const w=new ExcelJS.Workbook();await w.xlsx.load(data as any);const s=w.worksheets[0];
  expect(s.rowCount).toBe(3);expect(s.columnCount).toBe(3);expect(s.getCell('A2').value).toBe('000123');expect(s.getCell('B2').value).toMatchObject({hyperlink:'https://example.test/creator'});expect(s.getCell('B3').value).toBe('javascript:alert(1)');expect(typeof s.getCell('C2').value).toBe('string');
  expect(s.getCell('C2').formula).toBeUndefined();
  await expect(exportLibrary(env.db,{dataset:'source',columns:['missing']})).rejects.toThrow();
 });
 it('keeps empty-account creators, supplier extension columns and source scope independent',async()=>{
  const c=createCreator(env.db,{displayName:'无账号资源'});
  const org=saveSupplier(env.db,{name:'合成机构',profile:{服务城市:'杭州',返点:0},idempotencyKey:randomUUID()});
  expect(queryLibrary(env.db,{dataset:'creators'}).items[0]).toMatchObject({id:c.id,values:{platform:null}});
  const supplier=queryLibrary(env.db,{dataset:'suppliers',filters:[{field:'profile:返点',op:'eq',value:'0'}]});expect(supplier.total).toBe(1);expect(supplier.items[0].organizationId).toBe(org.id);
  await importRows('入库',[['昵称','ID'],['来源甲','001']]);const scoped=queryLibrary(env.db,{dataset:'source'});
  expect(queryLibrary(env.db,{dataset:'creators',sourceId:scoped.sources[0].id}).total).toBe(1);
  expect(()=>queryLibrary(env.db,{dataset:'creators',sourceId:'nonexistent'})).toThrow();
 });
 it('excludes staging uploads and exports historical amounts as numeric yuan without changing raw currencies',async()=>{
  const w=new ExcelJS.Workbook();w.addWorksheet('未提交').addRows([['昵称'],['待导入']]);await createImportJob(env.db,{fileName:'未提交.xlsx',buffer:Buffer.from(await w.xlsx.writeBuffer())});
  expect(queryLibrary(env.db,{dataset:'source'}).total).toBe(0);
  await importRows('含价',[['昵称','ID','项目','报价','原币值'],['金额验收','0101','合成项目',0,'￥3,500.00']], 'submission');
  const fact=queryLibrary(env.db,{dataset:'submission'});expect(fact.columns.find(c=>c.key==='original:原币值')?.type).toBe('text');
  const buffer=await exportLibrary(env.db,{dataset:'submission',columns:['price','original:原币值']});const back=new ExcelJS.Workbook();await back.xlsx.load(buffer as any);
  expect(back.worksheets[0].getCell('A1').value).toBe('历史价格（元）');expect(back.worksheets[0].getCell('A2').value).toBe(0);expect(back.worksheets[0].getCell('B2').value).toBe('￥3,500.00');
 });
 it('discovers later rows beyond the page and exports all matches without dropping columns',async()=>{
  const rows:unknown[][]=[['昵称','ID','可筛字段'],...Array.from({length:35},(_,i)=>[`大名单${i}`,`bulk${i}`,i===34?'末页证据':'普通'])];
  await importRows('完整名单',rows);const r=queryLibrary(env.db,{dataset:'source',pageSize:1,filters:[{field:'original:可筛字段',op:'eq',value:'末页证据'}]});expect(r.total).toBe(1);expect(r.totalBeforeFilter).toBe(35);
  const bytes=await exportLibrary(env.db,{dataset:'source',pageSize:1,columns:['original:ID']});const back=new ExcelJS.Workbook();await back.xlsx.load(bytes as any);expect(back.worksheets[0].rowCount).toBe(36);
 });
 it('rejects invalid calendar dates and prevents arbitrary payload keys from replacing creator identity',()=>{
  const c=creator('真实档案名');saveFact(env.db,{kind:'case',creatorId:c.id,title:'合成案例',payload:{displayName:'其他人'},sources:[{note:'人工'}],idempotencyKey:randomUUID()});
  expect(queryLibrary(env.db,{dataset:'case'}).items[0].values).toMatchObject({displayName:'真实档案名','payload:displayName':'其他人'});
  expect(()=>queryLibrary(env.db,{dataset:'case',filters:[{field:'dateValue',op:'gte',value:'2026-02-30'}]})).toThrow();
 });
 it('uses Chinese business labels consistently for queries and export while preserving source cells',async()=>{
  await importRows('语言',[['昵称','ID','项目','形式'],['中文查询','001','项目','video']], 'submission');
  const r=queryLibrary(env.db,{dataset:'submission',q:'视频'});expect(r.total).toBe(1);expect(r.items[0].values).toMatchObject({platform:'小红书',contentType:'视频',assetStatus:'正式资源'});
  expect(queryLibrary(env.db,{dataset:'source'}).items[0].values['original:形式']).toBe('video');
  const bytes=await exportLibrary(env.db,{dataset:'submission',filters:[{field:'contentType',op:'eq',value:'视频'}],columns:['platform','contentType']});const back=new ExcelJS.Workbook();await back.xlsx.load(bytes as any);expect(back.worksheets[0].getCell('B2').value).toBe('视频');
 });
 it('compares mixed original numeric and boolean cells as text without changing returned raw values',async()=>{
  await importRows('混合类型',[['昵称','ID','混合数字','混合布尔'],['原值甲','mixed001',12,false],['原值乙','mixed002','待确认','未核实']]);
  for(const [field,expected,raw] of [['original:混合数字','12',12],['original:混合布尔','false',false]] as const){
   const equal=queryLibrary(env.db,{dataset:'source',filters:[{field,op:'eq',value:expected}]});expect(equal.total).toBe(1);expect(equal.items[0].values[field]).toBe(raw);
   const different=queryLibrary(env.db,{dataset:'source',filters:[{field,op:'neq',value:expected}]});expect(different.total).toBe(1);expect(different.items[0].id).not.toBe(equal.items[0].id);
  }
  expect(queryLibrary(env.db,{dataset:'source',filters:[{field:'original:混合布尔',op:'eq',value:'否'}]}).total).toBe(0);
 });
});
