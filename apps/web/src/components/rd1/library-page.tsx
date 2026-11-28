import {creatorProfileHeader} from '../../../../server/src/domain/creator-source-column';
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type SetStateAction } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Ellipsis, Search, Settings2, Sparkles, Plus, X } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { rd1, type FactKind, type Page, type ProjectDTO } from '@/lib/rd1-api';
import type { LibraryColumn, LibraryColumnPreferences, LibraryDataset, LibraryFilter, LibraryOperator, LibraryQuery, LibraryResult, LibraryRow, LibrarySavedView, LibraryValue, LibraryViewConfig } from '../../../../server/src/domain/library-contracts';
import { ErrorNotice, FactEditor, Field, HistoryList, ResourceEditor, Select, factNames, platformNames, useMutationKey, type HistoryFact } from './resource-detail';
import { SupplierEditor } from './supplier-detail';
import { FeishuSource, sameFeishuDocument, type FeishuSourceStatus, type FeishuSheet } from './feishu-source';
import { LibraryFind, type LibraryFindHandle } from './library-find';
import { LibraryQuickFilter } from './library-quick-filter';
import { finderSelection, projectPickerSelection } from './library-find-state';
import { TaggingDialog } from './tagging-dialog';
import { TagHistory } from './tag-history';
import {tagResultChangeEvent} from './tag-result-updates';
import {tagDate} from './tagging-state';
import {keepAbsentColumns,orderedAllColumns,resolveColumnView,useLibraryColumnPreferences,type ColumnView} from './library-column-preferences';
import {effectiveTableSort,tableSortPath,useTableSort,type TableSort} from './library-sort-preferences';
import { readCreatorNames } from './ai-workspace-draft';
import { safeProjectReturn } from './proposal-preparation';
import { safeResourceReturn, withResourceReturn, resourceReturnLabel, candidateReceiptUrl, type CandidateReceipt } from './resource-return';
import { businessPreferenceSort, columnDetailPath, creatorSelectionLabel, libraryPresentation, localDetailColumns, originalNameKind, rowIdentityName, sheetDatasets } from './library-sheet-columns';
export { libraryPresentation } from './library-sheet-columns';

const datasets: [Exclude<LibraryDataset,'source'>, string][] = [['feishu','飞书原表'],['creators','全部达人'],['cooperation','合作记录'],['submission','提报记录'],['case','优质案例'],['review','红黑榜'],['suppliers','供应商']];
export function FeishuSheetSelect({sheets,value,onChange}:{sheets:ReadonlyArray<Pick<FeishuSheet,'sheetId'|'title'|'total'|'hidden'>>;value:string;onChange:(id:string)=>void}){
 return <label className="inline-flex max-w-full items-center gap-2 text-xs"><span className="shrink-0 text-muted-foreground">工作表</span>
  <Select aria-label="飞书工作表" className="min-w-0 max-w-full sm:w-56" value={value} onChange={e=>onChange(e.target.value)}>
   {value&&!sheets.some(sheet=>sheet.sheetId===value)&&<option value={value} disabled>原工作表已不在同步范围</option>}
   {sheets.map(sheet=><option key={sheet.sheetId} value={sheet.sheetId}>{sheet.title}{sheet.hidden?'（隐藏页）':''} · {sheet.total.toLocaleString('zh-CN')} 行</option>)}
  </Select>
 </label>;
}
function ColumnWidthInput({label,value,disabled,onChange}:{label:string;value:number;disabled:boolean;onChange:(width:number)=>void}){
 const [draft,setDraft]=useState<string|null>(null);
 return <Input className="w-20" aria-label={label+' 列宽'} type="number" min={80} max={800} step={1} title="80 至 800 像素" disabled={disabled} value={draft??value} onChange={e=>{
  const raw=e.target.value,n=Number(raw);setDraft(raw);
  if(Number.isInteger(n)&&n>=80&&n<=800&&n!==value)onChange(n);
 }} onBlur={()=>setDraft(null)} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}}/>;
}
const operatorLabels: Record<LibraryOperator,string> = { contains:'包含',eq:'等于',neq:'不等于',gt:'大于',gte:'大于等于',lt:'小于',lte:'小于等于',empty:'未填写',not_empty:'已填写' };
const originLabels = {standard:'业务字段',custom:'自定义字段',original:'底表原列'};
function operators(column?: LibraryColumn): LibraryOperator[] {
 if(column?.type==='number'||column?.type==='date')return ['eq','neq','gt','gte','lt','lte','empty','not_empty'];
 if(column?.type==='boolean')return ['eq','neq','empty','not_empty'];
 return ['contains','eq','neq','empty','not_empty'];
}
function display(value:LibraryValue|undefined) { return value==null||value===''?'—':Array.isArray(value)?value.join('、')||'—':typeof value==='boolean'?(value?'是':'否'):String(value); }
function url(value:LibraryValue|undefined) { if(typeof value!=='string')return undefined;try{const parsed=new URL(value);return ['http:','https:'].includes(parsed.protocol)?parsed.href:undefined;}catch{return undefined;} }
export function feishuCellLink(value:LibraryValue|undefined):{href:string;label:string}|undefined {
 if(typeof value!=='string')return;
 const text=value.trim();
 const linked=/^([\s\S]+)（(https?:\/\/[^\s（）]+)）$/i.exec(text);
 if(linked&&/（https?:\/\//i.test(linked[1]))return;
 const candidate=linked?.[2]??text;
 if(!/^https?:\/\/[^\s]+$/i.test(candidate))return;
 const href=url(candidate);
 return href?{href,label:linked?.[1]??text}:undefined;
}
export function queryAfterFeishuSync(query:LibraryQuery,previousUrl:string|null,next:Pick<FeishuSourceStatus,'headers'|'syncedUrl'|'sheets'|'defaultSheetId'|'sortSourceKey'>,previousDefault?:string|null,previousKey?:string|null){
 if(query.dataset!=='feishu')return;
 const switched=(previousKey&&next.sortSourceKey?previousKey!==next.sortSourceKey:!!previousUrl&&!!next.syncedUrl&&!sameFeishuDocument(previousUrl,next.syncedUrl))||
   !query.feishuSheetId&&!!previousDefault&&!!next.defaultSheetId&&previousDefault!==next.defaultSheetId;
 const selected=next.sheets?.find(sheet=>sheet.sheetId===(query.feishuSheetId??next.defaultSheetId));
 const sheetMissing=!!query.feishuSheetId&&Array.isArray(next.sheets)&&!selected;
 if(sheetMissing)return {query:{...query,page:1},switched,filtersChanged:false,sortChanged:false,sheetMissing};
 const headers=selected?.headers??next.headers;
 const keys=new Set(headers.map(header=>'original:'+header));
 const filters=query.filters?.filter(filter=>keys.has(filter.field));
 const filtersChanged=filters?.length!==query.filters?.length,sortChanged=!!query.sort&&(switched||!keys.has(query.sort.field));
 if(!switched&&!filtersChanged&&!sortChanged)return;
 const adjusted={...query,page:1,filters,sort:sortChanged?undefined:query.sort};
 return {query:adjusted,switched,filtersChanged,sortChanged,sheetMissing:false};
}
export function currentLibraryView(view:ColumnView):ColumnView{
 if(view.query.dataset!=='source')return view;
 const {q,creatorId,creatorIds}=view.query;
 const validIds=Array.isArray(creatorIds)&&creatorIds.length<=100&&creatorIds.every(id=>typeof id==='string'&&id.trim());
 return {query:{dataset:'feishu',page:1,pageSize:30,...(typeof q==='string'&&q?{q}:{}),...(typeof creatorId==='string'&&creatorId?{creatorId}:{}),...(creatorIds!==undefined?{creatorIds:validIds?creatorIds:[]}:{})},columns:[]};
}
export function libraryViewParams(params:URLSearchParams,input:LibraryViewConfig,savedId?:string){
 const next=currentLibraryView(input);
 if(input.query.dataset==='source')savedId='';
 const result=new URLSearchParams(params);result.set('state',JSON.stringify(next));result.set('view',next.query.dataset);
 const scopeChanged=input.query.dataset==='source'||(params.has('view')&&params.get('view')!==next.query.dataset)||(params.has('feishuSheetId')&&next.query.feishuSheetId&&params.get('feishuSheetId')!==next.query.feishuSheetId);
 if(next.query.sort||savedId!==undefined||scopeChanged)result.delete('sortDefault');
 if(scopeChanged){
   for(const key of ['selectedCreators','projectCreator','tagging','tagRun','tagMode','tagScope','tagAccounts','historyReturn'])result.delete(key);
 }
 if(next.query.dataset==='feishu'&&next.query.feishuSheetId)result.set('feishuSheetId',next.query.feishuSheetId);else result.delete('feishuSheetId');
 if(next.query.dataset==='feishu'&&next.query.feishuSheetId&&next.query.feishuRowKey)result.set('feishuRowKey',next.query.feishuRowKey);else result.delete('feishuRowKey');
 for(const key of ['sourceId','creatorId','page','q'])result.delete(key);
 if(savedId!==undefined){if(savedId)result.set('savedView',savedId);else result.delete('savedView');}
 return result;
}
export function clearLibraryFilters(query:LibraryQuery):LibraryQuery{
 return {dataset:query.dataset,page:1,pageSize:query.pageSize??30,...(query.sourceId?{sourceId:query.sourceId}:{}),...(query.dataset==='feishu'&&query.feishuSheetId?{feishuSheetId:query.feishuSheetId,...(query.feishuRowKey?{feishuRowKey:query.feishuRowKey}:{})}:{}),...(query.creatorId?{creatorId:query.creatorId}:{}),...(query.creatorIds!==undefined?{creatorIds:query.creatorIds}:{})};
}
export function FeishuRowLink({row,params,onNavigate}:{row:LibraryRow;params:URLSearchParams;onNavigate?:()=>void}){
 if(!row.feishuSheetId)return null;
 const query:LibraryQuery={dataset:'feishu',feishuSheetId:row.feishuSheetId,page:1,pageSize:30};
 if(row.feishuRowKey)query.feishuRowKey=row.feishuRowKey;
 const label=row.feishuRowKey?(row.feishuRowNo?`查看飞书原表第 ${row.feishuRowNo} 行`:'查看飞书原表行'):'查看对应飞书工作表';
 return <Button variant="outline" size="sm" asChild><Link to={'/resources?'+libraryViewParams(params,{query,columns:[]},'')} onClick={onNavigate}>{label}</Link></Button>;
}
export function FeishuIdentityStatus({dataset,row}:{dataset:LibraryDataset;row:LibraryRow}){
 if(!(row.feishuSheetId||dataset==='feishu')||row.creatorId||row.factId||row.organizationId)return null;
 return <small className="inline-flex rounded bg-amber-50 px-1.5 py-0.5 text-xs text-amber-800">身份待核实</small>;
}
export function defaultFilterColumn(columns:LibraryColumn[]){
 return columns.find(c=>['displayName','name','nickname','title'].includes(c.key)&&c.origin==='standard')??columns.find(c=>originalNameKind(c))??columns.find(c=>c.defaultVisible)??columns[0];
}
const firstColumns:Partial<Record<LibraryDataset,string[]>>={
 creators:['displayName','platform','followers','original:达人类型','aiCurrentTags','aiTaggedAt'],
 cooperation:['displayName','projectName','dateValue','contentType','price','organizationName'],
 submission:['displayName','projectName','dateValue','contentType','price'],
 case:['displayName','title','projectName','reason','workUrl'],
 review:['displayName','sentiment','subject','reason','dateValue'],
 suppliers:['name','type','note'],
};
export function initialLibraryColumns(dataset:LibraryDataset,columns:LibraryColumn[],saved:string[],fromSheet=dataset==='feishu'){
 const keys=new Set(columns.map(c=>c.key));
 if(saved.length){const known=saved.filter(key=>keys.has(key));if(known.length||!fromSheet)return known;}
 if(fromSheet&&dataset==='creators'){
  const primary=columns.filter(c=>c.origin==='original'&&creatorProfileHeader(c.label));
  if(!primary.length&&columns[0]?.origin==='original')primary.push(columns[0]);
  return [...primary.map(c=>c.key),...columns.filter(c=>c.key==='aiCurrentTags'||c.key==='aiTaggedAt').map(c=>c.key)];
 }
 if(fromSheet)return columns.map(c=>c.key);
 const suggested=firstColumns[dataset]?.filter(key=>keys.has(key));
 if(dataset==='creators'&&suggested&&!keys.has('original:达人类型')&&keys.has('tags'))suggested.splice(3,0,'tags');
 return suggested?.length?suggested:columns.filter(c=>c.defaultVisible).map(c=>c.key);
}
export function libraryEmptyState(query:LibraryQuery,total:number,totalBeforeFilter:number):'page'|'filtered'|'scope'|'empty'{
 if(total>0)return 'page';
 if(query.q?.trim()||query.filters?.length)return 'filtered';
 if(query.feishuRowKey)return 'scope';
 if(totalBeforeFilter>0)return 'filtered';
 if(query.creatorIds!==undefined||query.creatorId||query.sourceId)return 'scope';
 return 'empty';
}
export function initialLibraryDataset(params:URLSearchParams,synced:boolean):LibraryDataset {
 if(params.get('view')==='source')return 'feishu';
 if(!params.has('view')&&(params.has('feishuSheetId')||params.has('feishuRowKey')))return 'feishu';
 if(synced&&(!params.size||(params.size===1&&params.get('setup')==='feishu')))return 'feishu';
 return datasets.find(([key])=>key===params.get('view'))?.[0]??'creators';
}
const historicalAiKeys=new Set(['aiTags','latestAnalysisTags','analysisState','lastAnalyzedAt','analysisCount']);
export const historicalAiColumn=(c:LibraryColumn)=>c.origin==='standard'&&historicalAiKeys.has(c.key);
function decode(params:URLSearchParams,synced:boolean): {config:ColumnView;invalid:boolean;legacySource?:boolean} {
 const dataset=initialLibraryDataset(params,synced);
 const fallback:LibraryViewConfig={query:{dataset,page:Math.max(1,Number(params.get('page'))||1),pageSize:30,...(params.get('q')?{q:params.get('q')!}:{}),...(dataset!=='feishu'&&params.get('sourceId')?{sourceId:params.get('sourceId')!}:{}),...(params.get('creatorId')?{creatorId:params.get('creatorId')!}:{})},columns:[]};
 if(dataset==='feishu'&&params.get('feishuSheetId'))fallback.query.feishuSheetId=params.get('feishuSheetId')!;
 if(dataset==='feishu'&&params.get('feishuRowKey'))fallback.query.feishuRowKey=params.get('feishuRowKey')!;
 if(!params.has('state'))return {config:fallback,invalid:false};
 try {
  const value=JSON.parse(params.get('state')!);
  if(value?.query?.dataset==='source')return {config:currentLibraryView(value),invalid:false,legacySource:true};
  if(!value||!datasets.some(([key])=>key===value.query?.dataset)||!Array.isArray(value.columns)||value.columns.some((key:unknown)=>typeof key!=='string'))throw Error();
  if(value.query.filters!==undefined&&(!Array.isArray(value.query.filters)||value.query.filters.some((f:LibraryFilter)=>!f||typeof f.field!=='string'||!(f.op in operatorLabels)||(f.value!==undefined&&typeof f.value!=='string'))))throw Error();
  if(value.query.creatorIds!==undefined&&(!Array.isArray(value.query.creatorIds)||value.query.creatorIds.length>100||value.query.creatorIds.some((id:unknown)=>typeof id!=='string'||!id.trim())))throw Error();
  if(value.query.feishuSheetId!==undefined&&(value.query.dataset!=='feishu'||typeof value.query.feishuSheetId!=='string'||!value.query.feishuSheetId.trim()))throw Error();
  if(value.query.feishuRowKey!==undefined&&(value.query.dataset!=='feishu'||typeof value.query.feishuRowKey!=='string'||!value.query.feishuRowKey.trim()))throw Error();
  if(value.allColumns!==undefined&&typeof value.allColumns!=='boolean')throw Error();
  if(value.widths&&(Array.isArray(value.widths)||typeof value.widths!=='object'||Object.values(value.widths).some(w=>typeof w!=='number'||w<80||w>800)))throw Error();
  return {config:value as ColumnView,invalid:false};
 }catch{return {config:fallback,invalid:true};}
}
type LibraryLoad={key:string;loading:boolean;error:string;schema:LibraryColumn[];feishuHeaders?:string[];result?:LibraryResult};
export function visibleLibraryLoad(key:string,load:LibraryLoad):LibraryLoad{
 return load.key===key?load:{key,loading:true,error:'',schema:[]};
}
export async function readLibraryQuery(query:LibraryQuery,signal?:AbortSignal):Promise<LibraryResult>{
 const response=await fetch('/api/rd1/library/query',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(query),signal});
 const result=await response.json();if(signal?.aborted)throw new DOMException('Query cancelled','AbortError');if(!response.ok)throw new Error(result.error?.message??'读取数据失败，请重试');return result.data;
}

