import type {Db} from '../db/connection.js';
import {err} from '../domain/errors.js';
import type {LibraryColumn,LibraryDataset,LibraryQuery,LibraryRow,LibraryValue} from '../domain/library-contracts.js';
import {queryLibrarySnapshot} from './rd1-library.js';

const tableNames:Partial<Record<LibraryDataset,string>>={creators:'全部达人',cooperation:'合作记录',submission:'提报记录',case:'优质案例',review:'红黑榜',suppliers:'供应商',feishu:'飞书原表'};
type Op='count'|'distinct_creators'|'distinct'|'sum'|'avg'|'min'|'max';
type Metric={op:Op;column?:LibraryColumn;label:string};
type Cell={value:number|string|null;observed?:number;unlinked?:number};
const fmt=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:4});
const visible=(value:LibraryValue|undefined):string[]=>(Array.isArray(value)?value:[value]).flatMap(v=>v==null||String(v).trim()===''?[]:[String(v).trim()]);

function readMetrics(raw:unknown,byKey:Map<string,LibraryColumn>):Metric[]{
 if(!Array.isArray(raw)||raw.length<1||raw.length>4)throw err.validation('请选择一至四个统计指标');
 const labels={sum:'合计',avg:'平均',min:'最低',max:'最高',distinct:'不同取值数'};
 return raw.map(item=>{
  if(!item||typeof item!=='object')throw err.validation('统计指标格式无效');
  const op:Op=item.op;
  if(op==='count')return {op,label:'记录数'};
  if(op==='distinct_creators')return {op,label:'达人人数'};
  if(!Object.hasOwn(labels,op))throw err.validation('统计方式无效');
  const column=byKey.get(item.field);
  if(!column)throw err.validation('统计字段不存在');
  if(op!=='distinct'&&column.type!=='number'&&!(column.type==='date'&&(op==='min'||op==='max')))throw err.validation('所选字段类型不适合这项统计');
  const name=column.type==='date'?(op==='min'?'最早':'最晚'):labels[op];
  return {op,column,label:name+column.label};
 });
}

function calculate(metric:Metric,rows:LibraryRow[]):Cell{
 if(metric.op==='count')return {value:rows.length};
 if(metric.op==='distinct_creators'){
  const linked=rows.flatMap(row=>row.creatorId?[row.creatorId]:[]);
  return {value:new Set(linked).size,unlinked:rows.length-linked.length};
 }
 const column=metric.column!;
 if(metric.op==='distinct')return {value:new Set(rows.flatMap(row=>visible(row.values[column.key]))).size};
 let sum=0,observed=0,extreme:string|number|null=null;
 for(const row of rows){
  const raw=row.values[column.key];
  if(raw==null||Array.isArray(raw)||String(raw).trim()==='')continue;
  const v=column.type==='date'?String(raw):Number(raw);
  if(typeof v==='number'&&!Number.isFinite(v))continue;
  observed++;
  if(typeof v==='number')sum+=v;
  if(extreme==null||(metric.op==='min'?v<extreme:v>extreme))extreme=v;
 }
 return {value:!observed?null:metric.op==='avg'?sum/observed:metric.op==='sum'?sum:extreme,observed};
}
function describe(metric:Metric,cell:Cell,rows:number){
 const value=typeof cell.value==='number'?fmt.format(cell.value):cell.value;
 if(value==null)return metric.label+'：未填写';
 if(metric.op==='count')return value+' 条记录';
 if(metric.op==='distinct_creators')return value+' 位已关联达人'+(cell.unlinked?'，另有 '+cell.unlinked+' 条记录身份待核实':'');
 return metric.label+'：'+value+(cell.observed!=null&&cell.observed<rows?'（'+cell.observed+'/'+rows+' 条有值）':'');
}
function groupsFor(rows:LibraryRow[],keys:string[]){
 if(!keys.length)return {groups:[{labels:[] as string[],rows}],multi:false};
 const groups=new Map<string,{labels:string[];rows:LibraryRow[]}>();
 let multi=false,assignments=0;
 for(const row of rows){
  let labels:(string|null)[][]=[[]];
  for(const key of keys){
   const values=[...new Set(visible(row.values[key]))];
   multi ||= values.length>1;
   const members=values.length?values:[null];
   if(labels.length*members.length>5000)throw err.validation('单条记录的分组取值太多，请选一个字段比较');
   labels=labels.flatMap(prev=>members.map(value=>[...prev,value]));
  }
  assignments+=labels.length;
  if(assignments>200000)throw err.validation('分组组合过多，请缩小范围或减少一个分组字段');
  for(const label of labels){
   const id=JSON.stringify(label),existing=groups.get(id);
   if(existing)existing.rows.push(row);
   else groups.set(id,{labels:label.map(v=>v??'未填写'),rows:[row]});
  }
 }
 return {groups:[...groups.values()],multi};
}

