import ExcelJS from 'exceljs';
import type {Db} from '../db/connection.js';
import type {LibraryColumn,LibraryColumnType,LibraryExportInput,LibraryFilter,LibraryFilterValues,LibraryFilterValuesInput,LibraryQuery,LibraryResult,LibraryRow,LibrarySource,LibraryValue} from '../domain/library-contracts.js';
import {err} from '../domain/errors.js';
import {libraryExtensionLabels} from '../domain/library-field-labels.js';
import {readJson} from './rd1-core.js';
import {feishuBusinessHeaders,feishuLibraryOrigins} from './feishu-library.js';
import {creatorSourceKey} from '../domain/creator-source-column.js';
import {fullUrl} from './feishu-business.js';
import {normalizePlatform} from './import-parser.js';
import {canReadFeishuSubmissionPage,FeishuSubmissionPages} from './feishu-submission-pages.js';
import {SubmissionPageIndex, supportsSubmissionPage} from './submission-page-index.js';
import {currentAccountTags} from './tag-activity.js';
import {noPublicationLabel} from '../domain/tagging-contracts.js';

type RecordRow=Record<string,any>;
const datasets=['creators','suppliers','cooperation','submission','case','review','source','feishu'];
const ops=['contains','eq','neq','gt','gte','lt','lte','empty','not_empty'];
const profileHeaders=['主页链接','小红书主页链接','达人主页','主页'];
const platformHeaders=['合作平台','提报平台','平台'];
const numeric=/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
// This read projection uses the same business words for display, filters and exports.
// Original imported cells and custom fields are never translated.
const labels:Record<string,Record<string,string>>={
 platform:{xiaohongshu:'小红书',douyin:'抖音',weibo:'微博',bilibili:'B站',wechat:'微信'},
 namespace:{user_id:'平台用户 ID',pgy_id:'蒲公英 ID',profile_id:'主页稳定标识',sec_uid:'抖音 sec_uid',legacy_unknown:'旧资料：待核对'},
 assetStatus:{library:'正式资源',temporary:'临时达人'},
 contentType:{image_text:'图文',video:'视频',live:'直播',other:'其他'},
 taxBasis:{inclusive:'含税',exclusive:'不含税',unknown:'未知'},
 datePrecision:{date:'精确到日',month:'精确到月',unknown:'未知'},
 subject:{creator:'达人',business:'商务',supplier:'供应商'},
 sentiment:{recommend:'推荐',caution:'提醒'},
};
const empty=(v:unknown)=>v==null||(typeof v==='string'&&!v.trim())||(Array.isArray(v)&&!v.length);
const text=(v:unknown)=>Array.isArray(v)?v.join('、'):v==null?'':String(v);
function value(v:unknown):LibraryValue {if(v==null)return null;if(typeof v==='string'||typeof v==='boolean')return v;if(typeof v==='number')return Number.isFinite(v)?v:null;if(Array.isArray(v))return v.map(x=>typeof x==='object'?JSON.stringify(x):String(x));return JSON.stringify(v);}
function object(v:unknown):RecordRow {const r=typeof v==='string'?readJson<unknown>(v,{}):v;return r&&typeof r==='object'&&!Array.isArray(r)?r as RecordRow:{};}
function safeLink(v:unknown):string|undefined {if(typeof v!=='string'||v.length>8192)return;try{const u=new URL(v);if(['http:','https:'].includes(u.protocol)&&!u.username&&!u.password)return v;}catch{} }
function validDate(v:string):boolean {
 const m=v.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/);
 if(!m)return false;
 const day=`${m[1]}-${m[2]}-${m[3]??'01'}`,parsed=new Date(`${day}T00:00:00Z`);
 return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===day&&(!v.includes('T')||Number.isFinite(Date.parse(v)));
}
function validate(input:LibraryQuery){
 if(!input||typeof input!=='object'||!datasets.includes(input.dataset))throw err.validation('数据表类型无效');
 for(const [key,max] of [['page',1_000_000],['pageSize',100]] as const){if(input[key]!==undefined&&(!Number.isInteger(input[key])||input[key]!<1||input[key]!>max))throw err.validation(`${key}超出范围`);}
 for(const key of ['q','sourceId','creatorId','feishuSheetId'] as const)if(input[key]!==undefined&&(typeof input[key]!=='string'||input[key]!.length>2000))throw err.validation('查询文本无效或过长');
 if(input.feishuSheetId!==undefined&&input.dataset!=='feishu')throw err.validation('工作表范围仅适用于飞书原表');
 if(input.feishuRowKey!==undefined&&(!input.feishuSheetId||typeof input.feishuRowKey!=='string'||input.feishuRowKey.length>256))throw err.validation('请核对飞书原表行范围');
 if(input.creatorIds!==undefined&&(!Array.isArray(input.creatorIds)||input.creatorIds.length>100||input.creatorIds.some(id=>typeof id!=='string'||!id.trim()||id.length>200)))throw err.validation('名单范围最多100位达人，ID格式须有效');
 if(input.match!==undefined&&!['all','any'].includes(input.match))throw err.validation('条件组合无效');
 if(input.filters!==undefined&&(!Array.isArray(input.filters)||input.filters.length>50))throw err.validation('最多使用50个筛选条件');
 for(const f of input.filters??[])if(!f||typeof f.field!=='string'||f.field.length>1000||!ops.includes(f.op)||(f.value!==undefined&&(typeof f.value!=='string'||f.value.length>4000)))throw err.validation('筛选条件无效');
 if(input.sort&&(!['asc','desc'].includes(input.sort.direction)||typeof input.sort.field!=='string'))throw err.validation('排序条件无效');
}
function infer(label:string,values:LibraryValue[]):LibraryColumnType {
 const present=values.filter(v=>!empty(v));if(!present.length)return 'text';
 if(/(?:\bid\b|id$|账号|编号|手机|电话|微信|邮编)/i.test(label))return 'text';
 if(present.every(v=>typeof v==='boolean'))return 'boolean';
 if(present.every(v=>typeof v==='number'||(typeof v==='string'&&numeric.test(v.trim())&&!/^[-+]?0\d/.test(v.trim())&&Number.isSafeInteger(Number(v.trim().split('.')[0])))))return 'number';
 if(present.every(v=>typeof v==='string'&&validDate(v)))return 'date';
 if(present.every(v=>!!safeLink(v)))return 'link';
 return 'text';
}
function projectPayload(values:LibraryRow['values'], payload:unknown){
 for(const [key,entry] of Object.entries(object(payload))){
  if(key==='unknownColumns'){
   for(const [name,cell] of Object.entries(object(entry)))values['original:'+name]=value(cell);
  }else{
   const standard=['contentType','taxBasis','subject','sentiment','scope','contactName','declaredCount'].includes(key);
   values[standard?key:'payload:'+key]=value(entry);
  }
 }
}