async function readCreatorColumns(signal:AbortSignal){
 const result=await readLibraryQuery({dataset:'creators',page:1,pageSize:1},signal);
 return libraryPresentation({query:{dataset:'creators'},columns:[]},result.columns,result.feishuHeaders).columns.map(c=>c.label);
}
export function LibraryPage(){
 const [params,setParams]=useSearchParams(),navigate=useNavigate();
 const state=params.get('state')??'',view=params.get('view')??'',source=params.get('sourceId')??'',creator=params.get('creatorId')??'',legacySearch=params.get('q')??'',legacyPage=params.get('page')??'';
 const [feishu,setFeishu]=useState<FeishuSourceStatus|null>();
 const bare=!params.size,setupRequested=params.get('setup')==='feishu',synced=!!feishu?.syncedAt;
 const setupOnly=setupRequested&&params.size===1,resolvingDefault=(bare||setupOnly)&&feishu===undefined;
 const sheetParam=params.get('feishuSheetId'),rowParam=params.get('feishuRowKey');
 const parsed=useMemo(()=>decode(params,synced),[state,view,source,creator,legacySearch,legacyPage,sheetParam,rowParam,bare,setupOnly,synced]);
 useEffect(()=>{if(bare&&synced)setParams({view:'feishu'},{replace:true});},[bare,synced,setParams]);
 const [savedViews,setSavedViews]=useState<LibrarySavedView[]>([]),[viewError,setViewError]=useState(''),[saveDialog,setSaveDialog]=useState(false),[viewName,setViewName]=useState(''),[overwrite,setOverwrite]=useState(false),[deleting,setDeleting]=useState<LibrarySavedView>();
 const [viewsLoaded,setViewsLoaded]=useState(false);
 const activeView=savedViews.find(v=>v.id===params.get('savedView'));
 const waitingForView=!!params.get('savedView')&&!state&&!viewsLoaded;
 const fromOldSaved=!state&&activeView?.config.query.dataset==='source';
 const routeConfig=currentLibraryView(!state&&activeView?activeView.config:parsed.config);
 useEffect(()=>{
  if(waitingForView)return;
  if(view==='source'||parsed.legacySource||fromOldSaved)setParams(libraryViewParams(params,{...routeConfig,query:{...routeConfig.query,dataset:'source'}},''),{replace:true});
 },[view,parsed,fromOldSaved,waitingForView]);
 const dataset=routeConfig.query.dataset,projectId=params.get('projectId')??'';
 const linkedQuery=dataset==='feishu'?{...routeConfig.query,
   ...(!routeConfig.query.feishuSheetId&&sheetParam?{feishuSheetId:sheetParam}:{}),
   ...(!routeConfig.query.feishuRowKey&&rowParam?{feishuRowKey:rowParam}:{})}:routeConfig.query;
 const invalidRowScope=!!linkedQuery.feishuRowKey&&!linkedQuery.feishuSheetId;
 const scopedQuery=dataset==='feishu'&&!invalidRowScope&&!linkedQuery.feishuSheetId&&feishu?.defaultSheetId?{...linkedQuery,feishuSheetId:feishu.defaultSheetId}:linkedQuery;
 const currentSheet=dataset==='feishu'?feishu?.sheets?.find(sheet=>sheet.sheetId===scopedQuery.feishuSheetId):undefined;
 const missingFeishuSheet=dataset==='feishu'&&!!scopedQuery.feishuSheetId&&Array.isArray(feishu?.sheets)&&!currentSheet;
 const sortKey=!waitingForView&&!resolvingDefault&&!invalidRowScope&&!missingFeishuSheet?tableSortPath(dataset,scopedQuery.feishuSheetId,feishu?.sortSourceKey??undefined):null;
 const sorts=useTableSort(sortKey);
 const explicitSort=!!params.get('savedView')&&(!!activeView||!!state)||params.get('sortDefault')==='1'||scopedQuery.sort!==undefined;
 const matchingSheets=feishu?.sheets?.filter(sheet=>dataset==='creators'?sheet.kind!=='suppliers':sheet.kind===dataset)??[];
 const [queriedHeaders,setQueriedHeaders]=useState<{dataset:LibraryDataset;headers:string[]}|undefined>();
 const sortHeaders=matchingSheets.length?matchingSheets.flatMap(sheet=>sheet.headers):queriedHeaders?.dataset===dataset?queriedHeaders.headers:undefined;
 const waitingForSort=feishu===undefined&&(dataset==='feishu'||sheetDatasets.has(dataset)&&!explicitSort&&!!sorts.sort)||!!sortKey&&!explicitSort&&!sorts.hydrated;
 const headerKeys=currentSheet?new Set(currentSheet.headers.map(header=>'original:'+header)):undefined;
 const intendedSort=waitingForSort&&!explicitSort?undefined:businessPreferenceSort(dataset,effectiveTableSort(scopedQuery.sort,explicitSort,sorts.sort,headerKeys),explicitSort,sortHeaders);
 const sortSignature=JSON.stringify([sortKey,dataset,scopedQuery.feishuSheetId,intendedSort]);
 const [rejectedSort,setRejectedSort]=useState('');
 const sort=sortSignature===rejectedSort?undefined:intendedSort;
 const query:LibraryQuery={...scopedQuery,sort};
 const preferences=useLibraryColumnPreferences(dataset,!resolvingDefault&&!waitingForView);
 const storedLayout=resolveColumnView(routeConfig,preferences.value,!!params.get('savedView'));
 const explicitColumns=routeConfig.columns.length>0||!!Object.keys(routeConfig.widths??{}).length||routeConfig.allColumns!==undefined||!!params.get('savedView');
 const overview=params.get('layout')==='overview';
 const queryText=JSON.stringify(query);
 const [actionError,setActionError]=useState(''),[message,setMessage]=useState(''),[tick,setTick]=useState(0);
 const loadKey=JSON.stringify([queryText,tick,sortKey]);
 const [tagRefresh,setTagRefresh]=useState(0);
 const lastRequestedKey=useRef('');
 const [load,setLoad]=useState<LibraryLoad>({key:loadKey,loading:true,error:'',schema:[]});
 const loaded=visibleLibraryLoad(loadKey,load);
 const unavailableScope=missingFeishuSheet||invalidRowScope;
 const {schema}=loaded,result=unavailableScope||waitingForSort?undefined:loaded.result,loading=!unavailableScope&&(loaded.loading||waitingForSort),error=unavailableScope||waitingForSort?'':loaded.error;
 const [search,setSearch]=useState(query.q??''),[filters,setFilters]=useState<LibraryFilter[]>(query.filters??[]),[match,setMatch]=useState<'all'|'any'>(query.match??'all');
 const [tool,setTool]=useState<'filters'|'find'|'settings'|null>(()=>params.get('resourceTool')==='find'?'find':null);
 const toolTrigger=useRef<HTMLButtonElement|null>(null);
 const [showHistorical,setShowHistorical]=useState(false);
 const [columnDialog,setColumnDialog]=useState(false),[columnSearch,setColumnSearch]=useState(''),[inspect,setInspect]=useState<LibraryRow>();
 const [factId,setFactId]=useState(''),[fact,setFact]=useState<HistoryFact>(),[factError,setFactError]=useState(''),[factLoading,setFactLoading]=useState(false);
 const singleCreator=params.get('projectCreator');
 const selectedParam=params.get('selectedCreators');
 const selected=useMemo(()=>selectedParam!==null?finderSelection(new URLSearchParams({selectedCreators:selectedParam})):singleCreator?[singleCreator]:[],[selectedParam,singleCreator]);
 const selectedRef=useRef(selected);
 useLayoutEffect(()=>{selectedRef.current=selected;},[selected]);
 const [projectSelection,changeProjectSelection]=useReducer(projectPickerSelection,singleCreator?[singleCreator]:null);
 const pickProject=projectSelection!==null;
 const joinProjectTrigger=useRef<HTMLButtonElement>(null);
 const searchField=useRef<HTMLInputElement>(null);
 const inspectTrigger=useRef<HTMLButtonElement|null>(null);
 const [target,setTarget]=useState(projectId),[projects,setProjects]=useState<ProjectDTO[]>([]);
 const [reviewSelection,setReviewSelection]=useState(false),[nameAttempt,setNameAttempt]=useState(0);
 const [lookedUp,setLookedUp]=useState<{key:string;names:Record<string,string>;error:string}>();
 const [projectError,setProjectError]=useState(''),[projectAttempt,setProjectAttempt]=useState(0);
 const returnToProject=safeProjectReturn(params.get('returnTo'),projectId);
 const listOrigin=safeResourceReturn(params.get('returnTo'),'');
 const singleJoinReturn=useRef(params.has('projectCreator')?listOrigin:'');
 const returnParams=query.feishuSheetId?libraryViewParams(params,{...routeConfig,query}):params;
 const libraryUrl='/resources'+(returnParams.size?'?'+returnParams.toString():'');
 const showNames=reviewSelection||pickProject||params.get('tagging')==='1';
 const namedSelection=projectSelection??selected;
 const pageNames=useMemo(()=>Object.fromEntries((result?.items??[]).flatMap(row=>
   row.creatorId&&typeof row.values.displayName==='string'&&row.values.displayName?[[row.creatorId,row.values.displayName]]:[])),[result]);
 const lookupKey=JSON.stringify((showNames?namedSelection:selected.slice(0,3)).filter(id=>!pageNames[id]));
 const currentLookup=lookedUp?.key===lookupKey?lookedUp:undefined;
 const selectionNames:Record<string,string>={...currentLookup?.names,...pageNames};
 const nameError=currentLookup?.error??'',namesResolved=lookupKey==='[]'||!!currentLookup;
 const activeTarget=projectId||target;
 const targetProject=projects.find(p=>p.id===activeTarget);
 const findRef=useRef<LibraryFindHandle>(null);
 const manualDirty=search!==(query.q??'')||JSON.stringify(filters)!==JSON.stringify(query.filters??[])||match!==(query.match??'all');
 function selectionParams(input:URLSearchParams){const next=new URLSearchParams(input);next.set('selectedCreators',JSON.stringify(selectedRef.current));next.delete('projectCreator');return next;}
 function setSelected(input:SetStateAction<string[]>){
   const selection=typeof input==='function'?input(selectedRef.current):input;
   if(selection.length>100){setActionError('每次最多保留 100 位达人，请缩小选择后继续。');return;}
   selectedRef.current=selection;
   const next=selectionParams(params);next.delete('tagScope');next.delete('tagAccounts');next.delete('historyReturn');
   setParams(next,{replace:true});
 }
 function closeProjectPicker(){
  changeProjectSelection({type:'close'});
  if(singleJoinReturn.current){const destination=singleJoinReturn.current;singleJoinReturn.current='';navigate(destination,{replace:true});}
  else if(params.has('projectCreator'))setParams(selectionParams(params),{replace:true});
 }
 const [editor,setEditor]=useState<'creator'|'supplier'|FactKind>(),[busy,setBusy]=useState<'save'|'delete'|'export'|'project'>();
 const querySchema=result?.columns??schema;
 const manifest=result?.feishuHeaders??loaded.feishuHeaders??(dataset==='feishu'?currentSheet?.headers:!result&&matchingSheets.length?matchingSheets.flatMap(sheet=>sheet.headers):undefined);
 const {config,columns,byKey:queryColumnByKey,retired,fieldLabel,fromSheet}=libraryPresentation(storedLayout,querySchema,manifest);
 const columnByKey=new Map(columns.map(c=>[c.key,c]));
 const originLabel=(column:LibraryColumn)=>column.origin==='original'&&fromSheet?'飞书原列':originLabels[column.origin];
 const creatorFirst=['displayName','aiCurrentTags','aiTaggedAt','platform','original:达人类型'];
 const defaultColumns=dataset==='creators'&&!fromSheet?[...creatorFirst.flatMap(key=>columns.filter(c=>c.key===key)),...columns.filter(c=>!creatorFirst.includes(c.key))]:columns;
 const available=config.allColumns?orderedAllColumns(config.columns,defaultColumns.map(column=>column.key)):initialLibraryColumns(dataset,defaultColumns,config.columns,fromSheet);
 const supplierSheet=dataset==='suppliers'||dataset==='feishu'&&currentSheet?.kind==='suppliers';
 const configuredName=dataset==='feishu'&&!supplierSheet&&currentSheet?.sheetId===feishu?.defaultSheetId&&feishu?.url===feishu?.syncedUrl?feishu?.nameColumn:undefined;
 const identity=fromSheet?columns.find(c=>c.label===configuredName)??columns.find(c=>originalNameKind(c)===(supplierSheet?'supplier':'creator'))??columns.find(c=>originalNameKind(c)==='person')
  : columns.find(c=>c.key==='displayName'||c.key==='name')??columns[0];
 const fixedIdentity=!fromSheet?identity:undefined;
 const visible=fixedIdentity?[fixedIdentity.key,...available.filter(key=>key!==fixedIdentity.key)]:available;
 const visibleColumns=visible.map(key=>columnByKey.get(key)!);
 const cardPriority=fromSheet||['creators','suppliers'].includes(dataset)?[]:['title','projectName','dateValue','price','reason','contentType','organizationName','workUrl'];
 const cardColumns=[...cardPriority.flatMap(key=>visibleColumns.filter(c=>c.key===key)),...visibleColumns.filter(c=>c.key!==identity?.key&&!cardPriority.includes(c.key))].slice(0,6);
 const otherSheetHeaders=dataset==='feishu'?new Set(feishu?.sheets?.flatMap(sheet=>sheet.headers.map(h=>'original:'+h))):undefined;
 const stale=config.columns.filter(key=>!columnByKey.has(key)&&!otherSheetHeaders?.has(key));
 
 const pageIds=[...new Set((result?.items??[]).flatMap(r=>r.creatorId?[r.creatorId]:[]))];
 const pageIdSet=new Set(pageIds),onPage=selected.filter(id=>pageIdSet.has(id));
 const selectPageCheckbox=<input
   type="checkbox" aria-label="选择本页所有达人" disabled={!pageIds.length}
   checked={pageIds.length>0&&onPage.length===pageIds.length}
   ref={input=>{if(input)input.indeterminate=onPage.length>0&&onPage.length<pageIds.length;}}
   onChange={event=>{
     const checked=event.currentTarget.checked;
     setSelected(old=>checked?[...new Set([...old,...pageIds])]:old.filter(id=>!pageIdSet.has(id)));
   }}
 />;
 const rawSheet=dataset==='feishu';
 function inspectRecord(row:LibraryRow,trigger:HTMLButtonElement){
   inspectTrigger.current=trigger;
   setInspect(row);
 }
 const savePayload={...(overwrite&&activeView?{id:activeView.id,version:activeView.version}:{}),name:viewName.trim(),config:{query,columns:visible,widths:config.widths}};
 const saveKey=useMutationKey(JSON.stringify(savePayload)),deleteKey=useMutationKey(JSON.stringify([deleting?.id,deleting?.version])),projectKey=useMutationKey(JSON.stringify([activeTarget,projectSelection]));
 const width=(key:string)=>config.widths?.[key]??(key===identity?.key?158:key==='platform'?92:key==='followers'||key==='price'?108:key==='aiTaggedAt'?144:160);
 function viewParams(next:ColumnView,savedId?:string){
   const updated=libraryViewParams(params,next,savedId);
   const sheetId=next.query.feishuSheetId??feishu?.defaultSheetId;
   if(next.query.dataset!==dataset||(dataset==='feishu'&&sheetId!==query.feishuSheetId)){
     selectedRef.current=[];changeProjectSelection({type:'close'});setReviewSelection(false);
     for(const key of ['tagging','tagRun','tagMode','tagScope','tagAccounts','historyReturn'])updated.delete(key);
   }
   return selectionParams(updated);
 }
 function put(next:ColumnView,options?:{replace?:boolean;savedId?:string}){
  setParams(viewParams(next,options?.savedId),{replace:options?.replace??false});
 }
 function updateFindContext(conversationId:string,messageId:string){const next=selectionParams(params);if(conversationId)next.set('findConversation',conversationId);else next.delete('findConversation');if(messageId)next.set('findMessage',messageId);else next.delete('findMessage');setParams(next,{replace:true});}
 function applyFindQuery(nextQuery:LibraryQuery,conversationId:string,messageId:string){
  const next=viewParams(nextQuery.dataset===dataset?{...routeConfig,query:nextQuery}:{query:nextQuery,columns:[]},'');
  next.set('findConversation',conversationId);next.set('findMessage',messageId);setParams(next);
 }
 function switchLayout(layout:'table'|'overview'){const next=selectionParams(params);next.set('layout',layout);setParams(next);}
 function updateQuery(patch:Partial<LibraryQuery>){put({...routeConfig,query:{...query,...patch,page:patch.page??1}});}
 function changeSort(nextSort:TableSort|null){
  if(!sortKey)return;
  setRejectedSort('');void sorts.save(nextSort);
  const next=viewParams({...routeConfig,query:{...query,sort:nextSort??undefined,page:1}});
  if(nextSort)next.delete('sortDefault');else next.set('sortDefault','1');
  setParams(next);
 }
 function clearFilters(){setSearch('');setFilters([]);put({...routeConfig,query:{...clearLibraryFilters(query),sort:query.sort}});}
 function reload(){setTick(t=>t+1);}
 function finishFeishuSync(previousUrl:string|null,next:FeishuSourceStatus){
   setRejectedSort('');
   const change=queryAfterFeishuSync(linkedQuery,previousUrl,next,feishu?.defaultSheetId,feishu?.sortSourceKey);
   if(change){
     selectedRef.current=[];changeProjectSelection({type:'close'});setReviewSelection(false);
     const updated=libraryViewParams(params,{...routeConfig,query:change.query},'');
     for(const key of ['selectedCreators','projectCreator','tagging','tagMode','tagRun','tagScope','tagAccounts','historyReturn'])updated.delete(key);
     setParams(updated,{replace:true});
     setMessage([change.sheetMissing?'原工作表已不在同步范围，请选择其他工作表。':change.switched?'飞书来源已切换。':'飞书原表的列已变更。',change.filtersChanged?'已移除缺失列的筛选。':'',change.sortChanged&&!change.switched?'已清除缺失列的排序。':'','请在更新后的名单中重新勾选达人。'].join(''));
   }
   reload();
 }
 function tagging(open:boolean,mode:'new'|'history'='new'){setParams(old=>{const next=selectionParams(old);if(open){next.set('tagging','1');next.set('tagMode',mode);}else{next.delete('tagging');next.delete('tagMode');}next.delete('tagRun');next.delete('tagScope');next.delete('tagAccounts');next.delete('historyReturn');return next;},{replace:true});}
 function switchDataset(next:LibraryDataset,feishuSheetId?:string){
   setInspect(undefined);
   const scoped=clearLibraryFilters(query);delete scoped.feishuSheetId;delete scoped.feishuRowKey;
   if(next==='feishu'||dataset==='feishu')delete scoped.sourceId;
   if(next==='feishu'&&(feishuSheetId||dataset==='feishu'&&query.feishuSheetId))scoped.feishuSheetId=feishuSheetId??query.feishuSheetId;
   put({query:{...scoped,dataset:next},columns:[]},{savedId:''});
 }
 async function loadViews(){try{setSavedViews(await rd1<LibrarySavedView[]>('/library/views'));setViewError('');}catch(e){setViewError((e as Error).message);}finally{setViewsLoaded(true);}}
 useEffect(()=>{
  void loadViews();
  const refresh=()=>setTick(t=>t+1);
  window.addEventListener('rd1-data-changed',refresh);
  return ()=>window.removeEventListener('rd1-data-changed',refresh);
 },[]);
 useEffect(()=>{
  if(['suppliers','feishu','source'].includes(dataset))return;
  const refresh=()=>setTagRefresh(n=>n+1);
  window.addEventListener(tagResultChangeEvent,refresh);
  return ()=>window.removeEventListener(tagResultChangeEvent,refresh);
 },[dataset]);
 useEffect(()=>{setSearch(query.q??'');setFilters(query.filters??[]);setMatch(query.match??'all');},[queryText]);
 useEffect(()=>{
  if(resolvingDefault||waitingForView||unavailableScope||waitingForSort)return;
  const controller=new AbortController();
  if(lastRequestedKey.current!==loadKey){
   lastRequestedKey.current=loadKey;
   setLoad({key:loadKey,loading:true,error:'',schema:[]});setInspect(undefined);
  }
  void (async()=>{
   try{
    const result=await readLibraryQuery(query,controller.signal);
    if(controller.signal.aborted)return;
    if(sheetDatasets.has(dataset))setQueriedHeaders(result.feishuHeaders?{dataset,headers:result.feishuHeaders}:undefined);
    setLoad({key:loadKey,loading:false,error:'',schema:result.columns,result});
   }
   catch(e){
     if(controller.signal.aborted)return;const error=(e as Error).message;let schema:LibraryColumn[]=[],feishuHeaders:string[]|undefined;
    if(!explicitSort&&query.sort&&error==='排序字段不存在：'+query.sort.field){
     setRejectedSort(sortSignature);setMessage('原排序列已不存在，已使用默认顺序。');return;
    }
    // A removed filter field can be repaired using only this query's current schema.
     try{const fresh=await readLibraryQuery({...clearLibraryFilters(query),pageSize:1},controller.signal);schema=fresh.columns;feishuHeaders=fresh.feishuHeaders;}catch{/* keep the original actionable error */}
     if(!controller.signal.aborted)setLoad({key:loadKey,loading:false,error,schema,feishuHeaders});
   }
  })();return()=>controller.abort();
 },[loadKey,tagRefresh,resolvingDefault,waitingForView,unavailableScope,waitingForSort]);
 useEffect(()=>{
  if(!pickProject&&!projectId)return;
  let active=true;
  setProjectError('');
  const request=projectId?rd1<ProjectDTO>(`/projects/${encodeURIComponent(projectId)}`).then(p=>[p]):rd1<ProjectDTO[]|Page<ProjectDTO>>('/projects').then(r=>Array.isArray(r)?r:r.items);
  request.then(rows=>{if(active)setProjects(rows);}).catch(e=>{if(active){setProjects([]);setProjectError(e.message);}});
  return()=>{active=false;};
 },[pickProject,projectId,projectAttempt]);
 useEffect(()=>{
  if(lookupKey==='[]')return;
  const controller=new AbortController();
  readCreatorNames(JSON.parse(lookupKey) as string[],input=>readLibraryQuery(input,controller.signal))
   .then(names=>{if(!controller.signal.aborted)setLookedUp({key:lookupKey,names,error:''});})
   .catch(e=>{if(!controller.signal.aborted)setLookedUp({key:lookupKey,names:{},error:e.message});});
  return()=>controller.abort();
 },[lookupKey,nameAttempt]);
 useEffect(()=>{if(!factId)return;let active=true;setFact(undefined);setFactError('');setFactLoading(true);rd1<Page<HistoryFact>>(`/facts?id=${encodeURIComponent(factId)}&includeRetracted=true&pageSize=1`).then(data=>{if(!active)return;if(!data.items[0])setFactError('这条历史记录暂不可用，请刷新后重试。');else setFact(data.items[0]);}).catch(e=>{if(active)setFactError(e.message);}).finally(()=>{if(active)setFactLoading(false);});return()=>{active=false;};},[factId,tick]);
 function applyFilters(){
  if(filters.some(f=>f.op!=='empty'&&f.op!=='not_empty'&&!f.value?.trim())){setActionError('请填写每个筛选条件的值，或选择“未填写”。');return;}
  setActionError('');updateQuery({q:search.trim()||undefined,filters,match});setTool(null);
 }
 function openTool(next:NonNullable<typeof tool>,trigger:HTMLButtonElement){
  toolTrigger.current=trigger;setActionError('');setTool(next);
 }
 async function closeTool(){
  if(tool==='find'&&findRef.current&&!await findRef.current.finishDraft())return;
  if(tool==='filters'){setFilters(query.filters??[]);setMatch(query.match??'all');setActionError('');}
  if(params.has('resourceTool')){const next=new URLSearchParams(params);next.delete('resourceTool');setParams(next,{replace:true});}
  setTool(null);
 }
 function prepareFinderTagging(ids:string[]){
  if(!ids.length||ids.length>100)return;
  selectedRef.current=[...new Set(ids)];
  const next=selectionParams(params);
  for(const key of ['resourceTool','tagRun','tagScope','tagAccounts','historyReturn'])next.delete(key);
  next.set('tagging','1');
  next.set('tagMode','new');
  setTool(null);
  setParams(next,{replace:true});
 }
 const waitingForColumns=!explicitColumns&&preferences.status==='loading'&&!preferences.value;
 const canEditColumns=preferences.ready&&!!result&&!loading&&!resolvingDefault&&!waitingForView;
 const preferenceNotice=preferences.error?<div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-destructive"><span>{preferences.status==='writeError'?'列设置尚未保存。':'列设置读取失败。'}{preferences.error}</span><Button size="sm" variant="link" onClick={()=>void preferences.retry()}>{preferences.status==='writeError'?'重试保存':'重新读取列设置'}</Button></div>:preferences.status==='saving'?<p role="status" className="text-xs text-muted-foreground">正在保存列设置…</p>:null;
 function changeColumns(ordered:string[],widths:Record<string,number>,allColumns:boolean,keepAbsent=true){
  if(!canEditColumns)return;
  const value:LibraryColumnPreferences={columns:keepAbsent?keepAbsentColumns(config.columns,new Set(columnByKey.keys()),ordered):ordered,widths,allColumns};
  void preferences.save(value);
  put({...routeConfig,...value},{replace:true});
 }
 function moveColumn(key:string,offset:number){const next=[...visible];const from=next.indexOf(key),to=from+offset;if(from<0||key===fixedIdentity?.key||to<(fixedIdentity?1:0)||to>=next.length)return;[next[from],next[to]]=[next[to],next[from]];changeColumns(next,config.widths??{},!!config.allColumns);}
 function toggleColumn(key:string,checked:boolean){if(!checked&&visible.length===1)return;changeColumns(checked?[...visible,key]:visible.filter(k=>k!==key),config.widths??{},false);}
 async function saveView(){
  if(!viewName.trim()||loading||!result||waitingForColumns)return;setBusy('save');setActionError('');
  try{const saved=await rd1<LibrarySavedView>('/library/views',{...savePayload,idempotencyKey:saveKey});await loadViews();put(saved.config,{savedId:saved.id});setSaveDialog(false);setMessage(`已保存视图“${saved.name}”`);}
  catch(e){setActionError((e as Error).message);await loadViews();}finally{setBusy(undefined);}
 }
 async function deleteView(){if(!deleting)return;setBusy('delete');setActionError('');try{await rd1(`/library/views/${encodeURIComponent(deleting.id)}`,{version:deleting.version,idempotencyKey:deleteKey},'DELETE');if(activeView?.id===deleting.id)put(config,{savedId:''});setDeleting(undefined);await loadViews();setMessage('已删除保存的视图，底表数据保留。');}catch(e){setActionError((e as Error).message);await loadViews();}finally{setBusy(undefined);}}
 async function exportRows(){
  if(loading||!result||!visible.length||waitingForColumns)return;
  setBusy('export');setActionError('');try{
   const response=await fetch('/api/rd1/library/export',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...query,columns:visible})});
   if(!response.ok){const body=await response.json();throw new Error(body.error?.message??'导出失败，请重试');}
   const blob=await response.blob(),href=URL.createObjectURL(blob),a=document.createElement('a');a.href=href;a.download=`${datasets.find(([key])=>key===dataset)?.[1]??'资源库'}-${new Date().toISOString().slice(0,10)}.xlsx`;document.body.append(a);a.click();a.remove();window.setTimeout(()=>URL.revokeObjectURL(href),1000);setMessage(`已生成全部 ${result?.total??0} 条匹配记录的 Excel，包含当前 ${visible.length} 列。`);
  }catch(e){setActionError((e as Error).message);}finally{setBusy(undefined);}
 }
 async function addToProject(){
  if(!targetProject||targetProject.status==='archived'||!projectSelection?.length||busy)return;
  setBusy('project');setActionError('');
  try{
   const receipt=await rd1<CandidateReceipt>(`/projects/${encodeURIComponent(targetProject.id)}/candidate-receipt`,{creatorIds:projectSelection,idempotencyKey:projectKey});
   const receiptUrl=candidateReceiptUrl(targetProject.id,receipt);
   const fromProposal=projectId===targetProject.id&&new URL(returnToProject,window.location.origin).searchParams.get('tab')==='commerce';
   navigate(fromProposal?receiptUrl+'&fromProposal=1':receiptUrl);
  }catch(e){setActionError((e as Error).message);}finally{setBusy(undefined);}
 }
 function cell(column:LibraryColumn,row:LibraryRow,showRaw=false){
  const value=row.values[column.key],external=column.origin==='original'?feishuCellLink(value):undefined;
  const link=external?.href??(dataset!=='feishu'&&column.type==='link'?url(value):undefined),label=!showRaw&&external?external.label:display(value);
  if(column.key==='platform'&&typeof value==='string')return platformNames[value]??value;
  if(column.key==='followers'&&typeof value==='number')return value.toLocaleString('zh-CN');
  if(column.key==='aiCurrentTags'&&row.creatorId){
   if(!row.tagAccountId)return typeof row.values.aiTagState==='string'?row.values.aiTagState:display(value);
   return <TagHistory creatorId={row.creatorId} accountId={row.tagAccountId} tags={row.styleTags??(Array.isArray(value)?value.map(String):typeof value==='string'&&value?[value]:[])} latestActivity={row.latestTagActivity} lastTaggedAt={typeof row.values.aiTaggedAt==='string'?row.values.aiTaggedAt:null}/>;
  }
  if(column.key==='aiTaggedAt')return <span title="北京时间">{tagDate(typeof value==='string'?value:null)}</span>;
  const detail=columnDetailPath(column,row,supplierSheet,configuredName);
  if(link)return <a className="text-primary hover:underline" href={link} target="_blank" rel="noreferrer">{label}</a>;
  if(detail&&display(value)!=='—')return <Link className="font-medium text-primary hover:underline" to={withResourceReturn(detail,libraryUrl)}>{label}</Link>;
  return display(value);
 }
 function selectionLabel(row:LibraryRow){
  return creatorSelectionLabel(row,identity);
 }
 function cardHeading(row:LibraryRow){
  if(identity&&display(row.values[identity.key])!=='—')return cell(identity,row);
  const name=rowIdentityName(row) || (row.feishuRowNo?`原表第 ${row.feishuRowNo} 行`:'业务记录');
  const detail=row.creatorId?`/resources/${row.creatorId}`:row.organizationId?`/suppliers/${row.organizationId}`:undefined;
  return detail?<Link className="text-primary hover:underline" to={withResourceReturn(detail,libraryUrl)}>{name}</Link>:name;
 }
 const inspectLocal=!!inspect&&sheetDatasets.has(dataset)&&!inspect.feishuSheetId;
 function localRecord(row:LibraryRow){return fromSheet&&dataset!=='feishu'&&!row.feishuSheetId;}
 function localName(row:LibraryRow){return [...new Set([rowIdentityName(row),row.values.title].filter(Boolean))].join(' · ')||'业务记录';}
 const emptyState=libraryEmptyState(query,result?.total??0,result?.totalBeforeFilter??0);
 const useFeishuEmpty=dataset!=='source'&&!!feishu?.url;
 const nameCounts=new Map<string,number>();
 for(const id of namedSelection){const name=selectionNames[id];if(name)nameCounts.set(name,(nameCounts.get(name)??0)+1);}
 const selectedList=<div className="grid gap-2">
  {nameError&&<ErrorNotice error={nameError} retry={()=>setNameAttempt(n=>n+1)}/>}
  {!namedSelection.length?<p className="text-sm text-muted-foreground">已选名单为空。</p>:<ul className="max-h-64 divide-y overflow-y-auto rounded-md border">{namedSelection.map(id=>{
   const name=selectionNames[id];
   return <li key={id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
    <span>{name||(nameError?'名称读取失败':namesResolved?'档案不可用，请移除此项':'正在核对达人…')} {(!name||(nameCounts.get(name)??0)>1)&&<small className="text-muted-foreground">编号 {id.slice(-8)}</small>}
      {result&&!pageIdSet.has(id)&&<small className="ml-2 text-muted-foreground">页外</small>}</span>
    <Button size="sm" variant="ghost" disabled={!!busy} aria-label={`移除 ${name||id}`} onClick={()=>pickProject?changeProjectSelection({type:'remove',id}):setSelected(ids=>ids.filter(value=>value!==id))}>移除</Button>
   </li>;
  })}</ul>}
 </div>;
 const sortControl=<div className="flex min-w-0 items-center gap-1">
  <Select aria-label={overview?'概览排序字段':'表格排序字段'} className="h-8 max-w-40 text-xs" value={query.sort?.field??''} disabled={!sortKey||!columns.length} onChange={e=>changeSort(e.target.value?{field:e.target.value,direction:query.sort?.direction??'asc'}:null)}>
   <option value="">默认顺序</option>
   {query.sort&&retired(query.sort.field)&&<option value={query.sort.field}>{fieldLabel(query.sort.field)}（旧视图字段）</option>}
   {columns.map(column=><option key={column.key} value={column.key}>{column.label}</option>)}
  </Select>
  {query.sort&&<Button size="sm" variant="outline" disabled={!sortKey} onClick={()=>changeSort({...query.sort!,direction:query.sort!.direction==='asc'?'desc':'asc'})}>{query.sort.direction==='asc'?'升序 ↑':'降序 ↓'}</Button>}
 </div>;
 return <div className="grid min-w-0 max-w-full gap-3 p-4 md:px-7 md:py-5">
  <header className="flex flex-wrap items-center justify-between gap-2">
   <div className="flex min-w-0 flex-wrap items-baseline gap-3">
    <h1 className="text-2xl font-semibold tracking-tight">资源库</h1>
    {result&&<span role="status" className="text-sm tabular-nums text-muted-foreground" title={result.grain}>{result.total.toLocaleString('zh-CN')} {dataset==='suppliers'?'家供应商':dataset==='creators'?'条账号记录':'条记录'}{result.total!==result.totalBeforeFilter&&` / 当前范围 ${result.totalBeforeFilter.toLocaleString('zh-CN')} 条`}</span>}
   </div>
   <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
    <FeishuSource source={feishu} onStatus={setFeishu} onSynced={finishFeishuSync} readCreatorColumns={readCreatorColumns} setupRequested={setupRequested} onSetupClosed={()=>setParams(current=>{const next=new URLSearchParams(current);next.delete('setup');return next;},{replace:true})}/>
    {dataset!=='feishu'&&dataset!=='source'&&<Button size="sm" variant="outline" onClick={()=>setEditor(dataset==='creators'?'creator':dataset==='suppliers'?'supplier':dataset)}><Plus aria-hidden="true"/>{dataset==='creators'?'新增达人':dataset==='suppliers'?'新增供应商':`补录${factNames[dataset]}`}</Button>}
   </div>
  </header>
  {!projectId&&listOrigin&&<Link to={listOrigin} className="w-fit text-sm text-primary">‹ {resourceReturnLabel(listOrigin)}</Link>}
  {projectId&&<div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-blue-50 p-3 text-sm"><span>正在为「{projects.find(p=>p.id===projectId)?.name??(projectError?'项目读取失败':'读取项目中…')}」选人，支持跨页勾选。</span><Link className="text-primary" to={returnToProject}>返回项目</Link>{projectError&&<ErrorNotice error={projectError} retry={()=>setProjectAttempt(n=>n+1)}/>}</div>}

  {dataset==='feishu'&&<p className="text-xs text-muted-foreground">飞书原表 · 显示最近一次成功同步的工作表。{feishu?.syncedAt&&<>{currentSheet?.title??feishu.title??'飞书工作表'} · 上次更新 {new Date(feishu.syncedAt).toLocaleString('zh-CN')} · 已关联档案的行可加入项目。</>}</p>}
  {parsed.invalid&&<div role="alert" className="rounded-md border bg-amber-50 p-3 text-sm">网址中的视图配置无效，已显示默认表格。<Button size="sm" variant="link" onClick={()=>put(config)}>恢复默认网址</Button></div>}
  {!tool&&!columnDialog&&preferenceNotice}
  {sortKey&&sorts.error&&<div role="alert" className="text-xs text-destructive">{sorts.status==='writeError'?'排序尚未保存。':'排序设置读取失败。'}{sorts.error} <Button size="sm" variant="link" onClick={()=>void sorts.retry()}>{sorts.status==='writeError'?'重试保存排序':'重新读取排序'}</Button></div>}
  <ErrorNotice error={actionError}/>{message&&<div role="status" className="flex items-center justify-between rounded-md bg-blue-50 px-3 py-2 text-xs"><span>{message}</span><button onClick={()=>setMessage('')} aria-label="关闭提示">关闭</button></div>}
  <section className="min-w-0 max-w-full overflow-hidden rounded-lg border bg-white">
   <nav aria-label="资源表格" className="flex flex-wrap gap-x-3 border-b px-4">{datasets.map(([key,label])=><button key={key} aria-current={dataset===key?'page':undefined} onClick={()=>switchDataset(key)} className={`border-b-2 px-1 py-3 text-xs ${dataset===key?'border-primary font-semibold text-primary':'border-transparent text-muted-foreground'}`}>{label}</button>)}</nav>
    <div className="grid gap-2 border-b px-4 py-2.5">
     <div className="flex flex-wrap items-center gap-2">
      <form className="relative w-full sm:w-64" onSubmit={e=>{e.preventDefault();setActionError('');updateQuery({q:search.trim()||undefined});}}>
       <Input ref={searchField} type="search" aria-label="搜索全部字段" className="h-8 pr-9 text-sm" placeholder="搜索资源" value={search} onChange={e=>setSearch(e.target.value)}/>
       <button className="absolute inset-y-0 right-0 grid w-8 place-items-center rounded-r-md text-muted-foreground hover:text-primary" type="submit" aria-label="查询" title="查询"><Search className="size-4" aria-hidden="true"/></button>
      </form>
      {dataset==='feishu'&&!!feishu?.sheets?.length&&<FeishuSheetSelect sheets={feishu.sheets} value={query.feishuSheetId??''} onChange={id=>switchDataset('feishu',id)}/>}
      <LibraryQuickFilter key={JSON.stringify([dataset,query.feishuSheetId])} query={query} columns={columns} onApply={next=>{setActionError('');updateQuery({filters:next});}} onAdvanced={trigger=>openTool('filters',trigger)}/>
      <Button size="sm" variant="ghost" aria-haspopup="dialog" onClick={e=>openTool('find',e.currentTarget)}><Sparkles aria-hidden="true"/>AI 找人</Button>
      {!overview&&sortControl}
      <Button size="sm" variant="ghost" className="ml-auto" aria-haspopup="dialog" onClick={e=>openTool('settings',e.currentTarget)}><Settings2 aria-hidden="true"/>{activeView?.name??'表格设置'}</Button>
      {busy==='export'&&<span role="status" className="text-xs text-muted-foreground">正在导出…</span>}
      <DropdownMenu><DropdownMenuTrigger asChild><Button size="icon" variant="ghost" className="size-8" title="更多操作" aria-label="更多操作"><Ellipsis aria-hidden="true"/></Button></DropdownMenuTrigger>
       <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={()=>tagging(true,'history')}>账号打标记录</DropdownMenuItem>
        <DropdownMenuItem disabled={!result||loading||waitingForColumns||!!busy||!result.total} onSelect={()=>void exportRows()}>内部导出全部匹配行 · {visible.length} 列</DropdownMenuItem>
       </DropdownMenuContent>
      </DropdownMenu>
     </div>
     {(query.q||query.filters?.length||query.creatorId||query.creatorIds!==undefined||(query.sourceId&&dataset!=='source')||query.feishuRowKey||query.sort)&&<div aria-label="生效的条件与范围" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {query.q&&<span>搜索「{query.q}」</span>}
      {(query.filters??[]).map((filter,i)=><span key={i} className="inline-flex max-w-full items-center gap-1 rounded bg-muted px-2 text-foreground"><span className="truncate">{fieldLabel(filter.field)} {operatorLabels[filter.op]} {filter.value??''}{retired(filter.field)&&'（旧视图字段）'}</span>
        <button type="button" className="inline-grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:text-foreground focus-visible:outline-primary" aria-label={'移除'+fieldLabel(filter.field)+'筛选'} title={'移除 '+fieldLabel(filter.field)+' '+(filter.value??operatorLabels[filter.op])} onClick={()=>updateQuery({filters:query.filters?.filter((_,index)=>index!==i)})}><X className="size-3.5" aria-hidden="true"/></button>
      </span>)}
      {query.sort&&<span>按{fieldLabel(query.sort.field)}{query.sort.direction==='asc'?'升序':'降序'}
        {retired(query.sort.field)&&'（旧视图字段）'}<Button disabled={!sortKey} size="sm" variant="link" className="h-6 px-1" onClick={()=>changeSort(null)}>清除排序</Button>
      </span>}
      {(query.q||!!query.filters?.length)&&<Button size="sm" variant="link" className="h-6 p-0" onClick={clearFilters}>清空筛选</Button>}
      {query.creatorId&&<span>仅此达人 <Button size="sm" variant="link" className="h-6 px-1" onClick={()=>updateQuery({creatorId:undefined})}>查看全部达人</Button></span>}
      {query.creatorIds!==undefined&&<span>指定名单 {query.creatorIds.length} 位 <Button size="sm" variant="link" className="h-6 px-1" onClick={()=>updateQuery({creatorIds:undefined})}>清除名单范围</Button></span>}
      {query.feishuRowKey&&!invalidRowScope&&<span>定位到飞书原表{result?.items[0]?.feishuRowNo?`第 ${result.items[0].feishuRowNo} 行`:'中的指定行'} <Button size="sm" variant="link" className="h-6 px-1" onClick={()=>updateQuery({feishuRowKey:undefined})}>解除行定位</Button></span>}
      {query.sourceId&&dataset!=='source'&&dataset!=='feishu'&&<span>来源：{result?.sources.find(s=>s.id===query.sourceId)?.sheet??'指定工作表'} <Button size="sm" variant="link" className="h-6 px-1" onClick={()=>updateQuery({sourceId:undefined})}>查看全部来源</Button></span>}
     </div>}
    {!!stale.length&&!!columns.length&&<div role="alert" className="text-xs text-amber-800">视图中有 {stale.length} 个字段已不可用。<button className="ml-2 underline" disabled={!canEditColumns} onClick={()=>changeColumns(visible,config.widths??{},!!config.allColumns,false)}>移除失效列配置</button></div>}

    {selected.length>0&&<div aria-label="已选达人" role="region" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-blue-50 p-3 text-xs">
      <span aria-live="polite">已选 {selected.length} 位达人{result&&onPage.length<selected.length&&<strong className="ml-2">其中 {selected.length-onPage.length} 位不在本页</strong>}</span>
      {selected.slice(0,3).map(id=>{
        const name=selectionNames[id]||(namesResolved?'档案 '+id.slice(-6):'正在读取昵称…');
        return <button key={id} type="button" aria-label={'移除 '+name} title={'移除 '+name}
          className="inline-flex max-w-56 items-center gap-1 rounded border bg-white px-2 py-1 hover:border-primary"
          onClick={()=>setSelected(ids=>ids.filter(other=>other!==id))}><span className="truncate">{name}</span>
          {result&&!pageIdSet.has(id)&&<span className="shrink-0 text-muted-foreground">页外</span>}<span aria-hidden="true">×</span></button>;
      })}
      <Button size="sm" variant="link" onClick={()=>setReviewSelection(true)}>查看已选名单</Button>
      {result&&onPage.length>0&&onPage.length<selected.length&&<Button size="sm" variant="outline" onClick={()=>setSelected(onPage)}>只保留本页 {onPage.length} 位</Button>}
      <Button size="sm" onClick={()=>tagging(true)}>AI 打标</Button>
      <Button ref={joinProjectTrigger} size="sm" variant="outline" onClick={()=>{setTarget(projectId);setActionError('');changeProjectSelection({type:'open',ids:selected});}}>加入项目</Button>
      <Button size="sm" variant="ghost" onClick={()=>setSelected([])}>清空选择</Button>
    </div>}

   </div>
   <ErrorNotice error={error.replace(/^(筛选字段不存在|排序字段不存在)：(.*)$/,(_,action,key)=>action+'：'+fieldLabel(key))} retry={reload}/>
   {invalidRowScope&&<p role="alert" className="px-4 py-3 text-sm">此原表行链接缺少所属工作表，请从来源记录重新打开。</p>}
   {missingFeishuSheet&&<p role="alert" className="px-4 py-3 text-sm">所选工作表已不在最近同步的文档中。{feishu?.sheets?.length?'请选择其他飞书工作表。':'请核对飞书来源并重新同步。'}</p>}

   {loading||waitingForColumns?<div role="status" className="p-12 text-center text-sm text-muted-foreground">{loading?'正在读取完整数据的筛选结果…':'正在读取此数据集的列设置…'}</div>:result&&<>
    {overview&&!!result.items.length&&<div className="grid gap-4 p-4"><div className="flex flex-wrap items-center justify-between gap-3 text-sm"><label className="flex items-center gap-2">{selectPageCheckbox}选择本页达人</label>{sortControl}</div><div className="grid min-w-0 gap-4 lg:grid-cols-2 2xl:grid-cols-3">{result.items.map(row=><article key={row.id} className="grid min-w-0 content-start gap-3 rounded-lg border bg-white p-4"><div className="flex min-w-0 items-start gap-3">{row.creatorId&&<input className="mt-1" aria-label={selectionLabel(row)} type="checkbox" checked={selected.includes(row.creatorId)} onChange={e=>setSelected(old=>e.target.checked?[...new Set([...old,row.creatorId!])]:old.filter(id=>id!==row.creatorId))}/>}<div className="min-w-0 flex-1"><h2 className="break-words text-base font-semibold">{cardHeading(row)}</h2><FeishuIdentityStatus dataset={dataset} row={row}/><p className="mt-1 text-xs text-slate-600">{localRecord(row)?'本地记录':dataset==='creators'?`${display(row.values.platform)} · 账号记录`:datasets.find(([key])=>key===dataset)?.[1]}</p></div></div><dl className="grid min-w-0 gap-3 text-sm sm:grid-cols-2">{cardColumns.map(column=><div className="min-w-0" key={column.key}><dt className="text-xs text-slate-600">{column.label}</dt><dd className="mt-1 break-words line-clamp-3" title={display(row.values[column.key])}>{cell(column,row)}</dd></div>)}</dl><div className="mt-auto flex flex-wrap items-center gap-3 border-t pt-3"><Button size="sm" variant="outline" onClick={event=>inspectRecord(row,event.currentTarget)}>全部字段</Button>{row.factId&&<Button size="sm" variant="outline" onClick={()=>setFactId(row.factId!)}>查看与更正历史</Button>}{visibleColumns.length>7&&<span className="text-xs text-slate-600">还有 {visibleColumns.length-7} 个显示字段</span>}</div></article>)}</div></div>}
    {!overview&&<div className="max-w-full overflow-x-auto" tabIndex={0} aria-label="资源数据表，支持横向滚动"><table className="w-full table-fixed border-collapse text-left text-[13px]" style={{width:visible.reduce((sum,key)=>sum+width(key),0)+(rawSheet?134:146),minWidth:'100%'}}><colgroup><col style={{width:42}}/>{rawSheet&&<col style={{width:92}}/>}{visible.map(key=><col key={key} style={{width:width(key)}}/>)}{!rawSheet&&<col style={{width:104}}/>}</colgroup><thead className="bg-muted/30 text-muted-foreground"><tr><th className="sticky left-0 z-20 bg-white px-3 py-3">{selectPageCheckbox}</th>
     {rawSheet&&<th scope="col" className="sticky left-[42px] z-10 bg-white px-2 py-3 font-normal">原表行</th>}
     {visibleColumns.map((column,index)=><th key={column.key} className={`px-3 py-3 font-normal ${index===0?(rawSheet?'sticky left-[134px] z-10 bg-white':'sticky left-[42px] z-10 bg-white'):''}`} aria-sort={query.sort?.field===column.key?(query.sort.direction==='asc'?'ascending':'descending'):'none'}><button className="group flex w-full items-center gap-1 text-left" title={`${column.label}，点击排序`} disabled={!sortKey} onClick={()=>changeSort({field:column.key,direction:query.sort?.field===column.key&&query.sort.direction==='asc'?'desc':'asc'})}><span className="truncate">{column.label}</span><span aria-hidden="true" className={query.sort?.field===column.key?'text-primary':'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100'}>{query.sort?.field===column.key?(query.sort.direction==='asc'?'↑':'↓'):'↕'}</span></button></th>)}{!rawSheet&&<th className="px-3 py-3 font-normal">查看</th>}</tr></thead><tbody>{result.items.map(row=><tr key={row.id} className="border-t hover:bg-muted/20"><td className="sticky left-0 z-10 bg-white px-3 py-3">{row.creatorId?<input aria-label={selectionLabel(row)} type="checkbox" checked={selected.includes(row.creatorId)} onChange={e=>setSelected(old=>e.target.checked?[...new Set([...old,row.creatorId!])]:old.filter(id=>id!==row.creatorId))}/>:<span className="text-muted-foreground" title="此行未关联达人">—</span>}</td>
     {rawSheet&&<td className="sticky left-[42px] z-10 bg-white px-2 py-3"><button type="button" className="whitespace-nowrap text-primary hover:underline" aria-label={row.feishuRowNo?`查看飞书第 ${row.feishuRowNo} 行的全部字段`:'查看此原表行的全部字段'} onClick={event=>inspectRecord(row,event.currentTarget)}>{row.feishuRowNo?`查看第 ${row.feishuRowNo} 行`:'查看原行'}</button></td>}
     {visibleColumns.map((column,index)=><td key={column.key} className={`px-3 py-3 ${index===0?(rawSheet?'sticky left-[134px] z-10 bg-white':'sticky left-[42px] z-10 bg-white'):''}`}><div className="truncate" title={display(row.values[column.key])}>{cell(column,row)}</div>{index===0&&dataset==='creators'&&row.feishuSheetId&&<small className="block truncate text-xs text-muted-foreground">{feishu?.sheets?.find(s=>s.sheetId===row.feishuSheetId)?.title} · 第 {row.feishuRowNo} 行</small>}{index===0&&localRecord(row)&&<button type="button" className="block max-w-full truncate text-xs text-primary hover:underline" title={localName(row)} onClick={event=>inspectRecord(row,event.currentTarget)}>本地记录 · {localName(row)}</button>}{index===0&&dataset==='feishu'&&<FeishuIdentityStatus dataset={dataset} row={row}/>}</td>)}{!rawSheet&&<td className="px-3 py-3"><button className="whitespace-nowrap text-primary hover:underline" onClick={event=>inspectRecord(row,event.currentTarget)}>全部字段</button></td>}</tr>)}</tbody></table></div>}
    {!result.items.length&&<div className="grid justify-items-center gap-3 p-12 text-center text-sm text-slate-600"><p className="font-medium text-foreground">{emptyState==='page'?'当前页没有记录，匹配结果在其他页。':emptyState==='filtered'?'没有符合筛选条件的记录。':emptyState==='scope'&&query.feishuRowKey?'本次同步中未找到这条原表记录。':emptyState==='scope'?'当前指定范围内没有记录。':'这里还没有资料。'}</p><p>{emptyState==='filtered'?'可以调整条件或清空筛选，名单和来源范围会保留。':emptyState==='scope'&&query.feishuRowKey?'解除行定位后可以查看此工作表的其他记录。':emptyState==='scope'?'检查名单或来源范围，清除范围后可查看其他资料。':emptyState==='empty'&&dataset==='feishu'?(feishu?.syncedAt?`「${currentSheet?.title??feishu.title??'当前工作表'}」上次同步时没有数据行。`:'配置飞书来源后，点击“更新飞书”读取整份表格。'):emptyState==='empty'&&useFeishuEmpty?(matchingSheets.length?'可打开对应飞书原表核对资料。':feishu?.syncedAt?'可在飞书原表查看已同步的工作表。':'连接飞书并更新表格后，可在这里查看对应资料。'):emptyState==='empty'?'可同步飞书原表或在这里新增资料。':'返回第一页继续查看。'}</p><div className="flex flex-wrap justify-center gap-2">{emptyState==='page'?<Button variant="outline" onClick={()=>updateQuery({page:1})}>返回第一页</Button>:emptyState==='filtered'?<Button variant="outline" onClick={clearFilters}>清空筛选</Button>:emptyState==='scope'?<Button variant="outline" onClick={()=>updateQuery(query.feishuRowKey?{feishuRowKey:undefined}:{creatorId:undefined,creatorIds:undefined,sourceId:undefined})}>{query.feishuRowKey?'查看工作表其他记录':'清除当前范围'}</Button>:dataset==='feishu'?null:useFeishuEmpty?<>{matchingSheets.length?matchingSheets.map(sheet=><Button key={sheet.sheetId} variant="outline" onClick={()=>switchDataset('feishu',sheet.sheetId)}>{sheet.title} · {sheet.total} 行原表</Button>):<Button variant="outline" onClick={()=>switchDataset('feishu')}>查看飞书原表</Button>}</>:<><Button variant="outline" onClick={()=>switchDataset('feishu')}>查看飞书原表</Button>{dataset!=='source'&&<Button variant="outline" onClick={()=>setEditor(dataset==='creators'?'creator':dataset==='suppliers'?'supplier':dataset)}>{dataset==='creators'?'新增达人':dataset==='suppliers'?'新增供应商':`补录${factNames[dataset]}`}</Button>}</>}</div></div>}
    <footer className="flex flex-wrap items-center justify-between gap-3 border-t p-4 text-xs text-muted-foreground"><span>第 {result.page} / {Math.max(1,Math.ceil(result.total/result.pageSize))} 页</span><div className="flex items-center gap-2"><Select aria-label="每页条数" value={query.pageSize??30} onChange={e=>updateQuery({pageSize:Number(e.target.value)})}>{[30,50,100].map(n=><option key={n} value={n}>{n} 条 / 页</option>)}</Select><Button size="sm" variant="outline" disabled={result.page<=1} onClick={()=>updateQuery({page:result.page-1})}>上一页</Button><Button size="sm" variant="outline" disabled={result.page*result.pageSize>=result.total} onClick={()=>updateQuery({page:result.page+1})}>下一页</Button></div></footer>
   </>}
  </section>
  <Dialog open={tool!==null&&!columnDialog&&!saveDialog&&!deleting} onOpenChange={open=>{if(!open)void closeTool();}}>
   <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl" onCloseAutoFocus={e=>{e.preventDefault();if(!columnDialog&&!saveDialog&&!deleting)toolTrigger.current?.focus();}}>
    <DialogTitle>{tool==='filters'?'高级筛选':tool==='find'?'AI 找人':'表格设置'}</DialogTitle>
    <DialogDescription className={tool==='filters'||tool==='find'?'sr-only':undefined}>{tool==='filters'?'按字段组合筛选条件':tool==='find'?'查询达人、合作资料和业务统计':result?.grain??'调整当前视图与导出内容。'}</DialogDescription>
    {actionError&&<ErrorNotice error={actionError}/>}
    {tool==='filters'&&(<div className="grid gap-2 rounded-md border bg-muted/20 p-3"><div className="flex flex-wrap items-center gap-2 text-xs"><span>记录需要</span><Select aria-label="条件组合" value={match} onChange={e=>setMatch(e.target.value as 'all'|'any')}><option value="all">同时满足全部条件</option><option value="any">满足任一条件</option></Select><span className="text-muted-foreground">所有条件在同一条记录中匹配，未填写值与 0 分开。</span></div>{filters.map((filter,index)=>{const column=queryColumnByKey.get(filter.field),ops=operators(column);return <div key={index} className="flex flex-wrap items-center gap-2"><Select aria-label={`条件 ${index+1} 字段`} className="w-52" value={filter.field} onChange={e=>setFilters(old=>old.map((f,i)=>i===index?{field:e.target.value,op:operators(columnByKey.get(e.target.value))[0],value:''}:f))}>{retired(filter.field)?<option value={filter.field}>{fieldLabel(filter.field)}（旧视图字段）</option>:!column&&<option value={filter.field}>{fieldLabel(filter.field)}（已不可用）</option>}{columns.map(c=><option key={c.key} value={c.key}>{c.label} · {originLabel(c)}</option>)}</Select><Select aria-label={`条件 ${index+1} 运算`} className="w-36" value={filter.op} onChange={e=>setFilters(old=>old.map((f,i)=>i===index?{...f,op:e.target.value as LibraryOperator}:f))}>{ops.map(op=><option key={op} value={op}>{operatorLabels[op]}</option>)}</Select>{!['empty','not_empty'].includes(filter.op)&&(column?.type==='boolean'?<Select aria-label={`条件 ${index+1} 值`} className="w-44" value={filter.value??''} onChange={e=>setFilters(old=>old.map((f,i)=>i===index?{...f,value:e.target.value}:f))}><option value="">请选择</option><option value="true">是</option><option value="false">否</option></Select>:<Input aria-label={`条件 ${index+1} 值`} className="w-52" type={column?.type==='number'?'number':'text'} step="any" placeholder={column?.type==='date'?'如 2026-10-28':'输入匹配值'} value={filter.value??''} onChange={e=>setFilters(old=>old.map((f,i)=>i===index?{...f,value:e.target.value}:f))}/>)}<Button size="sm" variant="ghost" aria-label={`删除条件 ${index+1}`} onClick={()=>setFilters(old=>old.filter((_,i)=>i!==index))}>移除</Button></div>;})}<div className="flex gap-2"><Button variant="outline" size="sm" disabled={!columns.length||filters.length>=50} onClick={()=>{const column=defaultFilterColumn(columns);if(column)setFilters(old=>[...old,{field:column.key,op:operators(column)[0],value:''}]);}}>＋ 添加条件</Button><Button size="sm" variant="ghost" onClick={()=>void closeTool()}>取消</Button><Button size="sm" onClick={applyFilters}>应用条件</Button></div></div>)}
{tool==='find'&&<><LibraryFind ref={findRef} onPrepareTagging={prepareFinderTagging} sheets={feishu?.sheets??[]} onScope={next=>put({query:next,columns:[]},{savedId:""})} query={query} params={returnParams} selected={selected} projectId={projectId} manualDirty={manualDirty} contextKey={JSON.stringify([query,search,filters,match,projectId,selected])} columns={(query.filters??[]).map(({field})=>({...(queryColumnByKey.get(field)??{key:field,origin:'standard',type:'text',defaultVisible:false}),label:fieldLabel(field)}))} onApply={applyFindQuery} onContext={updateFindContext}/><details className="text-xs text-muted-foreground"><summary className="cursor-pointer">内容复核 {selected.length>0?`· 已选 ${selected.length} 位`:""}</summary><div className="mt-2 flex flex-wrap items-center gap-2"><Button type="button" size="sm" variant="link" onClick={()=>void findRef.current?.openReviewHistory()}>逐篇复核记录</Button><Button size="sm" variant="ghost" disabled={!selected.length} onClick={()=>void findRef.current?.reviewSelected()}>人工补笔记复核</Button></div></details><div className="flex justify-end"><Button variant="outline" onClick={()=>void closeTool()}>返回列表</Button></div></>}
    {tool==='settings'&&(<div className="grid gap-5">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="资源展示方式"><Button size="sm" variant={overview?'outline':'secondary'} aria-pressed={!overview} onClick={()=>switchLayout('table')}>完整表格</Button><Button size="sm" variant={overview?'secondary':'outline'} aria-pressed={overview} onClick={()=>switchLayout('overview')}>业务概览</Button></div>
      <div className="grid gap-2"><Field label="保存的视图"><Select value={activeView?.id??''} onChange={e=>{const saved=savedViews.find(v=>v.id===e.target.value);if(saved)put(saved.config,{savedId:saved.id});else put(config,{savedId:''});}}><option value="">当前临时视图</option>{savedViews.filter(v=>v.config.query.dataset!=='source').map(v=><option key={v.id} value={v.id}>{v.name}</option>)}</Select></Field>
       <div className="flex gap-2"><Button size="sm" variant="outline" disabled={!result||loading||waitingForColumns} onClick={()=>{setViewName(activeView?.name??'');setOverwrite(!!activeView);setActionError('');setSaveDialog(true);}}>保存视图</Button>{activeView&&<Button size="sm" variant="ghost" onClick={()=>{setActionError('');setDeleting(activeView);}}>删除视图</Button>}</div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4"><div><strong className="text-sm">显示列</strong><p className="text-xs text-muted-foreground">已显示 {visible.length} 列，共 {columns.length} 列。隐藏列仍可搜索和筛选。</p></div><Button size="sm" variant="outline" disabled={!canEditColumns||!columns.length} onClick={()=>{setColumnSearch('');setShowHistorical(false);setColumnDialog(true);}}>调整显示列</Button></div>
      {preferenceNotice}{viewError&&<ErrorNotice error={viewError} retry={loadViews}/>}
      {message&&<p role="status" className="text-xs text-muted-foreground">{message}</p>}
     </div>)}
   </DialogContent>
  </Dialog>
  <Dialog open={!!factId} onOpenChange={open=>{if(!open)setFactId('');}}><DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl"><DialogTitle>历史记录与更正</DialogTitle><DialogDescription>此条历史保留原始来源，更正与撤回沿用原业务流程。</DialogDescription><ErrorNotice error={factError} retry={reload}/>{factLoading?<p role="status" className="py-6 text-sm">正在读取历史记录…</p>:fact&&<HistoryList returnTo={libraryUrl} facts={[fact]} onReload={reload}/>}</DialogContent></Dialog>
  {params.get('tagging')==='1'&&<TaggingDialog creatorIds={selected} creatorNames={selectionNames} projectId={projectId||undefined} initialMode={params.get('tagMode')==='history'?'history':'new'} runId={params.get('tagRun')??undefined} onClose={()=>tagging(false)} onChanged={reload}/>}
  <Dialog open={columnDialog} onOpenChange={setColumnDialog}><DialogContent onCloseAutoFocus={e=>e.preventDefault()} className="max-h-[85vh] overflow-y-auto sm:max-w-2xl"><DialogTitle>显示列与顺序</DialogTitle><DialogDescription>{fromSheet?'按飞书表头顺序展示，可调整顺序或隐藏列。':'身份列固定在左侧，其他列可调整顺序。'}选择“显示全部字段”后，新增字段也会显示。</DialogDescription>{preferenceNotice}{columns.some(historicalAiColumn)&&<label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={showHistorical} onChange={e=>setShowHistorical(e.target.checked)}/>显示历史 AI 核验字段</label>}<Input aria-label="查找字段" placeholder="查找字段名称" value={columnSearch} onChange={e=>setColumnSearch(e.target.value)}/><div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={!canEditColumns} onClick={()=>changeColumns(orderedAllColumns(visible,defaultColumns.map(c=>c.key)),config.widths??{},true)}>显示全部字段</Button><Button size="sm" variant="outline" disabled={!canEditColumns} onClick={()=>changeColumns([],{},false,false)}>恢复默认列</Button></div><div className="grid gap-2">{[...visibleColumns,...columns.filter(c=>!visible.includes(c.key))].filter(c=>(!historicalAiColumn(c)||showHistorical||visible.includes(c.key)||!!columnSearch.trim())&&c.label.toLocaleLowerCase().includes(columnSearch.toLocaleLowerCase())).map(column=>{const index=visible.indexOf(column.key),checked=index>=0;return <div key={column.key} className="flex flex-wrap items-center gap-2 rounded-md border p-2"><label className="flex min-w-0 flex-1 items-center gap-2 text-sm"><input type="checkbox" checked={checked} disabled={!canEditColumns||column.key===fixedIdentity?.key||(checked&&visible.length===1)} onChange={e=>toggleColumn(column.key,e.target.checked)}/><span className="break-all">{column.label}<small className="ml-2 text-muted-foreground">{originLabel(column)}</small></span></label>{checked&&<><ColumnWidthInput label={column.label} value={width(column.key)} disabled={!canEditColumns} onChange={n=>changeColumns(visible,{...config.widths,[column.key]:n},!!config.allColumns)}/><Button size="sm" variant="ghost" disabled={!canEditColumns||index<=(fixedIdentity?1:0)} aria-label={`上移 ${column.label}`} onClick={()=>moveColumn(column.key,-1)}>↑</Button><Button size="sm" variant="ghost" disabled={!canEditColumns||column.key===fixedIdentity?.key||index===visible.length-1} aria-label={`下移 ${column.label}`} onClick={()=>moveColumn(column.key,1)}>↓</Button></>}</div>;})}</div><Button onClick={()=>setColumnDialog(false)}>完成</Button></DialogContent></Dialog>
  <Dialog open={!!inspect&&load.key===loadKey} onOpenChange={v=>{if(!v)setInspect(undefined);}}><DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl" onCloseAutoFocus={event=>{
    if(inspectTrigger.current?.isConnected&&!document.querySelector('[role="dialog"][data-state="open"]')){
      event.preventDefault();inspectTrigger.current.focus();
    }
  }}><DialogTitle>此条记录的全部字段</DialogTitle><DialogDescription>{result?.grain}。{dataset==='creators'&&fromSheet?'飞书字段取自同一条来源记录，其他来源可在达人档案查看。':'未填写的原始值保留为空。'}</DialogDescription>{inspect&&<><div className="flex flex-wrap items-center gap-2"><FeishuIdentityStatus dataset={dataset} row={inspect}/>{(dataset!=='feishu'||!query.feishuRowKey)&&<FeishuRowLink row={inspect} params={params} onNavigate={()=>setInspect(undefined)}/>}{inspect.creatorId&&<Button variant="outline" size="sm" asChild><Link to={withResourceReturn(`/resources/${inspect.creatorId}`,libraryUrl)}>达人档案与历史</Link></Button>}{inspect.organizationId&&<Button variant="outline" size="sm" asChild><Link to={withResourceReturn(`/suppliers/${inspect.organizationId}`,libraryUrl)}>供应商档案</Link></Button>}{inspect.factId&&<Button variant="outline" size="sm" onClick={()=>{setFactId(inspect.factId!);setInspect(undefined);}}>查看与更正历史记录</Button>}</div>{inspectLocal&&<h3 className="text-sm font-semibold">本地业务资料 · {localName(inspect)}</h3>}<dl className="grid gap-0 divide-y rounded-md border">{(inspectLocal?localDetailColumns(querySchema,inspect):columns).map(column=><div className="grid grid-cols-[minmax(100px,1fr)_minmax(0,3fr)] gap-4 p-3" key={column.key}><dt className="break-all text-xs text-muted-foreground">{column.label}<small className="mt-1 block">{originLabel(column)}</small></dt><dd className="whitespace-pre-wrap break-all text-sm">{cell(column,inspect,true)}</dd></div>)}</dl></>}</DialogContent></Dialog>
  <Dialog open={saveDialog} onOpenChange={v=>{if(!busy)setSaveDialog(v);}}><DialogContent onCloseAutoFocus={e=>e.preventDefault()}><DialogTitle>保存当前视图</DialogTitle><DialogDescription>保存数据范围、筛选、排序、显示列及列宽，之后可直接使用。</DialogDescription><ErrorNotice error={actionError}/><Field label="视图名称"><Input maxLength={80} value={viewName} onChange={e=>setViewName(e.target.value)} placeholder="例如：5 万粉以上美食达人"/></Field>{activeView&&<label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={overwrite} onChange={e=>setOverwrite(e.target.checked)}/>更新“{activeView.name}”（取消则另存为新视图）</label>}<Button disabled={!!busy||!viewName.trim()||loading||!result} onClick={saveView}>{busy==='save'?'正在保存…':'保存视图'}</Button></DialogContent></Dialog>
  <Dialog open={!!deleting} onOpenChange={v=>{if(!v&&!busy)setDeleting(undefined);}}><DialogContent onCloseAutoFocus={e=>e.preventDefault()}><DialogTitle>删除视图“{deleting?.name}”？</DialogTitle><DialogDescription>仅删除保存的筛选和展示配置，底表与业务记录保留。</DialogDescription><ErrorNotice error={actionError}/><Button variant="destructive" disabled={!!busy} onClick={deleteView}>{busy==='delete'?'正在删除…':'删除视图'}</Button></DialogContent></Dialog>
  <Dialog open={reviewSelection} onOpenChange={setReviewSelection}><DialogContent><DialogTitle>已选名单 · {selected.length} 位达人</DialogTitle><DialogDescription>包含其他页和当前筛选之外的勾选项。</DialogDescription>{selectedList}<Button onClick={()=>setReviewSelection(false)}>返回列表</Button></DialogContent></Dialog>
  <Dialog open={pickProject} onOpenChange={v=>{if(!v&&!busy)closeProjectPicker();}}><DialogContent onCloseAutoFocus={event=>{
    const target=joinProjectTrigger.current??searchField.current;
    if(target?.isConnected){event.preventDefault();target.focus();}
  }}><DialogTitle>将 {projectSelection?.length??0} 位达人加入项目</DialogTitle><DialogDescription>核对本次名单后加入待筛选。已经在项目中的达人会保留，加入后可查看新增与已有的人数。</DialogDescription><ErrorNotice error={actionError}/>{projectError&&<ErrorNotice error={projectError} retry={()=>setProjectAttempt(n=>n+1)}/>}
   {projectId?<p className="rounded-md bg-muted p-3 text-sm">目标项目　<strong>{targetProject?.name??'正在读取…'}</strong>{targetProject?.status==='archived'&&' · 已归档'}</p>:<Field label="目标项目"><Select disabled={!!busy} value={target} onChange={e=>setTarget(e.target.value)}><option value="">请选择项目</option>{projects.filter(p=>p.status!=='archived').map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>}
   {selectedList}<div className="flex justify-end gap-2"><Button variant="outline" disabled={!!busy} onClick={closeProjectPicker}>取消</Button><Button disabled={!!busy||!projectSelection?.length||!targetProject||targetProject.status==='archived'||!!nameError||projectSelection.some(id=>!selectionNames[id])} onClick={addToProject}>{busy==='project'?'正在加入…':'确认并查看本次名单'}</Button></div></DialogContent></Dialog>
  {editor==='creator'&&<ResourceEditor onClose={()=>setEditor(undefined)} onSaved={id=>navigate(withResourceReturn(`/resources/${id}`,libraryUrl))}/>}{editor==='supplier'&&<SupplierEditor onClose={()=>setEditor(undefined)} onSaved={id=>navigate(withResourceReturn(`/suppliers/${id}`,libraryUrl))}/>}{editor&&editor!=='creator'&&editor!=='supplier'&&<FactEditor kind={editor} onClose={()=>setEditor(undefined)} onSaved={()=>{setEditor(undefined);reload();}}/>}
 </div>;
}
