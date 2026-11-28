import type {Db} from '../db/connection.js';
import {AppError,err} from '../domain/errors.js';
import {parseFeishuSource} from '../domain/feishu-source.js';
import {newId,nowIso} from '../domain/ids.js';
import {projectSheetCellUnavailable} from '../domain/project-sheet-contracts.js';
import type {ProjectSheetChange,ProjectSheetInput,ProjectSheetMapping,ProjectSheetPreview,ProjectSheetRow,ProjectSheetScope,ProjectSheetSource,ProjectSheetView} from '../domain/project-sheet-contracts.js';
import {readFeishuWorkbook,feishuColumnName,type FeishuSnapshot} from './feishu-client.js';
import {readFeishuWorkbookWithCli,getFeishuCliStatus} from './feishu-cli.js';
import {feishuCredentialSource,loadFeishuCredentials} from './feishu-credentials.js';
import {headerLayout} from './feishu-sync.js';
import {checkMapping,creatorLookup,projectFacts,refreshMapping,rowProfileKey,suggestedMapping} from './project-sheet-facts.js';

type Sheet=FeishuSnapshot & {sheetId:string; hidden?:boolean};
type Target=ReturnType<typeof parseFeishuSource>;
type Reader=(target:Target)=>Promise<{title?:string;spreadsheetToken?:string;sheets:Sheet[]}>;
type SavedRow=ProjectSheetRow;
type SavedChange=ProjectSheetChange & {creatorId:string|null};
type StoredSource={
 id:string;projectId:string;projectName:string;url:string;sheetId:string;sheetTitle:string;workbookTitle:string|null;
 headersJson:string;mappingJson:string;scopeJson:string|null;syncedAt:string;lastAttemptAt:string|null;lastError:string|null;version:number;
};
const sourceQuery='SELECT s.id,s.project_id projectId,p.name projectName,s.url,s.sheet_id sheetId,s.sheet_title sheetTitle,s.workbook_title workbookTitle,s.headers_json headersJson,s.mapping_json mappingJson,s.scope_json scopeJson,s.synced_at syncedAt,s.last_attempt_at lastAttemptAt,s.last_error lastError,s.version FROM project_sheet_sources s JOIN projects p ON p.id=s.project_id';
const active=new WeakMap<Db,Set<string>>();
export const isProjectSheetSyncing=(db:Db)=>!!active.get(db)?.size;
function lock(db:Db,key:string) {
 const group=active.get(db)??new Set<string>();
 if(group.has(key))throw err.state('这张项目表正在读取，请稍后查看。');
 group.add(key);active.set(db,group);
 return ()=>group.delete(key);
}

function sourceDetails(s:StoredSource):ProjectSheetSource{
 const {headersJson,mappingJson,scopeJson,...source}=s;
 return {...source,headers:JSON.parse(headersJson),mapping:JSON.parse(mappingJson),scope:scopeJson?JSON.parse(scopeJson):null};
}
export function listProjectSheetSources(db:Db,projectId?:string):ProjectSheetSource[]{
 const query=sourceQuery+(projectId===undefined?'':' WHERE s.project_id=?')+' ORDER BY p.name,s.sheet_title,s.id';
 return (db.prepare(query).all(...(projectId===undefined?[]:[projectId])) as StoredSource[]).map(sourceDetails);
}
function projectName(db:Db,id:string){
 const row=db.prepare('SELECT name FROM projects WHERE id=?').get(id) as {name:string}|undefined;
 if(!row)throw err.notFound('项目不存在。');
 return row.name;
}
function writableProject(db:Db,projectId:string){
 const project=db.prepare('SELECT status FROM projects WHERE id=?').get(projectId) as {status:string}|undefined;
 if(!project)throw err.notFound('项目不存在。');
 if(project.status==='archived')throw err.state('项目已归档，提号表只读。');
}
function content(db:Db,id:string){
 const entry=db.prepare('SELECT rows_json,changes_json FROM project_sheet_sources WHERE id=?').get(id) as {rows_json:string;changes_json:string};
 return {rows:JSON.parse(entry.rows_json) as SavedRow[],changes:JSON.parse(entry.changes_json) as SavedChange[]};
}
function creatorContent(db:Db,sourceId:string,creatorId:string){
 const getEntries=(field:'rows_json'|'changes_json')=>(db.prepare(
   "SELECT item.value FROM project_sheet_sources s, json_each(s."+field+") item WHERE s.id=? AND json_extract(item.value,'$.creatorId')=?"
 ).all(sourceId,creatorId) as {value:string}[]).map(entry=>JSON.parse(entry.value));
 return {rows:getEntries('rows_json') as SavedRow[],changes:getEntries('changes_json') as SavedChange[]};
}
export function projectSheetView(db:Db,filter:{projectId?:string;creatorId?:string}={}):ProjectSheetView{
 const view:ProjectSheetView={sources:[],rows:[],changes:[]};
 for(const source of listProjectSheetSources(db,filter.projectId)){
   const {rows:matching,changes:recent}=filter.creatorId===undefined?content(db,source.id):creatorContent(db,source.id,filter.creatorId);
   if(filter.creatorId!==undefined && !matching.length&&!recent.length)continue;
   view.sources.push(source);
   for(const r of matching)view.rows.push({...r,projectName:source.projectName});
   for(const c of recent)view.changes.push(c);
 }
 view.changes.sort((a,b)=>b.at.localeCompare(a.at));
 return view;
}
export function projectSheetAttention(db:Db,limit=50):ProjectSheetRow[]{
 const maximum=Number.isFinite(limit)?Math.min(200,Math.max(0,Math.trunc(limit))):50;
 const items=db.prepare("SELECT p.name, item.value FROM projects p JOIN project_sheet_sources s ON s.project_id=p.id, json_each(s.rows_json) item WHERE p.status='active' AND json_array_length(item.value,'$.attention')>0 ORDER BY s.synced_at DESC,s.id,CAST(item.key AS INTEGER) LIMIT ?").all(maximum) as {name:string;value:string}[];
 return items.map(item=>({...JSON.parse(item.value) as SavedRow,projectName:item.name}));
}

