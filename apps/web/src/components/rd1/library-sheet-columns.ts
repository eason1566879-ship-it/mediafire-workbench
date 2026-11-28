import type { LibraryColumn, LibraryDataset, LibraryQuery, LibraryRow } from '../../../../server/src/domain/library-contracts';
import { libraryExtensionLabels } from '../../../../server/src/domain/library-field-labels';
import type { ColumnView } from './library-column-preferences';
import { creatorSourceKey } from '../../../../server/src/domain/creator-source-column';

export const sheetDatasets = new Set<LibraryDataset>(['creators','cooperation','submission','case','review','suppliers']);
const aiColumns = ['aiCurrentTags','aiTaggedAt','aiTagState'];
export const retiredCreatorLabels: Readonly<Record<string,string>> = {
  aiTags:'历史已采用标签（全部任务）',latestAnalysisTags:'旧核验任务已采用标签',analysisState:'旧核验任务状态',
  lastAnalyzedAt:'旧核验任务时间',analysisCount:'旧核验任务次数',sourceFile:'来源文件',sourceSheet:'来源工作表',
  sourceRow:'原始行号',importedAt:'导入时间',sourceNote:'来源说明',
};
const legacyLabels: Readonly<Record<string,string>> = {
  ...retiredCreatorLabels, displayName:'达人昵称',name:'供应商名称',type:'机构类型',note:'备注',projectName:'项目名称',
  dateValue:'记录日期',price:'历史价格（元）',title:'记录标题',contentType:'内容形式',organizationName:'关联供应商',
  identityStatus:'身份核实情况', aiCurrentTags:'最新 AI 标签',aiTaggedAt:'最近打标时间',aiTagState:'AI 打标状态',
  ...libraryExtensionLabels,
};
const technicalKey = (key:string) => key.startsWith('payload:') || key.startsWith('profile:');
function publicColumn(column:LibraryColumn): LibraryColumn | undefined {
  if (column.origin !== 'standard' || !technicalKey(column.key)) return column;
  const name = column.key.slice(column.key.indexOf(':')+1);
  const label = legacyLabels[column.key] ?? (/\p{Script=Han}/u.test(name) ? name : undefined);
  return label ? (label===column.label?column:{...column,label}) : undefined;
}

export function libraryPresentation(view:ColumnView,schema:LibraryColumn[],headers?:readonly string[]) {
  const dataset = view.query.dataset;
  const fromSheet = dataset === 'feishu' || sheetDatasets.has(dataset) && headers !== undefined;
  const byKey = new Map(schema.map(c => [c.key,c]));
  const trimLegacy = dataset==='creators' || sheetDatasets.has(dataset);
  let columns:LibraryColumn[];
  if (fromSheet) {
    const names = headers ?? schema.filter(c=>c.origin==='original').map(c=>c.key.slice('original:'.length));
    columns = [...new Set(names)].map(label => {
      const key = dataset==='creators'?creatorSourceKey(label):'original:'+label, existing=byKey.get(key);
      return existing ? {...existing,label} : {key,label,origin:'original',type:'text',defaultVisible:true};
    });
    if(dataset!=='feishu'){
      const extras=dataset==='suppliers'?['identityStatus']:[...aiColumns,'identityStatus'];
      for(const key of extras){const column=byKey.get(key);if(column)columns.push(column);}
    }
  } else {
    columns = schema.flatMap(column => {
      if(trimLegacy && column.origin==='standard' && Object.hasOwn(retiredCreatorLabels,column.key)) return [];
      const localized=publicColumn(column);
      return localized ? [localized] : [];
    });
  }
  const current = new Map(columns.map(c=>[c.key,c]));
  function retired(key:string) {
    if(current.has(key))return false;
    if(fromSheet)return true;
    if(trimLegacy && Object.hasOwn(retiredCreatorLabels,key))return true;
    return technicalKey(key) && !publicColumn(byKey.get(key)??{key,label:key,origin:'standard',type:'text',defaultVisible:false});
  }
  function fieldLabel(key:string) {
    if(current.has(key))return current.get(key)!.label;
    if(key.startsWith('original:'))return key.slice('original:'.length);
    const col=byKey.get(key), label=col&&publicColumn(col)?.label;
    if(label&&/\p{Script=Han}/u.test(label))return label;
    return Object.hasOwn(legacyLabels,key)?legacyLabels[key]:'已停用字段';
  }
  let config=view;
  if(fromSheet && view.columns.some(key=>!current.has(key)&&!key.startsWith('original:'))) {
    // Old named views and defaults often contain a few raw columns alongside the entire business schema.
    config={...view,columns:[],widths:undefined,...(dataset==='creators'?{allColumns:false}:{})};
  } else if(!fromSheet && (trimLegacy||view.columns.some(retired))) {
    config={...view,columns:view.columns.filter(key=>!retired(key)),
      ...(view.widths?{widths:Object.fromEntries(Object.entries(view.widths).filter(([key])=>!retired(key)))}:{})};
  }
  return {fromSheet,columns,config,byKey,retired,fieldLabel};
}

