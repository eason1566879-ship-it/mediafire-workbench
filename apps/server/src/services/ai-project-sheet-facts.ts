import {projectSheetFieldLabels, type ProjectSheetRow, type ProjectSheetSource, type ProjectSheetView} from '../domain/project-sheet-contracts.js';
import type {LibraryFilter} from '../domain/library-contracts.js';
import {err} from '../domain/errors.js';
import {projectSheetCellUnavailable} from '../domain/project-sheet-contracts.js';
import {projectProgress} from '../domain/project-sheet-progress.js';

const sourceFields = {project:'项目', workbook:'工作簿', sheet:'工作表', source:'项目、工作簿或页签'};
const columns = {
  ...sourceFields, name: '达人昵称', status: '项目进度', schedule: '档期',
  publishedAt: '发布日期', attention: '待补资料', 'progress:brand':'客户反馈结果',
  'progress:accept':'达人接单意向', 'progress:confirmed':'二核合作结果', 'progress:execution':'履约进度'
};
const changeColumns = {
  ...sourceFields, name: '达人昵称', changedAt: '同步时间',
  change: '变更类型', changedFields: '变化的原列'
};
const normalize = (v: string) => v.trim().normalize('NFKC').toLowerCase();
const reportError = () => err.validation('项目提号表的字段或条件无效。');
const ops = new Set(['eq','neq','contains','empty','not_empty','gt','gte','lt','lte']);
const formulaError=(v:string)=>/^#(?:REF!|VALUE!|DIV\/0!|N\/A|NAME\?|NUM!|NULL!|ERROR!)$/iu.test(v.trim());
const unavailable=(v:string|undefined)=>v===undefined||projectSheetCellUnavailable(v)||formulaError(v);
const numeric = (v:string) => {
  const s=v.replace(/^[¥￥]\s*/u,'').replace(/[,，]/gu,'').trim();
  return /^[-+]?(?:\d+(?:\.\d+)?|\.\d+)$/u.test(s) && Number.isFinite(Number(s)) ? Number(s) : undefined;
};
function day(value:string){
  const m=/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[ T].*)?$/u.exec(value);
  if(!m)return;
  const [year,month,date]=m.slice(1).map(Number);
  const d=new Date(Date.UTC(year,month-1,date));
  return d.getUTCFullYear()===year&&d.getUTCMonth()===month-1&&d.getUTCDate()===date?d.toISOString().slice(0,10):undefined;
}
type RecordView = {data:Record<string,string>; source:ProjectSheetSource; rowNo?:number; creatorId?:string|null};
function sourceNames(s:ProjectSheetSource) {
  return {project:s.projectName,workbook:s.workbookTitle??'',sheet:s.sheetTitle,
    source:[s.projectName,s.workbookTitle,s.sheetTitle].filter(Boolean).join(' / ')};
}

export function projectSheetCatalog(sources:ProjectSheetSource[]){
  if(!sources.length)return;
  const labels:Record<string,string>={...columns};
  for(const s of sources){
    for(const key of Object.keys(s.mapping.fields) as (keyof typeof projectSheetFieldLabels)[])
      labels['mapped:'+key]=projectSheetFieldLabels[key];
    for(const h of s.headers)labels['raw:'+h]=h;
  }
  return {rows:labels,changes:changeColumns};
}

export const projectSheetInstructions = `
项目日常进度、品牌反馈、发布、排期、金额、各项目的提号以及同步变化优先用 query_project_sheet。历史合作/提报归档仍可用原业务工具。projectSheets 只含字段。
返回 {intent:"query_project_sheet",table:"rows"|"changes",filters:[{field,op,value}],fields:[字段键],mode:"list"|"count"|"people"|"distinct"|"sum"|"avg"|"min"|"max",metric?:字段键,groupBy?:字段键,sort?:{field,direction:"asc"|"desc"},limit?:1到50,subject?:"previous"|"selected",scopeFromPrevious?:"source"|"results"|"none"}。
先判断本轮查询范围：继续在同一项目或工作簿查另一件事，用 scopeFromPrevious:"source"，只保留项目来源，filters 写本轮条件；明确针对上一次命中名单继续缩小、求和或追问，用 "results"；全新范围用 "none"。不要把上轮的业务条件重复填入本轮 filters。只有用户指定某位达人时使用 subject。项目/达人名使用 project/name 条件。原表列 raw: 用于指定原列，跨表同义字段优先 mapped:。
工作簿用 workbook（文件名），页签用 sheet。用户经常用产品或活动简称指某一本项目提号表，默认以 source contains 原简称在项目、工作簿及页签中匹配；明确指定工作簿名时用 workbook contains。字段目录不包含这些名称。
status 表示提号进度（如 已发布、已确认合作），publishedAt 为核实过的发布日期，attention 可筛选「发布日期待同步」。问某人目前情况时列出相关进度、日期及待补资料。不要把有报价、曾提报一律视为已合作。
查客户认可、不能接、二次确认、已发布分别使用 progress:brand eq 客户认可、progress:accept eq 达人不可接、progress:confirmed eq 二核确认合作、progress:execution eq 已发布。以上事实各自独立，可组合。查已确认合作人数使用二核结果，即使已发布仍可命中。原列中的数字含义按该来源配置识别。审稿、寄样、下单、授权、结算等详情按当前项目原列回答。
changes 查询变更类型值 新增/更新/移除、变化的原列和同步时间。日期区间使用 yyyy-mm-dd 两项条件，金额字段可统计。一个项目的多个提号行可属于同一人，问人数用 people，问条数用 count，问项目数用 distinct 且 metric 为 project。涉及多类资料可将 query_project_sheet 作为 research_library 的一个步骤。`;