async function readBook(db:Db,target:Target,reader?:Reader){
 if(reader)return reader(target);
 const cli=await getFeishuCliStatus();
 if(cli.authorized)return readFeishuWorkbookWithCli(target,{projectCells:true});
 const credentials=db.prepare('SELECT credential_ref FROM feishu_source WHERE id=1').get() as {credential_ref:string|null};
 if(feishuCredentialSource(db.name,credentials.credential_ref)==='none')throw err.state(cli.message);
 return readFeishuWorkbook(target,loadFeishuCredentials(db.name,credentials.credential_ref),fetch,true);
}
function scopeFilter(scope:ProjectSheetScope|null|undefined,headers:string[]){
 if(scope==null)return null;
 if(typeof scope.field!=='string'||!headers.includes(scope.field)||typeof scope.value!=='string'||!scope.value.trim())throw err.validation('项目范围对应的列或值无效，请重新预览。');
 return {field:scope.field,value:scope.value.trim()};
}

function layout(sheet:Sheet,config:ProjectSheetMapping|undefined){
 const first=sheet.rows.findIndex(row=>row.some(cell=>cell.trim()));
 if(first<0)throw err.validation('这张工作表还没有表头。');
 // A caption above the actual headers is common in project workbooks.
 let headerRow=first;
 if(sheet.rows[first].filter(s=>s.trim()).length===1){
   const later=sheet.rows.slice(first+1,first+6).findIndex(row=>suggestedMapping(row).fields.name || (config?.fields.name && row.includes(config.fields.name)));
   if(later>=0)headerRow=first+1+later;
 }
 const {headers,bodyStart}=headerLayout(sheet,headerRow,true);
 let width=headers.length;
 for(const row of sheet.rows.slice(bodyStart))width=Math.max(width,row.length);
 const seen=new Set<string>();
 for(let i=0;i<width;i++){
   let name=headers[i]?.trim()?headers[i]:'列 '+feishuColumnName(i+1);
   while(seen.has(name))name+='（'+feishuColumnName(i+1)+'列）';
   seen.add(name);headers[i]=name;
 }
 return {headers,bodyStart};
}