export function localDetailColumns(schema:LibraryColumn[],row:LibraryRow) {
  return schema.flatMap(column=>{
    const value=row.values[column.key];
    if(column.origin==='original' || value==null || value==='' || Array.isArray(value)&&!value.length) return [];
    if(column.origin==='standard' && ['aiTags','latestAnalysisTags','analysisState','lastAnalyzedAt','analysisCount'].includes(column.key))return [];
    const localized=publicColumn(column);
    return localized?[localized]:[];
  });
}

function identityHeader(label:string):'creator'|'supplier'|'person'|undefined {
  const normalized=label.replace(/[\s＊*]/g,'').replace(/[（(].*?[)）]/g,'');
  if(/^(达人昵称|达人名称|达人姓名|博主昵称|博主名称|达人|博主)$/.test(normalized))return 'creator';
  if(/^(供应商名称|供应商名|供应商|供应商单位|机构名称|公司名称|单位名称|单位)$/.test(normalized))return 'supplier';
  if(/^(昵称|姓名|名称|账号昵称)$/.test(normalized))return 'person';
}
export function originalNameKind(column:LibraryColumn) {
  return column.origin==='original'?identityHeader(column.label):undefined;
}

export function businessPreferenceSort(dataset:LibraryDataset,sort:LibraryQuery['sort'],explicit:boolean,headers?:readonly string[]) {
  if(!sort || explicit || !sheetDatasets.has(dataset))return sort;
  // A saved creator sort may intentionally use a historical field. It remains visible as a removable condition.
  if(dataset==='creators')return sort;
  if(Object.hasOwn(retiredCreatorLabels,sort.field))return;
  if(headers===undefined)return sort;
  const fields=new Set(headers);
  if(sort.field.startsWith('original:'))return fields.has(sort.field.slice('original:'.length))?sort:undefined;
  if(sort.field==='identityStatus' || dataset!=='suppliers'&&aiColumns.includes(sort.field))return sort;
  const kind=dataset==='suppliers'&&sort.field==='name'?'supplier':dataset!=='suppliers'&&sort.field==='displayName'?'creator':undefined;
  if(!kind)return;
  const matches=Array.from(fields).filter(header=>identityHeader(header)===kind);
  return matches.length===1?{...sort,field:'original:'+matches[0]}:undefined;
}

export function columnDetailPath(column:LibraryColumn,row:LibraryRow,supplierSheet:boolean,configuredName?:string|null) {
  const kind=originalNameKind(column);
  const identity=kind==='person'?(supplierSheet?'supplier':'creator'):kind;
  if(identity==='supplier'||column.key==='name')return row.organizationId&&'/suppliers/'+row.organizationId;
  if(identity==='creator'||column.key==='displayName'||column.origin==='original'&&column.label===configuredName)
    return row.creatorId&&'/resources/'+row.creatorId;
}

export function rowIdentityName(row:LibraryRow,identity?:LibraryColumn): string {
  const name = identity && row.values[identity.key];
  for(const value of [name,row.values.displayName,row.values.name,row.values.title,row.values.organizationName]){
    if(typeof value==='string'&&value.trim())return value;
  }
  return '';
}

export function creatorSelectionLabel(row:LibraryRow,identity?:LibraryColumn) {
  const name=typeof row.values.displayName==='string'&&row.values.displayName.trim() ||
    (identity && originalNameKind(identity)!=='supplier' && row.values[identity.key]);
  return typeof name==='string'&&name.trim() ? '选择达人 '+name :
    row.feishuRowNo ? '选择第 '+row.feishuRowNo+' 行关联达人' : '选择此行关联达人';
}