function dynamicColumns(rows:LibraryRow[],include:(key:string)=>boolean,visible=false,feishuHeaders?:readonly string[]):LibraryColumn[]{
 const collected=new Map<string,LibraryValue[]>();
 for(const header of feishuHeaders??[])collected.set('original:'+header,[]);
 for(const row of rows)for(const [key,cell] of Object.entries(row.values)){
  if(!include(key))continue;
  const group=collected.get(key);
  if(group)group.push(cell);else collected.set(key,[cell]);
 }
 return Array.from(collected,([key,values])=>{
  const sourceLabel=key.slice(key.indexOf(':')+1);
  const label=Object.hasOwn(libraryExtensionLabels,key)?libraryExtensionLabels[key]:sourceLabel;
  return {key,label,type:infer(sourceLabel,values),defaultVisible:visible,origin:key.startsWith('original:')?'original':'standard'};
 });
}

type SubmissionColumns={dynamic:LibraryColumn[];hasPending:boolean;feishuHeaders?:string[]};
type SubmissionPage=SubmissionColumns & {ids:string[];pendingRowKeys:string[]};
const submissionIndexes=new WeakMap<Db,SubmissionColumns & {revision:string;index:SubmissionPageIndex;originalPages:FeishuSubmissionPages;pendingKeys:Map<string,string>}>();

function dataRevision(db:Db){
 return db.prepare("SELECT total_changes() || '/' || data_version FROM pragma_data_version").pluck().get() as string;
}
function submissionIndex(db:Db){
 // This runs inside the same read transaction as page hydration. data_version detects
 // commits on other connections, total_changes detects edits made by this connection.
 const revision=dataRevision(db);
 const previous=submissionIndexes.get(db);
 if(previous?.revision===revision)return previous;
 const facts=db.prepare(`SELECT f.id,f.project_name,f.date_value,f.price_cents,f.payload,c.display_name
  FROM resource_facts f LEFT JOIN creators c ON c.id=f.creator_id AND NOT EXISTS
  (SELECT 1 FROM merge_redirects m WHERE m.entity_type='creator' AND m.old_id=c.id)
  WHERE f.kind='submission' AND f.retracted_at IS NULL ORDER BY f.date_value DESC,f.created_at DESC,f.id`).all() as RecordRow[];
 const rows:LibraryRow[]=facts.map(f=>{
  const values:LibraryRow['values']={displayName:f.display_name,projectName:f.project_name,dateValue:f.date_value,price:f.price_cents==null?null:f.price_cents/100};
  projectPayload(values,f.payload);
  return {id:f.id,values};
 });
 // Some original columns and their types only occur on later pages or in unmatched Feishu rows.
 // Read these once per revision to build the column catalog and page indexes.
 feishuLibraryOrigins(db,'submission',rows,id=>id);
 const feishuHeaders=feishuBusinessHeaders(db,'submission');
 const dynamic=dynamicColumns(rows,key=>key.startsWith('original:')||key.startsWith('payload:'),false,feishuHeaders);
 const originalPages=new FeishuSubmissionPages(rows,dynamic);
 const index=new SubmissionPageIndex(rows.map(({id,values})=>({
  id,displayName:values.displayName as string|null,projectName:values.projectName as string|null,dateValue:values.dateValue as string|null,price:values.price as number|null,
 })));
 const pendingKeys=new Map<string,string>();
 for(const row of rows)if(row.values.identityStatus&&row.feishuRowKey)pendingKeys.set(row.id,row.feishuRowKey);
 const catalog={revision,index,originalPages,dynamic,feishuHeaders,hasPending:pendingKeys.size>0,pendingKeys};
 submissionIndexes.set(db,catalog);
 previous?.index.close();
 return catalog;
}