function currentRecord(r:ProjectSheetRow, source:ProjectSheetSource):RecordView{
  const data:Record<string,string>=Object.create(null);
  Object.assign(data,{...sourceNames(source),name:r.name,status:r.status,schedule:r.schedule??'',
    publishedAt:r.publishedAt??'',attention:r.attention.join('、')});
  const progress=projectProgress(r,source);
  for(const key of ['brand','accept','confirmed','execution'] as const){
    const value=progress[key];
    const mapping=source.mapping.fields[key==='execution'?'review':key];
    if(value==='无对应列')continue;
    const raw=r.values[mapping??''];
    data['progress:'+key]=value==='未填写'?'':value==='待同步'&&unavailable(raw)?raw:value;
  }
  for(const [h,v] of Object.entries(r.values))data['raw:'+h]=v;
  for(const [key,h] of Object.entries(source.mapping.fields))if(h&&Object.hasOwn(r.values,h))data['mapped:'+key]=r.values[h];
  return {data,source,rowNo:r.rowNo,creatorId:r.creatorId};
}

function matches(data:Record<string,string>,{field,op,value=''}:LibraryFilter){
  const raw=data[field];
  if(unavailable(raw))return false;
  const a=normalize(raw), b=normalize(value);
  if(op==='empty')return !a;
  if(op==='not_empty')return !!a;
  if(!a)return false;
  if(op==='contains')return a.includes(b);
  const left=numeric(a), right=numeric(b), da=day(a),db=day(b);
  if(op==='eq'||op==='neq'){
    const monetary=['mapped:quote','mapped:fee','mapped:settlement'].includes(field);
    const equal=a===b || (!!da&&da===db) || (monetary&&left!==undefined&&left===right);
    return op==='eq'?equal:!equal;
  }
  const order=left!==undefined&&right!==undefined?left-right:da&&db?da.localeCompare(db):undefined;
  if(order===undefined)return false;
  return op==='gt'?order>0:op==='gte'?order>=0:op==='lt'?order<0:order<=0;
}
function sortRecords(a:string,b:string){
  const left=numeric(a),right=numeric(b);
  return left!==undefined&&right!==undefined?left-right:a.localeCompare(b,'zh-CN',{numeric:true});
}
type Proposal=Record<string,unknown>;