async function inspect(db:Db,projectId:string,input:ProjectSheetInput,sourceId:string,previous:ProjectSheetSource|undefined,reader?:Reader){
 const title=projectName(db,projectId);
 const target=parseFeishuSource(input?.url);
 if(input.sheetId!==undefined && (typeof input.sheetId!=='string'||!/^[\w-]{1,100}$/.test(input.sheetId)))throw err.validation('工作表标识无效。');
 const book=await readBook(db,target,reader);
 if(!db.open)throw err.state('工作空间已切换。');
 const requestedId=input.sheetId??target.sheetId;
 const sheet=requestedId?book.sheets.find(s=>s.sheetId===requestedId):book.sheets.find(s=>!s.hidden)??book.sheets[0];
 if(!sheet)throw err.validation('工作表已移除或没有可用工作表，请重新选择。');
 const workbookKey=book.spreadsheetToken??('spreadsheetToken' in target?target.spreadsheetToken:null);
 const url=target.url.split('?')[0];
 const stored=db.prepare(sourceQuery+' WHERE s.project_id=? AND s.sheet_id=? AND (s.url=? OR s.workbook_key=?)').get(projectId,sheet.sheetId,url,workbookKey) as StoredSource|undefined;
 const known=stored?sourceDetails(stored):undefined;
 if(known && workbookKey){
   const identity=db.prepare('SELECT workbook_key FROM project_sheet_sources WHERE id=?').get(known.id) as {workbook_key:string|null};
   if(identity.workbook_key && identity.workbook_key!==workbookKey)throw err.state('该链接现在指向不同工作簿，请核对来源。上次成功的名单已保留。');
 }
 const {headers,bodyStart}=layout(sheet,input.mapping??known?.mapping);
 const keepMapping=previous??(input.mapping?undefined:known);
 const proposal=keepMapping?refreshMapping(keepMapping.mapping,keepMapping.headers,headers,sourceId!=='preview'):input.mapping??suggestedMapping(headers);
 const mapping=checkMapping(proposal,headers,!!keepMapping);
 const requestedScope=input.scope===undefined?known?.scope:input.scope;
 const scopeMissing=sourceId==='preview' && input.scope===undefined && requestedScope && !headers.includes(requestedScope.field);
 const scope=scopeFilter(scopeMissing?null:requestedScope,headers);
 const missing=Object.values(mapping.fields).filter(h=>!headers.includes(h));
 const warnings=missing.map(h=>'原列「'+h+'」已移除或改名，请核对字段对应。');
 if(scopeMissing)warnings.push('原项目范围列已改名，请重新选择项目范围。');
 if(!mapping.fields.name)warnings.push('请选择达人昵称对应的原列。');
 const lookup=creatorLookup(db);
 const baseUrl=target.url.split('?')[0]+'?sheet='+encodeURIComponent(sheet.sheetId);
 const rows:ProjectSheetRow[]=[];
 const flags=new Set<string>();
 sheet.rows.slice(bodyStart).forEach((cells,index)=>{
   if(!cells.some(cell=>cell.trim()))return;
   const values=Object.fromEntries(headers.map((key,i)=>[key,cells[i]??'']));
   if(scope && values[scope.field]?.trim()!==scope.value)return;
   const rowNo=bodyStart+index+1;
   const creatorId=lookup(values,mapping);
   const facts=projectFacts(values,mapping);
   const name=values[mapping.fields.name??'']?.trim();
   const hasName=!!name && !projectSheetCellUnavailable(name) && !/^#|^(?:小计|合计|总计|汇总|达人昵称)$/.test(name);
   const hasAccount=!!rowProfileKey(values,mapping)||!!creatorId;
   if(!hasName&&!hasAccount)return;
   for(const kind of ['confirmed','brand'] as const){
     const h=mapping.fields[kind];
     if(h && values[h]?.trim()==='1' && mapping.oneMeansYes?.[kind]===undefined)flags.add('「'+h+'」中的 1 需要确认含义。');
   }
   if(!creatorId)facts.attention.push('账号待关联');
   if(missing.length)facts.attention.push('原列有变更');
   rows.push({key:newId('psr'),projectId,projectName:title,sourceId:known?.id??sourceId,sheetTitle:sheet.title,rowNo,
     sourceUrl:baseUrl+'&range=A'+rowNo,creatorId,name:name&&!projectSheetCellUnavailable(name)?name:'第 '+rowNo+' 行',values,...facts});
 });
 return {known,workbookKey,sheets:book.sheets.map(s=>({id:s.sheetId,title:s.title})),sheetId:sheet.sheetId,sheetTitle:sheet.title,workbookTitle:book.title??null,headers,mapping,scope,
   warnings:[...warnings,...flags],total:rows.length,rows};
}

export async function previewProjectSheet(db:Db,projectId:string,input:ProjectSheetInput,reader?:Reader):Promise<ProjectSheetPreview>{
 const release=lock(db,newId('preview'));
 try{
   const result=await inspect(db,projectId,input,'preview',undefined,reader);
   const {known,workbookKey,...preview}=result;
   return {...preview,rows:result.rows.slice(0,8)};
 }finally{release();}
}