function assemble(db:Db,input:LibraryQuery,page?:SubmissionPage){
 const columns:LibraryColumn[]=[],byKey=new Map<string,LibraryColumn>();
 const add=(key:string,label:string,type:LibraryColumnType='text',defaultVisible=true,origin:LibraryColumn['origin']='standard')=>{if(!byKey.has(key)){const c={key,label,type,defaultVisible,origin};columns.push(c);byKey.set(key,c);}};
 const redirects=new Map((db.prepare("SELECT old_id,new_id FROM merge_redirects WHERE entity_type='creator'").all() as {old_id:string;new_id:string}[]).map(r=>[r.old_id,r.new_id]));
 const resolved=new Map<string,string>();
 function currentCreator(id:string|undefined):string|undefined {
  if(!id)return id;if(resolved.has(id))return resolved.get(id)!;
  const visited=new Set<string>();let current=id;
  while(redirects.has(current)){if(visited.has(current))throw err.state('合并重定向异常');visited.add(current);current=redirects.get(current)!;}
  for(const prior of visited)resolved.set(prior,current);resolved.set(id,current);return current;
 }
 const creatorId=currentCreator(input.creatorId);
 const creatorIds=input.creatorIds===undefined?undefined:new Set(input.creatorIds.map(id=>currentCreator(id)));
 if(input.dataset==='feishu'){
  if(input.sourceId)throw err.validation('飞书原表只使用当前同步的工作表，请清除旧导入范围');
  const source=db.prepare('SELECT headers_json,default_sheet_id FROM feishu_source WHERE id=1').get() as {headers_json:string;default_sheet_id:string|null};
  const sheetId=input.feishuSheetId??source.default_sheet_id??'';
  const meta=db.prepare('SELECT headers_json,kind FROM feishu_sheets WHERE sheet_id=?').get(sheetId) as {headers_json:string;kind:string}|undefined;
  if(input.feishuSheetId&&!meta)throw err.validation('该飞书工作表已移除，请重新选择工作表');
  const headers=readJson<string[]>(meta?.headers_json??source.headers_json,[]);
  const keys=headers.map(header=>'original:'+header);
  const records=db.prepare('SELECT row_key,row_no,values_json,creator_id FROM feishu_rows WHERE sheet_id=? ORDER BY row_no').all(sheetId) as {row_key:string;row_no:number;values_json:string;creator_id:string|null}[];
  const entries=records.map(row=>({row,cells:readJson<string[]>(row.values_json,[])}));
  const supplierLinks=meta?.kind==='suppliers'?db.prepare(`SELECT l.row_key,l.entity_id FROM feishu_business_links l
    JOIN feishu_source s ON s.workbook_key=l.workbook_key JOIN organizations o ON o.id=l.entity_id
    WHERE l.sheet_id=? AND l.slot='supplier'`).all(sheetId) as {row_key:string;entity_id:string}[]:[];
  const suppliers=new Map(supplierLinks.map(link=>[link.row_key,link.entity_id]));
  headers.forEach((header,index)=>add(keys[index],header,infer(header,entries.map(entry=>entry.cells[index]??null)),true,'original'));
  const rows:LibraryRow[]=[];
  for(const {row,cells} of entries){
   if(input.feishuRowKey&&input.feishuRowKey!==row.row_key)continue;
   const linked=currentCreator(row.creator_id??undefined);
   if((creatorId&&linked!==creatorId)||(creatorIds&&(!linked||!creatorIds.has(linked))))continue;
   const organizationId=suppliers.get(row.row_key);
   rows.push({id:row.row_key,feishuSheetId:sheetId,feishuRowKey:row.row_key,feishuRowNo:row.row_no,creatorId:linked,...(organizationId?{organizationId}:{}),values:Object.fromEntries(keys.map((key,index)=>[key,cells[index]??null]))});
  }
  return {rows,columns,sources:[] as LibrarySource[],byKey,currentCreator};
 }
 const pageParams=page?[JSON.stringify(page.ids)]:[];
 const selectedIds='(SELECT value FROM json_each(?))';
 const pageFacts=page?db.prepare(`SELECT * FROM resource_facts WHERE kind='submission' AND retracted_at IS NULL AND id IN ${selectedIds}`).all(...pageParams) as RecordRow[]:undefined;
 const restrict=(column:string,ids?:unknown[])=>ids?{sql:` WHERE ${column} IN ${selectedIds}`,params:[JSON.stringify([...new Set(ids.filter(id=>id!=null))])]}:{sql:'',params:[] as string[]};
 const creatorScope=restrict('id',pageFacts?.map(f=>f.creator_id)), accountScope=restrict('id',pageFacts?.map(f=>f.account_id));
 const orgScope=restrict('o.id',pageFacts?.map(f=>f.organization_id));
 const sourceScope=page?`WHERE EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(s.entity_refs) THEN s.entity_refs ELSE '{}' END,'$.factIds') f WHERE f.value IN ${selectedIds})`:'';
 const sourceRecords:RecordRow[]=(db.prepare(`SELECT s.*,j.file_name,r.created_at imported_at FROM rd1_source_rows s JOIN rd1_import_receipts r ON r.id=s.batch_id JOIN rd1_import_jobs j ON j.id=r.job_id ${sourceScope} ORDER BY r.created_at DESC,s.sheet,s.row_no,s.id`).all(...pageParams) as RecordRow[]).map(r=>{const refs=object(r.entity_refs);return {...r,refs:{...refs,creatorId:currentCreator(refs.creatorId)},raw:object(r.raw_values),sourceId:JSON.stringify([r.batch_id,r.sheet])};});
 const sourceMap=new Map<string,LibrarySource>();for(const s of sourceRecords){const found=sourceMap.get(s.sourceId);if(found)found.count++;else sourceMap.set(s.sourceId,{id:s.sourceId,label:`${s.file_name} · ${s.sheet} · ${s.imported_at}`,sheet:s.sheet,count:1});}
 if(input.sourceId&&!sourceMap.has(input.sourceId))throw err.validation('来源表不存在，请重新选择');
 const sources=[...sourceMap.values()];
 const scopedSources=sourceRecords.filter(s=>(!input.sourceId||s.sourceId===input.sourceId)&&(!creatorId||s.refs.creatorId===creatorId)&&(!creatorIds||creatorIds.has(s.refs.creatorId)));
 const creators=(db.prepare('SELECT * FROM creators'+creatorScope.sql+' ORDER BY updated_at DESC,id').all(...creatorScope.params) as RecordRow[]).filter(c=>!redirects.has(c.id));
 const accounts=db.prepare('SELECT * FROM platform_accounts'+accountScope.sql+' ORDER BY id').all(...accountScope.params) as RecordRow[];
 const creatorMap=new Map(creators.map(c=>[c.id,c])),accountMap=new Map(accounts.map(a=>[a.id,a]));
 const acceptedTags=new Map<string,string[]>(),analyses=new Map<string,RecordRow[]>();
 const ownerIds=pageFacts?[...new Set<string>([...pageFacts.flatMap(f=>f.creator_id?[f.creator_id]:[]),...accounts.map(a=>a.creator_id)])]:creatorId?[creatorId]:input.creatorIds;
 const historyScope=page?`WHERE a.creator_id IN (WITH RECURSIVE family(id) AS (
   SELECT value FROM json_each(?) UNION SELECT m.old_id FROM merge_redirects m JOIN family ON m.new_id=family.id WHERE m.entity_type='creator'
 ) SELECT id FROM family)`:'';
 if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='ai_creator_analyses'").get())for(const row of db.prepare(`SELECT a.*,r.created_at analysed_at FROM ai_creator_analyses a JOIN ai_analysis_runs r ON r.id=a.run_id ${historyScope} ORDER BY r.created_at DESC,r.rowid DESC,a.rowid DESC`).all(...(page?[JSON.stringify([...creatorMap.keys()])]:[])) as RecordRow[]){
  const id=currentCreator(row.creator_id)!,list=analyses.get(id)??[];list.push(row);analyses.set(id,list);
  if(row.status==='ready')acceptedTags.set(id,[...new Set([...(acceptedTags.get(id)??[]),...readJson<string[]>(row.accepted_tags_json,[])])]);
 }
 const tagged=input.dataset==='source'||input.dataset==='suppliers'?undefined:currentAccountTags(db,id=>currentCreator(id)!,ownerIds);
 const now=new Date();
 const byCreator=new Map<string,RecordRow[]>();for(const a of accounts){const list=byCreator.get(a.creator_id)??[];list.push(a);byCreator.set(a.creator_id,list);}
 const orgs=db.prepare('SELECT o.*,p.profile_json FROM organizations o LEFT JOIN supplier_profiles p ON p.organization_id=o.id'+orgScope.sql+' ORDER BY o.updated_at DESC,o.id').all(...orgScope.params) as RecordRow[];
 const orgMap=new Map(orgs.map(o=>[o.id,o]));
 let rows:LibraryRow[]=[];
 const feishuHeaders=page?page.feishuHeaders:feishuBusinessHeaders(db,input.dataset);
 function addSystemStatus(key:string,label:string,type:LibraryColumnType,visible:boolean){
  add(key,feishuHeaders?.includes(label)?'系统 · '+label:label,type,visible);
 }
 function creatorColumns(current=false){
  addSystemStatus('aiCurrentTags','最新 AI 标签','text',true);addSystemStatus('aiTaggedAt','最近打标时间','date',true);addSystemStatus('aiTagState','AI 打标状态','text',false);
  add('aiTags','历史已采用标签（全部任务）','text',false);
  add('latestAnalysisTags','旧核验任务已采用标签','text',false);
  add('analysisState','旧核验任务状态','text',false);add('lastAnalyzedAt','旧核验任务时间','date',false);add('analysisCount','旧核验任务次数','number',false);
  for(const [key,label,type,visible] of [['displayName','达人昵称','text',true],['aliases','别名','text',false],['tags','原表／人工分类','text',true],['note','达人备注','text',false],['assetStatus','资源状态','text',false],['archived','已归档','boolean',false],['platform','平台','text',true],['namespace','ID类型','text',false],['platformUserId','平台ID','text',true],['profileUrl','主页链接','link',true],['nickname','账号昵称','text',false],['followers','粉丝数（人）','number',true],['followersObservedAt','粉丝观察日期','date',false]] as const)add(key,current&&['note','followers','followersObservedAt'].includes(key)?`当前${label}`:label,type,visible);
 }
 function creatorValues(c?:RecordRow,a?:RecordRow):Record<string,LibraryValue>{
  const history=analyses.get(c?.id)??[],last=history[0],results=readJson<{verdict:string}[]>(last?.results_json,[]);
  const state=!last?'未分析':last.status==='ready'&&results.some(r=>r.verdict==='match'||r.verdict==='not_match')?'有历史结果':'待复核';
  return {aiTags:acceptedTags.get(c?.id)??[],latestAnalysisTags:last?.status==='ready'?readJson<string[]>(last.accepted_tags_json,[]):[],analysisState:state,lastAnalyzedAt:last?.analysed_at??null,analysisCount:history.length,displayName:c?.display_name??null,aliases:value(readJson(c?.aliases,[])),tags:value(readJson(c?.tags,[])),note:c?.note??null,assetStatus:c?.asset_status??null,archived:c?!!c.archived:null,platform:a?.platform??null,namespace:a?.namespace??null,platformUserId:a?.platform_user_id??null,profileUrl:a?.profile_url??null,nickname:a?.nickname??null,followers:a?.followers??null,followersObservedAt:a?.followers_observed_at??null};
 }
 const rowAccounts=new Map<string,string|undefined>();
 let originalColumns:LibraryColumn[]=[];
 if(input.dataset==='source'){
  for(const [key,label,type] of [['sourceFile','来源文件','text'],['sourceSheet','来源工作表','text'],['sourceRow','原始行号','number'],['importedAt','导入时间','date']] as const)add(key,label,type);
  rows=scopedSources.map(s=>{const values:Record<string,LibraryValue>={sourceFile:s.file_name,sourceSheet:s.sheet,sourceRow:s.row_no,importedAt:s.imported_at};for(const [k,v] of Object.entries(s.raw))values[`original:${k}`]=value(v);return {id:s.id,creatorId:s.refs.creatorId,organizationId:s.refs.organizationId,values};});
 }else if(input.dataset==='creators'){
  creatorColumns();
  for(const c of creators)for(const a of byCreator.get(c.id)??[undefined]){const row={id:a?.id??c.id,creatorId:c.id,values:creatorValues(c,a)};rows.push(row);rowAccounts.set(row.id,a?.id);}
 }else if(input.dataset==='suppliers'){
  add('name','供应商名称');add('type','机构类型');add('note','备注');
  rows=orgs.map(o=>{const values:Record<string,LibraryValue>={name:o.name,type:o.type,note:o.note};for(const [k,v] of Object.entries(object(o.profile_json)))values[`profile:${k}`]=value(v);return {id:o.id,organizationId:o.id,values};});
 }else{
  creatorColumns(true);
  const factVisible:Record<string,string[]>={cooperation:['projectName','dateValue','price','contentType','organizationName','workUrl'],submission:['projectName','dateValue','price','contentType','organizationName'],case:['title','projectName','workUrl','reason','factTags'],review:['title','dateValue','reason','subject','sentiment','scope']};
  for(const [key,label,type] of [['title','记录标题','text'],['projectName','项目名称','text'],['dateValue','记录日期','date'],['datePrecision','日期精度','text'],['price','历史价格（元）','number'],['rebate','返点比例（0–1）','number'],['workUrl','作品链接','link'],['reason','原因/说明','text'],['factTags','记录标签','text'],['organizationName','关联供应商','text'],['contentType','内容形式','text'],['taxBasis','税口径','text'],['subject','评价对象','text'],['sentiment','评价类别','text'],['scope','适用范围','text'],['contactName','历史商务名称','text'],['declaredCount','来源声明次数','number']] as const)add(key,label,type,factVisible[input.dataset]?.includes(key)??false);
  const facts=pageFacts??db.prepare('SELECT * FROM resource_facts WHERE kind=? AND retracted_at IS NULL ORDER BY date_value DESC,created_at DESC,id').all(input.dataset) as RecordRow[];
  rows=facts.map(f=>{const values:Record<string,LibraryValue>={...creatorValues(creatorMap.get(f.creator_id),accountMap.get(f.account_id)),title:f.title,projectName:f.project_name,dateValue:f.date_value,datePrecision:f.date_precision,price:f.price_cents==null?null:f.price_cents/100,rebate:f.rebate,workUrl:f.work_url,reason:f.reason,factTags:value(readJson(f.tags,[])),organizationName:orgMap.get(f.organization_id)?.name??null};
   projectPayload(values,f.payload);
   rowAccounts.set(f.id,f.account_id);return {id:f.id,factId:f.id,creatorId:f.creator_id??undefined,organizationId:f.organization_id??undefined,values};});
 }
 if(input.dataset!=='source'){
  const feishu=feishuLibraryOrigins(db,input.dataset,rows,currentCreator,page?.ids,page?.pendingRowKeys);
  const provenance=new Map<string,RecordRow[]>();
  for(const source of sourceRecords){
   const ids=input.dataset==='creators'?[source.refs.creatorId]:input.dataset==='suppliers'?[source.refs.organizationId]:source.refs.factIds??[];
   for(const id of ids)if(id){const list=provenance.get(id);if(list)list.push(source);else provenance.set(id,[source]);}
  }
  const identityColumns=new Map<string,{profile:number[];platform:number[]}>();
  if(tagged)for(const row of rows){
   if(!row.creatorId&&!row.factId)continue;
   const profiles:string[]=[],platforms:string[]=[];
   if(row.factId){
    const platform=row.values['payload:platform'];
    if(typeof platform==='string'&&platform.trim())platforms.push(platform);
    const origins=feishu.get(row.id)??[];
    for(const source of origins){
     let indices=identityColumns.get(source.sheetId);
     if(!indices){
      const headers=source.headers.map(h=>h.normalize('NFKC').replace(/\s+/gu,''));
      indices={profile:[],platform:[]};
      headers.forEach((header,i)=>{
       if(profileHeaders.includes(header))indices!.profile.push(i);
       if(platformHeaders.includes(header))indices!.platform.push(i);
      });
      identityColumns.set(source.sheetId,indices);
     }
     for(const i of indices.profile){const cell=source.cells[i]?.trim();if(cell)profiles.push(fullUrl(cell)||cell);}
     for(const i of indices.platform){const cell=source.cells[i]?.trim();if(cell)platforms.push(cell);}
    }
    if(!origins.length){
     const addOriginal=(cells:Record<string,unknown>,prefix:string)=>{
      for(const header of profileHeaders){const cell=cells[prefix+header];if(typeof cell==='string'&&cell.trim())profiles.push(fullUrl(cell.trim())||cell.trim());}
      for(const header of platformHeaders){const cell=cells[prefix+header];if(typeof cell==='string'&&cell.trim())platforms.push(cell.trim());}
     };
     addOriginal(row.values,'original:');
     for(const source of provenance.get(row.id)??[])addOriginal(source.raw,'');
    }
   }
   const explicit=rowAccounts.get(row.id);
   const account=platforms.every(p=>normalizePlatform(p).value==='xiaohongshu')?tagged.resolveAccount(row.creatorId,explicit,profiles):undefined;
   const style=account&&tagged.styleByAccount.get(account.id),note=account&&tagged.activityByAccount.get(account.id);
   const marker=noPublicationLabel(note,now),styles=style?.tags??[];
   if(account)row.tagAccountId=account.id;
   if(note)row.latestTagActivity=note;
   if(style||note)row.styleTags=styles;
   row.values.aiCurrentTags=marker?[...new Set([marker,...styles])]:styles;
   row.values.aiTaggedAt=style?.createdAt??null;
   const unassigned=row.factId&&row.creatorId&&!account?(explicit?'记录账号待核实':'仅关联达人，账号待核实'):'未打标';
   row.values.aiTagState=marker??(note?.activity==='unknown'?'已核对，近期发布情况未确定':note?.activity==='sample_no_recent'?'样本未见近期发布':style?'已打标':note?'已核对活跃情况':unassigned);
  }
  if(feishuHeaders&&!page){
   if(input.dataset==='creators'){
    originalColumns=feishuHeaders.map(label=>{
     const key=creatorSourceKey(label);
     return {key,label,type:infer(label,rows.map(row=>row.values[key]??null)),defaultVisible:false,origin:'original'};
    });
   }else{
    const keys=new Set(feishuHeaders.map(header=>'original:'+header));
    originalColumns=dynamicColumns(rows,key=>keys.has(key),false,feishuHeaders);
   }
  }
  if(page?.hasPending??rows.some(row=>row.values.identityStatus))addSystemStatus('identityStatus','身份核实情况','text',true);
  if(creatorId)rows=rows.filter(r=>r.creatorId===creatorId);
  if(creatorIds)rows=rows.filter(r=>!!r.creatorId&&creatorIds.has(currentCreator(r.creatorId)));
  if(input.sourceId){const allowed=new Set<string>();for(const s of scopedSources){if(input.dataset==='creators'&&s.refs.creatorId)allowed.add(s.refs.creatorId);if(input.dataset==='suppliers'&&s.refs.organizationId)allowed.add(s.refs.organizationId);for(const f of s.refs.factIds??[])allowed.add(f);}rows=rows.filter(r=>allowed.has(input.dataset==='creators'?r.creatorId!:r.id));}
  // All provenance is fetched once; no per-result database queries.
  for(const [key,label] of [['sourceSheet','来源工作表'],['sourceRow','原始行号'],['sourceNote','来源说明']] as const)add(key,label,'text',false);
  const notes=new Map<string,string[]>();if(!['creators','suppliers'].includes(input.dataset)){for(const s of db.prepare('SELECT fact_id,source_json FROM fact_sources'+(page?` WHERE fact_id IN ${selectedIds} ORDER BY rowid`:'')).all(...pageParams) as RecordRow[]){const source=object(s.source_json);const description=[source.note,source.fileName,source.sheet,source.row!=null?`第${source.row}行`:null,source.observedAt].filter(Boolean).join(' · ');if(description){const list=notes.get(s.fact_id)??[];list.push(description);notes.set(s.fact_id,list);}}}
  for(const r of rows){const p=provenance.get(input.dataset==='creators'?r.creatorId!:r.id)??[];for(const [key,col] of [['sourceSheet','sheet'],['sourceRow','row_no']] as const)r.values[key]=[...new Set(p.map(s=>String(s[col])))];r.values.sourceNote=notes.get(r.id)??[];}
  // Import receipts identify creators, not reliably individual accounts. These
  for(const r of rows){
   const refs=feishu.get(input.dataset==='creators'?r.creatorId!:r.id);
   if(!refs?.length)continue;
   r.values.sourceSheet=[...new Set([...(r.values.sourceSheet as string[]??[]),...refs.map(x=>x.title.trim())])];
   r.values.sourceRow=[...new Set([...(r.values.sourceRow as string[]??[]),...refs.map(x=>String(x.rowNo))])];
   if(r.values.identityStatus)r.values.sourceNote=['飞书原表 · 身份待核实'];
  }
  // are explicitly creator-level historical observations, never current account fields.
  if(input.dataset==='creators')for(const r of rows){
   const p=(provenance.get(r.creatorId!)??[]).filter(s=>!input.sourceId||s.sourceId===input.sourceId);
   for(const name of ['达人类型','后台链接']){
    const original=p.flatMap(s=>empty(s.raw[name])?[]:[text(value(s.raw[name]))]);
    if(!input.sourceId)for(const s of feishu.get(r.creatorId!)??[]){
     const v=s.cells[s.headers.findIndex(h=>h.trim()===name)];if(v?.trim())original.push(v);
    }
    if(original.length){add(`original:${name}`,`原表·${name}（达人历次来源）`,'text',true,'original');r.values[`original:${name}`]=[...new Set(original)];}
   }
  }
  if(input.dataset!=='suppliers'){
   const defs=db.prepare("SELECT * FROM custom_field_definitions WHERE entity_type IN ('creator','account') ORDER BY created_at,id").all() as RecordRow[];
   const customScope=restrict('entity_id',pageFacts?.flatMap(f=>[f.creator_id,f.account_id]));
   const custom=new Map<string,RecordRow>();for(const v of db.prepare('SELECT * FROM custom_field_values'+customScope.sql).all(...customScope.params) as RecordRow[])custom.set(JSON.stringify([v.field_id,v.entity_id]),v);
   for(const d of defs){const type:LibraryColumnType=['number','date','boolean'].includes(d.field_type)?d.field_type:'text';add(`custom:${d.id}`,`${input.dataset==='creators'?'':'当前'}${d.display_name}（${d.entity_type==='account'?'账号':'达人'}${d.active?'':'·已停用'}）`,type,false,'custom');
    for(const r of rows){const entityId=d.entity_type==='account'?rowAccounts.get(r.id):r.creatorId;const v=entityId?custom.get(JSON.stringify([d.id,entityId])):undefined;let val:LibraryValue=null;if(v){val=d.field_type==='number'?v.value_number:d.field_type==='date'?v.value_date:d.field_type==='boolean'?(v.value_boolean==null?null:!!v.value_boolean):d.field_type==='multi_select'?value(readJson(v.value_json,[])):v.value_text;}r.values[`custom:${d.id}`]=val;}
   }
  }
 }
 if(input.dataset!=='source')for(const r of rows)for(const [key,mapping] of Object.entries(labels)){const v=r.values[key];if(typeof v==='string'&&Object.hasOwn(mapping,v))r.values[key]=mapping[v];}
 // Discover every column in the selected data scope before text/field filters and pagination.
 for(const c of originalColumns)add(c.key,c.label,c.type,c.defaultVisible,c.origin);
 for(const c of page?.dynamic??dynamicColumns(rows,key=>!byKey.has(key),input.dataset==='source'))add(c.key,c.label,c.type,c.defaultVisible,c.origin);
 return {rows,columns,sources:input.dataset==='source'?sources:[],byKey,feishuHeaders,currentCreator};
}
function comparison(f:LibraryFilter,column:LibraryColumn):(v:LibraryValue|undefined)=>boolean {
 if(f.op==='empty')return empty;if(f.op==='not_empty')return v=>!empty(v);
 if(f.value===undefined||!f.value.trim())throw err.validation(`请填写“${column.label}”的筛选值`);
 const range=['gt','gte','lt','lte'].includes(f.op);
 if(range&&!['number','date'].includes(column.type))throw err.validation(`“${column.label}”不支持大小比较`);
 let expected:string|number|boolean=f.value.trim();
 if(column.type==='number'){if(!numeric.test(expected)||!Number.isFinite(Number(expected)))throw err.validation(`“${column.label}”需要数字`);expected=Number(expected);}
 if(column.type==='boolean'){if(!['true','false','是','否','1','0'].includes(String(expected)))throw err.validation(`“${column.label}”需要是或否`);expected=['true','是','1'].includes(String(expected));}
 if(column.type==='date'&&f.op!=='contains'&&!validDate(String(expected)))throw err.validation(`“${column.label}”需要有效日期`);
 if(f.op==='contains'&&['number','boolean'].includes(column.type))throw err.validation(`“${column.label}”不支持包含比较`);
 return v=>{
  if(empty(v))return false;
  if(f.op==='contains')return (Array.isArray(v)?v:[v]).some(x=>text(x).toLocaleLowerCase().includes(String(expected).toLocaleLowerCase()));
  // Mixed original columns are presented as text, but keep their raw cell types.
  // Normalize only the comparison operand; numeric/boolean typed columns retain
  // their strict typed comparison and array values retain exact membership.
  const actual=column.type==='number'?Number(v):['text','link'].includes(column.type)&&!Array.isArray(v)?text(v).trim():v;
  if(column.type==='number'&&!Number.isFinite(actual as number))return false;
  const equal=Array.isArray(actual)?actual.some(x=>x.trim()===expected):actual===expected;
  if(f.op==='eq')return equal;if(f.op==='neq')return !equal;
  if(f.op==='gt')return actual!>expected;if(f.op==='gte')return actual!>=expected;if(f.op==='lt')return actual!<expected;return actual!<=expected;
 };
}
function matchRows(data:ReturnType<typeof assemble>,input:LibraryQuery){
 const totalBeforeFilter=data.rows.length;
 const checks=(input.filters??[]).map(f=>{const col=data.byKey.get(f.field);if(!col)throw err.validation(`筛选字段不存在：${f.field}`);return {field:f.field,test:comparison(f,col)};});
 if(input.sort&&!data.byKey.has(input.sort.field))throw err.validation(`排序字段不存在：${input.sort.field}`);
 const q=input.q?.trim().toLocaleLowerCase();let rows=data.rows.filter(r=>(!q||Object.values(r.values).some(v=>text(v).toLocaleLowerCase().includes(q)))&&(!checks.length||(input.match==='any'?checks.some(c=>c.test(r.values[c.field])):checks.every(c=>c.test(r.values[c.field])))));
 if(input.sort){const {field,direction}=input.sort;const type=data.byKey.get(field)!.type;rows=rows.sort((a,b)=>{const x=a.values[field],y=b.values[field];if(empty(x)||empty(y))return empty(x)===empty(y)?a.id.localeCompare(b.id):empty(x)?1:-1;const order=type==='number'?Number(x)-Number(y):type==='boolean'?Number(x)-Number(y):text(x).localeCompare(text(y),'zh-CN');return order===0?a.id.localeCompare(b.id):direction==='asc'?order:-order;});}
 return {...data,rows,totalBeforeFilter};
}
function libraryGrain(dataset:LibraryQuery['dataset']) {
 return dataset==='feishu'?'每行对应上次成功更新的飞书原表记录':dataset==='source'?'每行是一条已提交的底表原始记录':dataset==='creators'?'每行是一个达人账号；无账号的达人保留一行':dataset==='suppliers'?'每行是一个供应商':'每行是一条独立历史记录；条件在同一条记录内匹配';
}
function libraryPage(input:LibraryQuery,data:ReturnType<typeof matchRows>):LibraryResult {
 const page=input.page??1,pageSize=input.pageSize??30;
 return {columns:data.columns,...(data.feishuHeaders?{feishuHeaders:data.feishuHeaders}:{}),items:data.rows.slice((page-1)*pageSize,page*pageSize),total:data.rows.length,totalBeforeFilter:data.totalBeforeFilter,page,pageSize,sources:data.sources,grain:libraryGrain(input.dataset)};
}
/** Count identities over the same matched rows as the result, before pagination. */
type QueryConditions = Pick<LibraryQuery,'q'|'filters'|'match'|'sort'|'page'|'pageSize'>;
export function prepareLibraryEvidence(db:Db,scope:LibraryQuery){
 validate(scope);
 const snapshot=db.transaction(()=>assemble(db,scope))();
 return ({q,filters,match,sort,page,pageSize}:QueryConditions)=>{
  const input={...scope,q,filters,match,sort,page,pageSize};
  validate(input);
  const data=matchRows(snapshot,input);
  const creators=new Set<string>();
  let unlinkedRows=0;
  for(const row of data.rows){
   if(row.creatorId)creators.add(data.currentCreator(row.creatorId)!);
   else unlinkedRows++;
  }
  return {result:libraryPage(input,data),creatorCount:creators.size,unlinkedRows};
 };
}
export function queryLibraryEvidence(db:Db,input:LibraryQuery){
 return prepareLibraryEvidence(db,input)(input);
}
/** Full local projection for reading related records without paging through the same table. */
export function queryLibrarySnapshot(db:Db,input:LibraryQuery):{columns:LibraryColumn[];rows:LibraryRow[]}{
 validate(input);
 const {columns,rows}=matchRows(assemble(db,input),input);
 return {columns,rows};
}
// Keep only the most recently opened field. Typing in its value search reuses the counts.
const lastFilterValues=new WeakMap<Db,{revision:string;key:string;values:LibraryFilterValues['values']}>();
export function libraryFilterValues(db:Db,input:LibraryFilterValuesInput):LibraryFilterValues {
 const {query,field,search='',limit=40}=input??{};
 validate(query);
 if(query.dataset==='source'||query.sourceId)throw err.validation('请选择飞书工作表或业务表');
 if(typeof field!=='string'||!field||field.length>1000||typeof search!=='string'||search.length>200||!Number.isInteger(limit)||limit<1||limit>200)throw err.validation('筛选选项参数无效');
 const scope={...query,sort:undefined,page:undefined,pageSize:undefined};
 const key=JSON.stringify([scope,field]);
 const alreadyInTransaction=db.inTransaction;
 const options=db.transaction(()=>{
  const revision=dataRevision(db);
  const cached=lastFilterValues.get(db);
  if(!alreadyInTransaction&&cached?.revision===revision&&cached.key===key)return cached.values;
  const {columns,rows}=queryLibrarySnapshot(db,scope);
  if(!columns.some(column=>column.key===field))throw err.validation('此表没有所选字段');
  const counts=new Map<string,number>();
  for(const row of rows){
   const cell=row.values[field];
   const rowValues=new Set((Array.isArray(cell)?cell:[cell]).filter(v=>!empty(v)).map(v=>String(v).trim()));
   for(const value of rowValues)counts.set(value,(counts.get(value)??0)+1);
  }
  const values=Array.from(counts,([value,count])=>({value,count})).sort((a,b)=>b.count-a.count||a.value.localeCompare(b.value,'zh-CN'));
  if(!alreadyInTransaction)lastFilterValues.set(db,{revision,key,values});
  return values;
 })();
 const term=search.trim().toLocaleLowerCase();
 const matches=term?options.filter(item=>item.value.toLocaleLowerCase().includes(term)):options;
 return {values:matches.slice(0,limit),more:matches.length>limit};
}
export function queryLibrary(db:Db,input:LibraryQuery):LibraryResult {
 validate(input);
 const page=input.page??1,pageSize=input.pageSize??30;
 const grain=libraryGrain(input.dataset);
 const useOriginalPages=canReadFeishuSubmissionPage(input);
 if(!db.inTransaction&&(supportsSubmissionPage(input)||useOriginalPages)){
  return db.transaction(()=>{
   const catalog=submissionIndex(db);
   const {ids,total,totalBeforeFilter}=useOriginalPages?catalog.originalPages.page(input,comparison):catalog.index.page(input);
   const pendingRowKeys=ids.flatMap(id=>catalog.pendingKeys.get(id)??[]);
   const data=assemble(db,input,{ids,pendingRowKeys,dynamic:catalog.dynamic,hasPending:catalog.hasPending,feishuHeaders:catalog.feishuHeaders});
   const byId=new Map(data.rows.map(row=>[row.id,row]));
   return {columns:data.columns,...(data.feishuHeaders?{feishuHeaders:data.feishuHeaders}:{}),items:ids.map(id=>byId.get(id)!),total,totalBeforeFilter,page,pageSize,sources:data.sources,grain};
  })();
 }
 return libraryPage(input,matchRows(assemble(db,input),input));
}
export async function exportLibrary(db:Db,input:LibraryExportInput):Promise<Buffer>{
 validate(input);
 const data=matchRows(assemble(db,input),input);
 if(!Array.isArray(input.columns)||!input.columns.length||input.columns.length>1000||new Set(input.columns).size!==input.columns.length)throw err.validation('请选择1至1000个不重复的导出列');
 const columns=input.columns.map(key=>{const col=data.byKey.get(key);if(!col)throw err.validation(`导出字段不存在：${key}`);return col;});
 if(data.rows.length>1_000_000)throw err.validation('导出超过100万行，请缩小范围');
 const book=new ExcelJS.Workbook();const sheet=book.addWorksheet('筛选结果');sheet.columns=columns.map(c=>({header:c.label,key:c.key,width:24}));sheet.views=[{state:'frozen',ySplit:1}];
 for(const r of data.rows){const row=sheet.addRow(columns.map(c=>{const v=r.values[c.key];if(v==null)return null;const url=safeLink(v);if(url)return {text:url,hyperlink:url};if(c.type==='number')return typeof v==='number'?v:text(v);if(typeof v==='boolean')return v?'是':'否';return text(v);}));for(let i=0;i<columns.length;i++){const c=columns[i];if(c.type==='text')row.getCell(i+1).numFmt='@';if(c.key==='price')row.getCell(i+1).numFmt='0.00';}}
 sheet.autoFilter={from:{row:1,column:1},to:{row:Math.max(1,sheet.rowCount),column:columns.length}};return Buffer.from(await book.xlsx.writeBuffer());
}