export function readProjectSheetFacts(view:ProjectSheetView, proposal:Proposal, scope?:{creators?:Set<string>; priorFilters?:LibraryFilter[]}){
  const catalog=projectSheetCatalog(view.sources);
  if(!catalog)throw err.validation('当前范围还没有同步项目提号表。');
  const table=proposal.table??'rows';
  if(table!=='rows'&&table!=='changes')throw reportError();
  const labels:Record<string,string>=catalog[table];
  const known=(key:unknown):key is string=>typeof key==='string' && Object.hasOwn(labels,key);
  function field(key:unknown):string {
    if(known(key))return key;
    if(typeof key==='string'&&known('mapped:'+key))return 'mapped:'+key;
    if(typeof key==='string'&&known('raw:'+key))return 'raw:'+key;
    throw reportError();
  }
  const requestedFields=proposal.fields??(table==='rows'?['name','status','schedule','publishedAt']:['name','change','changedFields','changedAt']);
  if(!Array.isArray(requestedFields)||requestedFields.length>15)throw reportError();
  const fields=[...new Set(requestedFields.map(field))];
  const ownFilters=proposal.filters??[];
  if(!Array.isArray(ownFilters)||ownFilters.length>20)throw reportError();
  const nextFilters:LibraryFilter[]=ownFilters.map(f=>{
    const key=field(f?.field);
    // These virtual columns contain normalized decisions. The physical raw: column retains the original value.
    const affirmative:Record<string,string>={'progress:confirmed':'二核确认合作','progress:brand':'客户认可','progress:accept':'达人可接'};
    const yes=f.value==='是'||(key==='progress:confirmed'&&['确认合作','已确认合作','二核确定合作'].includes(f.value));
    const value=(f.op==='eq'||f.op==='neq')&&yes&&affirmative[key]?affirmative[key]:f.value;
    return {field:key,op:f.op,...(value!==undefined?{value}:{})};
  });
  // Older proposals use one flag for both source and result reuse. New predicates define
  // a new selection unless the planner explicitly identifies the previous result set.
  const inheritance=proposal.scopeFromPrevious??(proposal.inheritFilters===true?(nextFilters.length?'source':'results'):'none');
  if(!['none','source','results'].includes(String(inheritance)))throw reportError();
  const prior=(scope?.priorFilters??[]).filter(f=>inheritance==='results'||(inheritance==='source'&&Object.hasOwn(sourceFields,f.field)));
  const filters=[...prior,...nextFilters].filter((f,i,all)=>all.findIndex(other=>other.field===f.field&&other.op===f.op&&other.value===f.value)===i);
  if(filters.length>40||filters.some(f=>!f||!known(f.field)||!ops.has(f.op)||(!['empty','not_empty'].includes(f.op)&&(typeof f.value!=='string'||!f.value.trim()))))throw reportError();
  const mode=proposal.mode??'list';
  const groupKey=Array.isArray(proposal.groupBy)&&proposal.groupBy.length===1?proposal.groupBy[0]:proposal.groupBy;
  // A single grouping column without a separate metric asks for its distinct values.
  const distinctByGroup=mode==='distinct'&&proposal.metric===undefined&&groupKey!==undefined;
  const group=groupKey===undefined||distinctByGroup?undefined:field(groupKey);
  const metricKey=distinctByGroup?groupKey:proposal.metric;
  const metric=metricKey===undefined?undefined:field(metricKey);
  if(!['list','count','distinct','people','sum','avg','min','max'].includes(String(mode))||(!['list','count','people'].includes(String(mode))&&!known(metric))||(mode==='people'&&table==='changes'))throw reportError();
  if(mode==='list'&&group!==undefined)throw reportError();
  const limit=proposal.limit??12;
  if(typeof limit!=='number'||!Number.isInteger(limit)||limit<1||limit>50)throw reportError();
  const sources=new Map(view.sources.map(s=>[s.id,s]));
  const byKey=new Map((table==='changes'?view.rows:[]).map(r=>[r.sourceId+'\0'+r.key,r]));
  const records:RecordView[]=table==='rows'?view.rows.flatMap(r=>{
    const source=sources.get(r.sourceId);
    return source?[currentRecord(r,source)]:[];
  }):view.changes.flatMap(c=>{
    const source=sources.get(c.sourceId);
    if(!source)return [];
    const r=byKey.get(c.sourceId+'\0'+c.key);
    return [{source,rowNo:r?.rowNo,creatorId:c.creatorId??r?.creatorId,data:{...sourceNames(source),
      name:c.name,changedAt:c.at,change:{added:'新增',updated:'更新',removed:'移除'}[c.kind],changedFields:c.fields.join('、')}}];
  });
  const allowedCreators=scope?.creators;
  const scoped=allowedCreators?records.filter(r=>r.creatorId&&allowedCreators.has(r.creatorId)):records;
  const matched=scoped.filter(r=>filters.every(f=>matches(r.data,f)));
  const unevaluated=scoped.filter(r=>filters.some(f=>unavailable(r.data[f.field]))&&
    filters.every(f=>unavailable(r.data[f.field])||matches(r.data,f))).length;
  if(proposal.sort!==undefined){
    const sort=proposal.sort as {field?:unknown;direction?:unknown}|null;
    if(!sort||!['asc','desc'].includes(String(sort.direction)))throw reportError();
    const key=field(sort.field), direction=sort.direction==='asc'?1:-1;
    matched.sort((a,b)=>a.data[key]&&b.data[key]?direction*sortRecords(a.data[key],b.data[key]):Number(!a.data[key])-Number(!b.data[key]));
  }
  const grain=table==='rows'?'条提号记录':'条同步变更';
  const lines:string[]=[];
  const localValues:{kind:string;value:string}[]=[];
  const aggregates:{rowCount:number;value:number|null}[]=[];
  if(!matched.length)lines.push('本次查询在已同步的项目提号表中匹配到 0 '+grain+'。');
  else if(mode==='list'){
    lines.push('找到 '+matched.length+' '+grain+(matched.length>limit?'，列出前 '+limit+' 条。':'。'));
    for(const r of matched.slice(0,limit)){
      const parts=fields.map(f=>{
        const v=r.data[f];
        if(v?.trim()&&!unavailable(v))localValues.push({kind:'第'+(matched.indexOf(r)+1)+'条的'+labels[f],value:v});
        if(v===undefined)return labels[f]+' 本表无此列';
        if(formulaError(v))return labels[f]+' 飞书公式错误（'+v+'）';
        return labels[f]+' '+(v.trim()||(f==='publishedAt'&&r.data.attention?.includes('发布日期待同步')?'待同步':'未填写'));
      });
      lines.push(parts.join(' · ')+'（'+r.data.source+(r.rowNo?' 第 '+r.rowNo+' 行':'')+'）');
    }
  }else{
    const buckets=new Map<string,RecordView[]>();
    for(const r of matched){const key=group?r.data[group]||'未填写':'合计';const bucket=buckets.get(key);if(bucket)bucket.push(r);else buckets.set(key,[r]);}
    if(buckets.size>limit)lines.push('共 '+buckets.size+' 组，列出前 '+limit+' 组。');
    for(const [key,bucket] of [...buckets].slice(0,limit)){
      let result=bucket.length+' '+grain;
      if(mode==='distinct'&&known(metric)){
        const values=new Set(bucket.map(r=>r.data[metric]?.trim()).filter(v=>v&&!unavailable(v)));
        const displayed=[...values].slice(0,limit).join('、');
        if(displayed)localValues.push({kind:labels[metric]+'取值名单（最多'+limit+'项）',value:displayed});
        aggregates.push({rowCount:bucket.length,value:values.size});
        result=labels[metric]+'共 '+values.size+' 项'+(values.size?'：'+displayed+(values.size>limit?' 等':''):'');
      }else if(mode==='people'){
        const people=new Set(bucket.map(r=>r.creatorId).filter(Boolean)).size;
        const unresolved=bucket.filter(r=>!r.creatorId).length;
        result=people+' 位已关联达人'+(unresolved?'，另有 '+unresolved+' 条记录尚未关联达人':'');
      }else if(known(metric)&&['sum','avg','min','max'].includes(String(mode))){
        const numbers=bucket.map(r=>numeric(r.data[metric]??'')).filter((n):n is number=>n!==undefined);
        const value=!numbers.length?undefined:mode==='min'?numbers.reduce((a,b)=>Math.min(a,b)):mode==='max'?numbers.reduce((a,b)=>Math.max(a,b)):
          numbers.reduce((a,b)=>a+b,0)/(mode==='avg'?numbers.length:1);
        const op=mode==='min'?'最低':mode==='max'?'最高':mode==='avg'?'平均':'合计';
        result=labels[metric]+op+' '+(value===undefined?'无可用数值':value.toLocaleString('zh-CN',{maximumFractionDigits:4}));
        aggregates.push({rowCount:bucket.length,value:value??null});
        if(numbers.length<bucket.length)result+='（'+(bucket.length-numbers.length)+' 条缺少有效数值）';
      }
      lines.push(key+' · '+result);
    }
  }
  if(unevaluated)lines.push('另有 '+unevaluated+' 条记录的筛选字段未能从飞书读取，暂时无法判断。');
  const used=matched.length?[...new Set(matched.map(r=>r.source))]:view.sources;
  if(used.length)lines.push('来源：'+used.slice(0,12).map(s=>sourceNames(s).source+(s.lastError?'（最近同步失败，使用上次成功记录）':'')).join('、')+(used.length>12?' 等 '+used.length+' 张表':''));
  const ids=new Set(matched.map(r=>r.creatorId));
  if(used.length)localValues.push({kind:'仅来源名称',value:used.slice(0,12).map(s=>sourceNames(s).source).join('、')});
  const linkedPeople=new Set(matched.flatMap(r=>r.creatorId?[r.creatorId]:[])).size;
  const unlinkedRows=matched.filter(r=>!r.creatorId).length;
  const observation={mode,matchedRows:matched.length,linkedPeople,unlinkedRows,unknownFilterRows:unevaluated,aggregates,
    counted:`命中 ${matched.length} 条记录。按已关联身份去重可核实 ${linkedPeople} 位达人。`+(unlinkedRows?`另有 ${unlinkedRows} 条记录身份未关联，完整的独立达人数未知，不能把记录条数回答为达人人数。`:''),
    predicates:filters.map(f=>({field:labels[f.field],op:f.op,...(f.field.startsWith('progress:')&&['客户认可','二核确认合作','达人可接','达人不可接','已发布'].includes(f.value??'')?{value:f.value}:{})})),
    ...(mode==='distinct'&&known(metric)&&!group?{distinctField:labels[metric],distinctCount:new Set(matched.map(r=>r.data[metric]?.trim()).filter(v=>v&&!unavailable(v))).size}:{})};
  return {replyKind:'answer' as const,text:lines.join('\n'),observation,localValues,localFacts:{dataset:'feishu' as const,fields,
    ...(ids.size===1&&matched[0]?.creatorId?{creatorId:matched[0].creatorId}:{})},projectSheetPlan:{table,filters}};
}