function recordIdentity(row:SavedRow,mapping:ProjectSheetMapping){
 const id=row.values[mapping.fields.recordId??'']?.trim();
 return id&&!id.startsWith('#')&&!projectSheetCellUnavailable(id)?id:null;
}
function groupKey(row:SavedRow,mapping:ProjectSheetMapping,counts:Map<string,number>) {
 const id=recordIdentity(row,mapping);
 if(id&&counts.get(id)===1)return 'record:'+id;
 const profile=rowProfileKey(row.values,mapping);
 if(profile)return 'profile:'+profile;
 if(row.creatorId)return 'creator:'+row.creatorId;
 return 'unlinked';
}

function byGroup(rows:SavedRow[],mapping:ProjectSheetMapping) {
 const groups=new Map<string,SavedRow[]>();
 const counts=new Map<string,number>();
 for(const r of rows){
   const id=recordIdentity(r,mapping);
   if(id)counts.set(id,(counts.get(id)??0)+1);
 }
 for(const r of rows){
   const key=groupKey(r,mapping,counts);
   const group=groups.get(key)??[];
   group.push(r);groups.set(key,group);
 }
 return groups;
}
function fingerprint(row:SavedRow,fieldKeys:Map<string,string>){
 const data=Object.entries(row.values).filter(([,v])=>v!=='')
   .map(([k,v])=>[fieldKeys.get(k)??'original:'+k,v]).sort(([a],[b])=>a<b?-1:a>b?1:0);
 return JSON.stringify(data);
}
const fieldKeys=(mapping:ProjectSheetMapping)=>new Map(Object.entries(mapping.fields).map(([k,h])=>[h,'field:'+k]));

function compareRows(old:SavedRow[],rows:SavedRow[],mapping:ProjectSheetMapping,previousMapping:ProjectSheetMapping,at:string):SavedChange[]{
 const changes:SavedChange[]=[];
 const prior=byGroup(old,previousMapping);
 const current=byGroup(rows,mapping);
 const oldKeys=fieldKeys(previousMapping),newKeys=fieldKeys(mapping);
 function event(row:SavedRow,kind:ProjectSheetChange['kind'],fields:string[]=[]){
   changes.push({sourceId:row.sourceId,projectId:row.projectId,key:row.key,name:row.name,creatorId:row.creatorId,kind,fields,at});
 }
 function pair(before:SavedRow,after:SavedRow){
   after.key=before.key;
   const keys=new Set([...Object.keys(before.values),...Object.keys(after.values)]);
   const fields=[...keys].filter(k=>(before.values[k]??'')!==(after.values[k]??''));
   if(fields.length||before.status!==after.status||before.creatorId!==after.creatorId)event(after,'updated',fields);
 }
 for(const key of new Set([...prior.keys(),...current.keys()])){
   const before=prior.get(key)??[],after=current.get(key)??[];
   const byValue=new Map<string,SavedRow[]>();
   for(const r of before){
     const signature=fingerprint(r,oldKeys), entries=byValue.get(signature)??[];
     entries.push(r);byValue.set(signature,entries);
   }
   const unpaired:SavedRow[]=[];
   for(const r of after){
     const same=byValue.get(fingerprint(r,newKeys))?.pop();
     if(same)pair(same,r);else unpaired.push(r);
   }
   const previous=[...byValue.values()].flat();
   if(key!=='unlinked'&&previous.length===1&&unpaired.length===1){pair(previous[0],unpaired[0]);continue;}
   for(const r of previous)event(r,'removed');
   for(const r of unpaired){
     if(previous.length)r.attention.push('本次记录关联待确认');
     event(r,'added');
   }
 }
 return changes;
}