/** The model selects columns and operations. Values and arithmetic stay in this read transaction. */
export function analyzeLibrary(db:Db,request:Record<string,unknown>,context?:LibraryQuery,locked=true){
 const dataset=request.dataset as LibraryDataset;
 if(!Object.hasOwn(tableNames,dataset))throw err.validation('请选择目录中的业务表');
 const groupBy=request.groupBy??[], limit=request.limit??10;
 if(!Array.isArray(groupBy)||groupBy.length>2||groupBy.some(k=>typeof k!=='string')||new Set(groupBy).size!==groupBy.length)throw err.validation('请选择最多两个不同的分组字段');
 if(typeof limit!=='number'||!Number.isInteger(limit)||limit<1||limit>50)throw err.validation('请指定 1 至 50 个展示分组');
 const localFacts:{dataset:LibraryDataset;fields:string[];creatorId?:string}={dataset,fields:[]};
 const decision=(text:string)=>({replyKind:'clarification' as const,text,localFacts});
 if(context&&context.dataset!==dataset&&(context.dataset==='source'||context.dataset==='feishu'||context.feishuSheetId||context.feishuRowKey||locked&&context.dataset!=='creators')){
  return decision('当前查找范围是'+(tableNames[context.dataset]??'所选表')+'。要切到'+tableNames[dataset]+'做这项统计吗？');
 }
 if(context?.sourceId||context?.feishuRowKey&&!context.feishuSheetId)throw err.validation('来源范围无效');
 return db.transaction(()=>{
  const constrained=!!context&&(!!context.q||!!context.filters?.length||context.creatorId!==undefined||context.creatorIds!==undefined||context.feishuSheetId!==undefined||context.feishuRowKey!==undefined);
  const same=dataset===context?.dataset;
  if(context&&constrained&&!same&&(dataset==='suppliers'||context.dataset==='suppliers')){
   return decision('当前筛选限定在另一张表。要统计供应商，请先选择供应商表或清除名单限制。');
  }
  const additional=(request.filters as LibraryQuery['filters'])??[];
  const query:LibraryQuery={dataset,filters:additional,match:(request.match as LibraryQuery['match'])??'all'};
  if(same)Object.assign(query,{feishuSheetId:context.feishuSheetId,feishuRowKey:context.feishuRowKey,creatorId:context.creatorId,creatorIds:context.creatorIds});
  const {columns,rows:all}=queryLibrarySnapshot(db,query);
  let rows=all;
  if(context&&constrained&&(!same||context.q||context.filters?.length)){
   const scope=queryLibrarySnapshot(db,{...context,sort:undefined,page:undefined,pageSize:undefined});
   const allowed=new Set(scope.rows.map(row=>same?row.id:row.creatorId).filter(Boolean));
   rows=all.filter(row=>allowed.has(same?row.id:row.creatorId));
  }
  const byKey=new Map(columns.map(col=>[col.key,col]));
  for(const key of groupBy)if(!byKey.has(key))throw err.validation('分组字段不存在');
  const metrics=readMetrics(request.metrics,byKey);
  if(dataset==='suppliers'&&metrics.some(m=>m.op==='distinct_creators'))throw err.validation('供应商记录不能按达人身份计数');
  const order=(request.orderBy??{metric:0,direction:'desc'}) as {metric:number;direction:string};
  if(!order||!Number.isInteger(order.metric)||!metrics[order.metric]||!['asc','desc'].includes(order.direction))throw err.validation('统计排序方式无效');
  localFacts.fields=[...new Set([...groupBy,...metrics.flatMap(m=>m.column?[m.column.key]:[])])];
  const answer=(text:string)=>({replyKind:'answer' as const,text,localFacts});
  const source=tableNames[dataset]!;
  if(!rows.length)return answer(source+'在当前条件下有 0 条匹配记录。');
  if(groupBy.includes('displayName')&&rows[0].creatorId&&rows.every(row=>row.creatorId===rows[0].creatorId)){
   localFacts.creatorId=rows[0].creatorId;
  }
  const {groups,multi}=groupsFor(rows,groupBy);
  const summaries=groups.map(g=>({...g,cells:metrics.map(m=>calculate(m,g.rows))}));
  const line=(g:typeof summaries[number])=>metrics.map((m,i)=>describe(m,g.cells[i],g.rows.length)).join('，');
  const observation=()=>({matchedRows:rows.length,groupCount:groups.length,metrics:metrics.map(m=>m.label),
   numericalResults:summaries.slice(0,limit).map(g=>g.cells.map(c=>typeof c.value==='number'?c.value:null))});
  if(!groupBy.length)return {...answer(source+'中，'+line(summaries[0])+'。'),observation:observation()};
  summaries.sort((a,b)=>{
   const av=a.cells[order.metric].value,bv=b.cells[order.metric].value;
   if(av===null||bv===null){if(av!==bv)return av===null?1:-1;}
   else {const cmp=typeof av==='number'&&typeof bv==='number'?av-bv:String(av).localeCompare(String(bv),'zh-CN');
    if(cmp)return order.direction==='asc'?cmp:-cmp;}
   return a.labels.join(' / ').localeCompare(b.labels.join(' / '),'zh-CN');
  });
  const lines=summaries.slice(0,limit).map(g=>g.labels.join(' / ')+'：'+line(g));
  const heading=source+'共 '+fmt.format(rows.length)+' 条匹配记录，按'+groupBy.map(k=>byKey.get(k)!.label).join('、')+'分为 '+fmt.format(groups.length)+' 组'+(groups.length>limit?'，列出'+metrics[order.metric].label+(order.direction==='desc'?'最高':'最低')+'的 '+limit+' 组':'')+'。';
  return {...answer([heading,...lines,...(multi?['同一条记录可计入多个标签组。']:[])].join('\n')),observation:observation()};
 })();
}
