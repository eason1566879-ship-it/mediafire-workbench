import type {Db} from '../db/connection.js';
import type {LibraryColumnPreferences,LibraryDataset,LibraryQuery,LibrarySavedView,LibraryViewConfig} from '../domain/library-contracts.js';
import {feishuSortSourceKey} from '../domain/feishu-source.js';
import {queryLibrary} from './rd1-library.js';
import {err} from '../domain/errors.js';
import {newId,nowIso} from '../domain/ids.js';
import {command,requireText} from './rd1-core.js';
const datasets=new Set(['creators','suppliers','cooperation','submission','case','review','source','feishu']);
function preferenceKey(dataset:string){
 if(!datasets.has(dataset))throw err.validation('资源库数据范围无效');
 return 'library-columns:'+dataset;
}
function validColumnKey(key:unknown):key is string{
 return typeof key==='string'&&key.trim().length>0&&key.length<=600;
}
export function getLibraryColumnPreferences(db:Db,dataset:string):LibraryColumnPreferences|null{
 const row=db.prepare('SELECT value_json FROM ui_drafts WHERE key=?').pluck().get(preferenceKey(dataset)) as string|undefined;
 return row?JSON.parse(row):null;
}
export function saveLibraryColumnPreferences(db:Db,dataset:string,value:LibraryColumnPreferences):LibraryColumnPreferences{
 const key=preferenceKey(dataset);
 if(!value||typeof value.allColumns!=='boolean'||!Array.isArray(value.columns)||value.columns.length>1000||
    !value.columns.every(validColumnKey)||new Set(value.columns).size!==value.columns.length)
  throw err.validation('显示列设置无效');
 if(!value.widths||typeof value.widths!=='object'||Array.isArray(value.widths)||Object.keys(value.widths).length>1000||
    Object.entries(value.widths).some(([k,w])=>!validColumnKey(k)||!Number.isFinite(w)||w<80||w>800))
  throw err.validation('列宽须在 80 至 800 之间');
 const preference={columns:value.columns,widths:value.widths,allColumns:value.allColumns};
 writePreference(db,key,preference);
 return preference;
}
function writePreference(db:Db,key:string,value:object){
 db.prepare(`INSERT INTO ui_drafts(key,value_json,version,updated_at) VALUES(?,?,1,?)
  ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,version=ui_drafts.version+1,updated_at=excluded.updated_at
  WHERE ui_drafts.value_json<>excluded.value_json`).run(key,JSON.stringify(value),nowIso());
}
type Sort=NonNullable<LibraryQuery['sort']>;
type SortScope={sheetId?:unknown;sourceKey?:unknown};
function sortPreferenceScope(db:Db,dataset:string,{sheetId,sourceKey}:SortScope){
 if(!datasets.has(dataset)||dataset==='source')throw err.validation('请选择可用的资源表');
 if(dataset!=='feishu'){
  if(sheetId!==undefined||sourceKey!==undefined)throw err.validation('仅飞书原表支持工作表范围');
  return {key:'library-sort:'+dataset,hasField:(field:string)=>queryLibrary(db,{dataset:dataset as LibraryDataset,pageSize:1}).columns.some(c=>c.key===field)};
 }
 if(typeof sheetId!=='string'||!sheetId||typeof sourceKey!=='string'||!sourceKey)throw err.validation('请选择已同步的飞书工作表');
 const current=db.prepare('SELECT workbook_key,synced_url FROM feishu_source WHERE id=1').get() as {workbook_key:string|null;synced_url:string|null};
 if(sourceKey!==feishuSortSourceKey(current.workbook_key,current.synced_url))throw err.conflict('飞书数据源已更换，请刷新后重新排序');
 const headers=db.prepare('SELECT headers_json FROM feishu_sheets WHERE sheet_id=?').pluck().get(sheetId) as string|undefined;
 if(!headers)throw err.conflict('飞书工作表已变更，请重新选择');
 const fields=new Set((JSON.parse(headers) as string[]).map(header=>'original:'+header));
 return {key:'library-sort:feishu:'+sourceKey+':'+sheetId,hasField:(field:string)=>fields.has(field)};
}
export function getLibrarySortPreference(db:Db,dataset:string,scope:SortScope={}):{sort:Sort|null}{
 const {key,hasField}=sortPreferenceScope(db,dataset,scope);
 const raw=db.prepare('SELECT value_json FROM ui_drafts WHERE key=?').pluck().get(key) as string|undefined;
 if(!raw)return {sort:null};
 const {sort}=JSON.parse(raw) as {sort:Sort|null};
 return {sort:sort&&hasField(sort.field)?sort:null};
}
export function saveLibrarySortPreference(db:Db,dataset:string,scope:SortScope,value:{sort:Sort|null}){
 const {key,hasField}=sortPreferenceScope(db,dataset,scope);
 if(value?.sort===null){
  db.prepare('DELETE FROM ui_drafts WHERE key=?').run(key);
  return {sort:null};
 }
 const sort=value?.sort;
 if(!sort||!validColumnKey(sort.field)||!['asc','desc'].includes(sort.direction)||!hasField(sort.field))throw err.validation('排序字段或方向无效，请重新选择');
 const result={sort:{field:sort.field,direction:sort.direction}};
 writePreference(db,key,result);
 return result;
}
function validateConfig(config:LibraryViewConfig){
 if(!config||typeof config!=='object'||JSON.stringify(config).length>64000)throw err.validation('视图配置无效或过大');
 const q=config.query;
 if(!q||!datasets.has(q.dataset))throw err.validation('视图数据范围无效');
 if(!Array.isArray(config.columns)||!config.columns.length||config.columns.length>1000||config.columns.some(c=>typeof c!=='string'||!c||c.length>600)||new Set(config.columns).size!==config.columns.length)throw err.validation('请选择有效且不重复的显示列');
 if(q.match!==undefined&&!['all','any'].includes(q.match))throw err.validation('筛选组合无效');
 if(q.filters!==undefined&&(!Array.isArray(q.filters)||q.filters.length>50||q.filters.some(f=>!f||typeof f.field!=='string'||!f.field||!['contains','eq','neq','gt','gte','lt','lte','empty','not_empty'].includes(f.op)||(f.value!==undefined&&typeof f.value!=='string'))))throw err.validation('筛选条件无效');
 if(q.sort&&(!q.sort.field||typeof q.sort.field!=='string'||!['asc','desc'].includes(q.sort.direction)))throw err.validation('排序无效');
 for(const value of [q.q,q.sourceId,q.creatorId,q.feishuSheetId,q.feishuRowKey])if(value!==undefined&&(typeof value!=='string'||value.length>2000))throw err.validation('查询范围无效');
 if(q.feishuSheetId!==undefined&&q.dataset!=='feishu')throw err.validation('工作表范围仅适用于飞书原表');
 if(q.creatorIds!==undefined&&(!Array.isArray(q.creatorIds)||q.creatorIds.length>100||q.creatorIds.some(id=>typeof id!=='string'||!id.trim()||id.length>200)))throw err.validation('名单范围无效');
 for(const [n,max] of [[q.page,10000000],[q.pageSize,100]] as const)if(n!==undefined&&(!Number.isInteger(n)||n<1||n>max))throw err.validation('分页无效');
 if(config.widths!==undefined&&(!config.widths||Array.isArray(config.widths)||typeof config.widths!=='object'||Object.values(config.widths).some(n=>!Number.isFinite(n)||n<80||n>800)))throw err.validation('列宽应为80至800');
}
type Row={id:string;name:string;config_json:string;version:number;updated_at:string};
function fromRow(r:Row):LibrarySavedView{return {id:r.id,name:r.name,config:JSON.parse(r.config_json),version:r.version,updatedAt:r.updated_at};}
export function listLibraryViews(db:Db):LibrarySavedView[]{return (db.prepare('SELECT * FROM library_views ORDER BY updated_at DESC,id').all() as Row[]).map(fromRow);}
export function saveLibraryView(db:Db,input:{id?:string;version?:number;name:string;config:LibraryViewConfig;idempotencyKey:string}):LibrarySavedView{
 const name=requireText(input.name,'视图名称');if(name.length>80)throw err.validation('视图名称最多80字');validateConfig(input.config);
 return command(db,input.idempotencyKey,{action:'saveLibraryView',...input},()=>{
  const id=input.id??newId('view');const old=db.prepare('SELECT * FROM library_views WHERE id=?').get(id) as Row|undefined;
  if(input.id&&!old)throw err.notFound('视图不存在');
  if(old&&old.version!==input.version)throw err.conflict('视图已更新，请重新加载后保存');
  const updatedAt=nowIso(),version=(old?.version??0)+1;
  db.prepare('INSERT INTO library_views(id,name,config_json,version,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,config_json=excluded.config_json,version=excluded.version,updated_at=excluded.updated_at').run(id,name,JSON.stringify(input.config),version,updatedAt);
  return {id,name,config:input.config,version,updatedAt};
 });
}
export function deleteLibraryView(db:Db,id:string,input:{version:number;idempotencyKey:string}):{id:string}{
 return command(db,input.idempotencyKey,{action:'deleteLibraryView',id,...input},()=>{
  const old=db.prepare('SELECT version FROM library_views WHERE id=?').get(id) as {version:number}|undefined;
  if(!old)throw err.notFound('视图不存在');if(old.version!==input.version)throw err.conflict('视图已更新，请重新加载后删除');
  db.prepare('DELETE FROM library_views WHERE id=?').run(id);return {id};
 });
}