async function save(db:Db,projectId:string,input:ProjectSheetInput,expected:ProjectSheetSource|undefined,refresh:boolean,reader?:Reader){
 writableProject(db,projectId);
 const url=parseFeishuSource(input?.url).url.split('?')[0];
 if(!input.sheetId)throw err.validation('请先选择要连接的工作表。');
 const initial=new Map((db.prepare('SELECT id,version FROM project_sheet_sources WHERE project_id=? AND sheet_id=?')
   .all(projectId,input.sheetId) as {id:string;version:number}[]).map(s=>[s.id,s.version]));
 const release=lock(db,JSON.stringify([projectId,url,input.sheetId]));
 const sourceId=expected?.id??newId('pss');
 const attempt=nowIso();
 try{
   const result=await inspect(db,projectId,input,sourceId,refresh?expected:undefined,reader);
   const compared=expected??result.known;
   if(compared && initial.get(compared.id)!==compared.version)throw err.state('这张项目表已被其他读取更新，请刷新后重试。');
   if(!refresh&&!result.mapping.fields.name)throw err.validation('请选择达人昵称对应的原列后再连接。');
   const timestamp=nowIso();
   db.transaction(()=>{
     writableProject(db,projectId);
     const existing=db.prepare('SELECT id,version FROM project_sheet_sources WHERE project_id=? AND (url=? OR workbook_key=?) AND sheet_id=?').get(projectId,url,result.workbookKey,result.sheetId) as {id:string;version:number}|undefined;
     if(existing?.id!==compared?.id||existing?.version!==compared?.version)throw err.state('这张项目表已更新，请刷新后重试。');
     // A shared sheet must have disjoint, explicit project ranges.
     const others=db.prepare('SELECT scope_json FROM project_sheet_sources WHERE (url=? OR workbook_key=?) AND sheet_id=? AND project_id<>?').all(url,result.workbookKey,result.sheetId,projectId) as {scope_json:string|null}[];
     for(const other of others){
       const scope:ProjectSheetScope|null=other.scope_json?JSON.parse(other.scope_json):null;
       if(!scope || !result.scope || scope.field!==result.scope.field || scope.value===result.scope.value)throw err.conflict('这张工作表已连接其他项目，请用同一项目列选择不同的值。');
     }
     const resolveCreator=creatorLookup(db,true);
     for(const row of result.rows){
       row.creatorId=resolveCreator(row.values,result.mapping);
       if(row.creatorId)row.attention=row.attention.filter(v=>v!=='账号待关联');
     }
     const previous=existing?content(db,existing.id):null;
     const diff=previous&&compared?compareRows(previous.rows,result.rows,result.mapping,compared.mapping,timestamp):[];
     const changes=diff.length?diff:previous?.changes??[];
     const values=[result.sheetTitle,result.workbookTitle,result.workbookKey,JSON.stringify(result.headers),JSON.stringify(result.mapping),result.scope?JSON.stringify(result.scope):null,JSON.stringify(result.rows),JSON.stringify(changes),timestamp,attempt];
     if(existing){
       db.prepare('UPDATE project_sheet_sources SET sheet_title=?,workbook_title=?,workbook_key=coalesce(?,workbook_key),headers_json=?,mapping_json=?,scope_json=?,rows_json=?,changes_json=?,synced_at=?,last_attempt_at=?,last_error=NULL,version=version+1 WHERE id=?').run(...values,existing.id);
     }else{
       db.prepare('INSERT INTO project_sheet_sources(sheet_title,workbook_title,workbook_key,headers_json,mapping_json,scope_json,rows_json,changes_json,synced_at,last_attempt_at,version,id,project_id,url,sheet_id) VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?,?,?)').run(...values,sourceId,projectId,url,result.sheetId);
     }
   }).immediate();
   return projectSheetView(db,{projectId});
 }catch(error){
   if(refresh && expected && db.open){
     const message=error instanceof AppError?error.message:'读取项目提号表失败，请重试。';
     db.prepare("UPDATE project_sheet_sources SET last_error=?,last_attempt_at=? WHERE id=? AND version=? AND EXISTS (SELECT 1 FROM projects p WHERE p.id=project_sheet_sources.project_id AND p.status<>'archived')").run(message,attempt,sourceId,expected.version);
   }
   throw error;
 }finally{release();}
}

export async function bindProjectSheet(db:Db,projectId:string,input:ProjectSheetInput,reader?:Reader):Promise<ProjectSheetView>{
 const target=parseFeishuSource(input?.url);
 const sheetId=input.sheetId??target.sheetId;
 const existing=listProjectSheetSources(db,projectId).find(s=>s.url===target.url.split('?')[0]&&s.sheetId===sheetId);
 return save(db,projectId,{...input,sheetId},existing,false,reader);
}
export async function syncProjectSheet(db:Db,projectId:string,sourceId:string,reader?:Reader):Promise<ProjectSheetView>{
 const source=listProjectSheetSources(db,projectId).find(s=>s.id===sourceId);
 if(!source)throw err.notFound('项目尚未连接该工作表。');
 return save(db,projectId,source,source,true,reader);
}
