import type {Db} from '../db/connection.js';
import type {AiChatMessage,AiChatPlan} from '../domain/ai-workspace-contracts.js';
import type {LibraryColumn,LibraryFilter,LibraryQuery} from '../domain/library-contracts.js';
import {prepareLibraryEvidence,queryLibraryEvidence} from './rd1-library.js';
import {readJson,requestHash} from './rd1-core.js';

type Clarification=NonNullable<AiChatMessage['clarification']>;
type Evidence=ReturnType<typeof queryLibraryEvidence>;
export type LookupReply=Pick<AiChatMessage,'text'|'result'|'plan'|'clarification'|'localFacts'> & {replyKind:'answer'|'clarification'};
type Field=Pick<LibraryColumn,'key'|'label'|'type'>;
const maxProbes=4;
const normalized=(s:string)=>s.normalize('NFKC').replace(/\s/gu,'').toLowerCase();
function tableName(db:Db,q:LibraryQuery){
 if(q.dataset==='feishu'){
  const name=db.prepare('SELECT title FROM feishu_sheets WHERE sheet_id=coalesce(?,(SELECT default_sheet_id FROM feishu_source WHERE id=1))').pluck().get(q.feishuSheetId??null);
  return typeof name==='string'&&name?'飞书原表「'+name+'」':'飞书原表';
 }
 return {creators:'全部达人',cooperation:'合作记录',submission:'提报记录',case:'优质案例',review:'红黑榜',suppliers:'供应商',source:'来源记录'}[q.dataset];
}
function label(column:Field){
 if(column.key==='aiCurrentTags')return '最新 AI 标签';
 if(column.key==='tags')return '达人档案分类';
 if(column.label.includes('达人历次来源'))return column.label;
 if(column.key.startsWith('accountOriginal:'))return '当前账号原表·'+column.label;
 return column.key.startsWith('original:')?'原表·'+column.key.slice(9):column.label;
}
function categoryFields(columns:Field[],historical:boolean){
 const current=new Set(columns.filter(c=>c.key.startsWith('accountOriginal:')).map(c=>c.label));
 return columns.filter(c=>c.type==='text'&&(c.key==='aiCurrentTags'||c.key==='tags'||
  /^(?:accountOriginal:|original:|custom:)/u.test(c.key)&&/(?:达人类型|达人分类|账号类型|内容类型|账号定位|内容分类|内容领域|达人领域|垂类|赛道|内容方向|风格|标签|^分类$|^类型$|^领域$)/u.test(c.key.startsWith('original:')?c.key.slice(9):c.label)))
  .filter(c=>historical?!c.key.startsWith('accountOriginal:'):!(c.key.startsWith('original:')&&current.has(c.key.slice(9))))
  .sort((a,b)=>Number(b.key.endsWith(':达人类型'))-Number(a.key.endsWith(':达人类型'))||Number(b.key.startsWith('original:'))-Number(a.key.startsWith('original:')));
}
function fieldTerms(field:Field){
 if(field.key==='aiCurrentTags')return ['最新ai标签','ai标签','ai风格','最新打标','系统打标'];
 if(field.key==='tags')return ['达人档案分类','原表／人工分类','人工分类','手工分类','人工标签'];
 return [field.label,field.key.startsWith('original:')?field.key.slice(9):field.label.split('（')[0]].map(normalized);
}
function specifiedFields(text:string,fields:Field[]){
 const question=normalized(text);
 return fields.filter(field=>fieldTerms(field).some(alias=>{
  const key=normalized(alias);
  // A bare “分类” or “标签” describes the ambiguity; “原表的分类” names a field.
  return ['类型','分类','标签','领域','风格'].includes(key)
   ?question.includes('原表'+key)||question.includes('原表的'+key)||question.includes(key+'字段') : question.includes(key);
 }));
}
function literalTerm(question:string,raw:Record<string,unknown>,fields:Field[],query:LibraryQuery){
 const keys=new Set(fields.map(c=>c.key));
 const fromFilter=query.filters?.find(f=>keys.has(f.field)&&['eq','contains'].includes(f.op)&&f.value&&normalized(question).includes(normalized(f.value)));
 const fromModel=[raw.categoryTerm,raw.term].find((v):v is string=>typeof v==='string'&&!!v.trim()&&v.length<=160&&normalized(question).includes(normalized(v)));
 const q=query.q?.trim();
 const hinted=/(分类|标签|类型|领域|风格|垂类|赛道)/u.test(question);
 const quoted=hinted?question.match(/[“「『"《]([^”」』"》]{1,120})[”」』"》]/u)?.[1]:undefined;
 // A planner can ask about the field while omitting the literal already supplied by the user.
 const prefix=question.trim().replace(/^(?:请问|麻烦|我想知道|想知道|帮我查一下|查一下|看看|看下)\s*/u,'');
 const named=prefix.match(/^([\p{L}\d·-]{1,24})(?:这个|这项|这种|这类)(?:分类|标签|类型|领域|风格)/u)?.[1];
 return {term:fromFilter?.value??fromModel?.trim()??(hinted&&q&&normalized(question).includes(normalized(q))?q:undefined)??quoted??named,fromFilter};
}
// For a simple head-count question this literal is only a hypothesis: show it as a choice after an exact local hit.
function possibleCountCategory(question:string){
 const match=question.trim().match(/^(?:请问|麻烦|帮我|想知道|我想知道|请|看看|看下|看一下|查下|查一下|查查|统计一下|目前|现在|库里|合作记录里)*\s*(?:有多少|多少)(?:个|位)?\s*([\p{L}\d·-]{2,24})的(?:达人|博主)(?:呢|吗)?[？?。]?$/u);
 const term=match?.[1];
 if(!term||/报价|预算|价格|粉丝|收入|万元|以内|以上|以下|不足|超过|大于|小于|不到|来自|居住|住在|所在|在[\p{L}]{1,8}(?:生活|工作)|留学|去过|到过|本地|同城|附近|地区|地域|城市|省份|[省市县区镇]$/u.test(term))return;
 return term;
}
const sameFilter=(a:LibraryFilter,b:LibraryFilter)=>a.field===b.field&&a.op===b.op&&(a.value??'')===(b.value??'');
function queryForField(plan:LibraryQuery,scope:LibraryQuery|undefined,field:string,term:string,replaced:LibraryFilter|undefined,replaceFields:Set<string>){
 const replaces=(f:LibraryFilter)=>(replaced&&sameFilter(f,replaced))||
  (replaceFields.has(f.field)&&!!f.value&&normalized(f.value)===normalized(term)&&['eq','contains'].includes(f.op));
 const others=(plan.filters??[]).filter(f=>!replaces(f));
 for(const f of scope?.filters??[]){
  if(replaces(f)||others.some(current=>sameFilter(current,f)))continue;
  others.push(f);
 }
 const op=replaced?.op==='contains'?'contains':'eq';
 const q=scope?.q?.trim()||((plan.q?.trim()===term)?undefined:plan.q);
 const filter={field,op,value:term} as LibraryFilter;
 return {...plan,q,filters:[...others.filter(f=>!sameFilter(f,filter)),filter],match:plan.match??scope?.match??'all',page:1,pageSize:30};
}
function description(q:LibraryQuery,columns:Field[]){
 const labels=new Map(columns.map(column=>[column.key,label(column)]));
 const operators:Record<LibraryFilter['op'],string>={eq:'为',neq:'不等于',contains:'包含',gt:'大于',gte:'至少',lt:'小于',lte:'至多',empty:'为空',not_empty:'有值'};
 const conditions=(q.filters??[]).map(f=>'「'+(labels.get(f.field)??f.field)+'」'+operators[f.op]+(f.value===undefined?'':'“'+f.value+'”'));
 if(q.q)conditions.unshift('全文包含“'+q.q+'”');
 return conditions.length?'按'+conditions.join(q.match==='any'?'或':'、')+'查找':'按当前范围查找';
}
function count(e:Evidence,people:boolean){
 if(e.unlinkedRows&&people)return `${e.result.total} 条记录，已关联 ${e.creatorCount} 位达人，另有 ${e.unlinkedRows} 条记录的达人身份待核实`;
 if(people)return e.creatorCount===e.result.total?`${e.creatorCount} 位达人`:`${e.creatorCount} 位达人（${e.result.total} 条记录）`;
 return `${e.result.total} 条记录`;
}
function wantsPeople(text:string,q:LibraryQuery){
 return /(?:多少|几|人数|数量|多少个).{0,10}(?:达人|博主|人)|(?:达人|博主).{0,10}(?:多少|几位|人数|数量)|多少人/u.test(text)||q.dataset==='creators';
}
function verifiedQueryNote(note:string,q:LibraryQuery){
 const plain=normalized(note).replace(/[“”「」"]/gu,'');
 if(q.dataset==='cooperation'&&/^(?:合作历史表|合作记录表?)每行是(?:一条|1条)合作记录$/u.test(plain))return true;
 const original=(q.filters??[]).filter(f=>f.field.startsWith('original:')).map(f=>normalized(f.field.slice(9)));
 return original.some(field=>
  plain.startsWith(field)&&/^(?:采用|使用|来自)(?:飞书)?原表(?:人工)?分类,?(?:而不是|并非|不是)(?:最新)?ai标签$/u.test(plain.slice(field.length))||
  plain.startsWith('按'+field)&&/^匹配(?:得到的)?是记录候选,达人数(?:量)?需(?:由)?系统按达人去重后统计,(?:当前)?无法在查询计划中(?:直接)?汇总$/u.test(plain.slice(field.length+1)));
}
function makeAnswer(db:Db,plan:AiChatPlan,e:Evidence,columns:Field[],people:boolean):LookupReply{
 const explanation=description(plan.query,columns);
 // The provider only planned a query. A limitation about its ability to aggregate is resolved by our local scan.
 const unresolved=plan.unresolved.flatMap(note=>note.split(/[;；。]|，(?=但|另)/u)).map(note=>note.trim()).filter(note=>note&&!verifiedQueryNote(note,plan.query)&&
  !/(?:(?:无法|不能|不支持|做不到).{0,16}(?:去重|统计独立达人数|计算去重人数)|(?:去重|唯一达人数量).{0,15}(?:无法统计|不能汇总|不支持))/u.test(note)&&
  !/^(?:(?:本次|当前|这里|这是|该项|按|查询的?是)\s*)*(?:飞书)?原表.{0,9}(?:分类|达人类型).{0,5}(?:不是|并非|不等于|不同于|不代表).{0,7}AI\s*(?:打标|标签)$/iu.test(note));
 const mainLimit=unresolved.length?(unresolved[0].length>120?unresolved[0].slice(0,119)+'…':unresolved[0]):'';
 if(unresolved.length&&!plan.query.q&&!plan.query.filters?.length){
  return {replyKind:'clarification',clarification:{scope:plan.query,options:[]},plan:{...plan,explanation,unresolved},
   text:`${tableName(db,plan.query)}中还缺少核实依据：${mainLimit}。`};
 }
 let leading='';
 let winner:string|undefined;
 const sort=plan.query.sort;
 const column=sort&&columns.find(c=>c.key===sort.field);
 if(sort&&column?.type==='number'&&e.result.items.length){
  const first=e.result.items[0],value=first.values[sort.field];
  if(value!=null&&value!==''){
   const top=e.result.items.filter(row=>row.values[sort.field]===value);
   const names=[...new Set(top.map(row=>row.values.nickname||row.values.displayName||row.values.name||row.values['original:达人昵称']).filter(Boolean))];
   if(names.length){
    const extreme=sort.direction==='desc'?'最高':'最低';
    const prefix=top.length===e.result.items.length&&top.length<e.result.total?'包括':'是';
    leading=`${column.label}${extreme}的${prefix}「${names.slice(0,5).join('」、「')}${names.length>5?'」等':'」'}，${sort.field==='followers'?Number(value).toLocaleString('zh-CN')+' 人':value}。`;
    if(top.length===1&&(e.result.total===1||e.result.items.length>1))winner=first.creatorId;
   }
  }else leading=`匹配记录都没有填写${column.label}，暂时无法排名。`;
 }
 return {replyKind:'answer',plan:{...plan,explanation,unresolved},result:e.result,
  ...(leading&&sort?{localFacts:{dataset:plan.query.dataset,fields:[sort.field],creatorId:winner}}:{}),
  text:leading+`在${tableName(db,plan.query)}中，${explanation}，${unresolved.length?'仅按已能核实的条件找到候选：':'匹配 '}${count(e,people)}。${unresolved.length?'仍需核实：'+mainLimit+'。':''}`};
}
const ask=(scope:LibraryQuery,text:string,options:Clarification['options']=[],defaultIndex?:number):LookupReply=>({
 replyKind:'clarification',text,clarification:{scope,options,...(defaultIndex===undefined?{}:{defaultIndex})},
});
export function businessQuestion(raw:unknown){
 if(typeof raw!=='string'||raw.length>800)return;
 // Keep the actual request for information. A planner's preceding prose is not local evidence.
 const parts=raw.trim().match(/[^。！？!?\n]+[？?]?/gu)??[];
 const question=(parts.filter(part=>/[？?]$/u.test(part)).at(-1)??parts.at(-1))?.trim();
 if(!question||question.length>240||/字段|哪(?:一)?(?:张表|个表|一列|个列)|表头|schema|https?:|据显示|(?:共|有|查到|找到|命中|匹配)\s*[\d一二三四五六七八九十]+\s*(?:人|位|条)/iu.test(question))return;
 if(/[？?]$/u.test(question)||/^(?:请|可以告诉我|能否提供|麻烦)/u.test(question))return question;
}
export function lookupReply(db:Db,text:string,raw:Record<string,unknown>,plan:AiChatPlan,columns:Field[],context?:LibraryQuery,previousPlan?:AiChatPlan|null,usePlannedQuery=false):LookupReply{
 if(usePlannedQuery&&!context&&raw.intent!=='clarify')
  return makeAnswer(db,plan,queryLibraryEvidence(db,plan.query),columns,wantsPeople(text,plan.query));
 const scope=context??{dataset:plan.query.dataset};
 const historical=/(?:历次来源|历次分类|历史(?:的)?(?:达人类型|原表分类|来源分类)|曾经.{0,8}(?:归类|分类))/u.test(text);
 const fields=categoryFields(columns,historical);
 // Older planners may select a creator-wide historical key. Respect explicit manual conditions and saved replies.
 if(plan.query.dataset==='creators'&&plan.query.filters){
  const keys=new Set(columns.map(c=>c.key));
  const filters=plan.query.filters.map(f=>{
   const prefix=historical?'accountOriginal:':'original:';
   if(!f.field.startsWith(prefix)||context?.filters?.some(prior=>sameFilter(prior,f)))return f;
   const key=(historical?'original:':'accountOriginal:')+f.field.slice(prefix.length);
   return keys.has(key)?{...f,field:key}:f;
  });
  plan={...plan,query:{...plan.query,filters}};
 }
 const explicit=specifiedFields(text,fields);
 const literal=literalTerm(text,raw,fields,plan.query);
 const suppliedTerm=literal.term;
 const possibleMismatch=explicit.length===1&&suppliedTerm&&!literal.fromFilter&&!/(?:而且|同时|并且|还要)/u.test(text)?plan.query.filters?.filter(f=>
  (f.op==='eq'||f.op==='contains')&&f.value&&
  normalized(f.value)===normalized(suppliedTerm)&&
  !context?.filters?.some(existing=>sameFilter(existing,f))):[];
 const fromFilter=literal.fromFilter??(possibleMismatch?.length===1?possibleMismatch[0]:undefined);
 const suppliedFilters=(plan.query.filters??[]).filter(f=>!context?.filters?.some(original=>sameFilter(f,original)));
 const guess=explicit.length===0&&suppliedFilters.length===0?possibleCountCategory(text):undefined;
 const tryCountTerm=!!guess&&(!suppliedTerm||guess.includes(suppliedTerm));
 const term=tryCountTerm?guess:literal.term??fromFilter?.value;
 const people=wantsPeople(text,plan.query);
 const clarifying=raw.intent==='clarify';
 const asksAi=fieldTerms({key:'aiCurrentTags',label:'',type:'text'}).some(name=>normalized(text).includes(name));
 if(asksAi&&!fields.some(f=>f.key==='aiCurrentTags')&&!/原表.{0,10}(?:列|字段)/u.test(text))
  return ask(scope,tableName(db,scope)+'没有系统的「最新 AI 标签」字段。要换到有账号标签的业务表查找吗？');
 const fallback=()=>{
  if(clarifying)return ask(scope,businessQuestion(raw.question)??(/[他她]/u.test(text)?'你指的是哪位达人？告诉我昵称或账号就可以。':'还缺一点线索。你想了解哪位达人或哪个项目？'));
  const reply=makeAnswer(db,plan,queryLibraryEvidence(db,plan.query),columns,people);
  if(reply.clarification)reply.clarification.scope=scope;
  return reply;
 };
 if(!term||term.length>160||!fields.length)return fallback();
 if(context&&context.dataset!==plan.query.dataset&&(context.filters?.length||context.q))return ask(scope,'当前表有已应用的筛选条件。要继续在当前表查，还是另选数据表？');
 const combinesNewWithManualOr=scope.match==='any'&&(scope.filters?.length??0)>1&&
  !scope.filters?.some(f=>fromFilter&&sameFilter(f,fromFilter))&&!/(?:或者|任一|其一|至少一项|或)/u.test(text);
 if(combinesNewWithManualOr||(context?.match!=='any'&&!!context?.filters?.length&&plan.query.match==='any'&&(plan.query.filters?.length??0)>1)){
  return ask(scope,'现有条件按“满足任一项”组合。这个分类要和原条件同时满足，还是作为另一项可选条件？');
 }
 const initial=explicit[0]??fields.find(f=>f.key===fromFilter?.field)??(tryCountTerm?fields.find(f=>f.key==='aiCurrentTags'):undefined)??fields[0];
 const probes=explicit.length?explicit:[initial,...fields.filter(f=>f!==initial)];
 const fromPrevious=!!previousPlan&&!!context&&scopeKey(previousPlan.query)===scopeKey(context);
 const switchField=explicit.length===1&&!/同时|并且|两者都|也要满足/u.test(text)&&(fromPrevious||/改按|改为|改看|换成|换到|切换|别按/u.test(text));
 const replaceFields=new Set(switchField?fields.filter(f=>f.key!==initial.key).map(f=>f.key):[]);
 const readings:{field:Field;query:LibraryQuery;evidence:Evidence}[]=[];
 const unavailable:string[]=[];
 const observe=prepareLibraryEvidence(db,plan.query);
 // The model may shorten a full category into a generic search term. Keep any actual manual keyword intact.
 const proposedQ=plan.query.q?.trim();
 const probePlan=tryCountTerm&&proposedQ&&normalized(term).includes(normalized(proposedQ))?{...plan.query,q:undefined}:plan.query;
 // In open conversation, prefer the account's original business category. Probe other interpretations
 // only when that source has no match. Keep explicit user constraints on restricted entry points.
 if(!context&&explicit.length<=1){
  const ordered=explicit.length?explicit:[...fields.filter(f=>/^(?:accountOriginal:|original:)达人类型$/u.test(f.key)),initial,...fields];
  const alternatives=new Set(fields.map(f=>f.key));
  for(const field of new Set(ordered)){
   const query=queryForField(probePlan,undefined,field.key,term,fromFilter,alternatives);
   const evidence=observe(query);
   if(evidence.result.total||explicit.length)return makeAnswer(db,{...plan,query},evidence,columns,people);
  }
 }
 for(const field of probes.slice(0,maxProbes)){
  const query=queryForField(probePlan,context,field.key,term,fromFilter,replaceFields);
  try{readings.push({field,query,evidence:observe(query)});}
  catch(error){if(field===initial)throw error;unavailable.push(label(field));}
 }
 const primary=readings[0],positive=readings.filter(r=>r.evidence.result.total>0);
 if(tryCountTerm&&!positive.length)return fallback();
 if(!readings.length)return ask(scope,'本次没有可核对的分类字段，请指定要查的表或字段。');
 const needsChoice=tryCountTerm||readings.length>1&&(clarifying||explicit.length>1||positive.some(r=>r!==primary));
 if(needsChoice&&positive.length){
  if(positive.length===1&&!unavailable.length&&explicit.length<=1&&probes.length<=maxProbes){
   const match=positive[0];
   return makeAnswer(db,{...plan,query:match.query},match.evidence,columns,match.query.dataset!=='suppliers');
  }
  const shown=readings.filter(r=>r===primary||r.evidence.result.total>0);
  const options=shown.map(r=>({label:label(r.field),query:r.query}));
  const facts=shown.map((r,i)=>`${i+1}. ${label(r.field)} · ${count(r.evidence,primary.query.dataset!=='suppliers')}`).join('\n');
  const suggested=positive.length===1?shown.indexOf(positive[0]):undefined;
  const question=suggested===undefined?'你想看哪一种结果？可以直接回复序号。':`要看按${options[suggested].label}筛出的名单吗？`;
  return ask(scope,`在${tableName(db,primary.query)}中查“${term}”，各字段的结果如下。\n${facts}\n${question}`+(unavailable.length?` “${unavailable.join('、')}”暂时未能核对。`:''),options,suggested);
 }
 const reply=makeAnswer(db,{...plan,query:primary.query},primary.evidence,columns,people);
 if(!positive.length&&readings.length>1)reply.text+=`另外核对了${readings.slice(1).map(r=>'「'+label(r.field)+'」').join('、')}，同一关键词也没有匹配记录。`;
 if(unavailable.length)reply.text+=`「${unavailable.join('、')}」暂时未能核对。`;
 return reply;
}
export function lastAssistant(db:Db,id:string,retryChoice=false){
 const row=db.prepare(`SELECT text,json_extract(payload_json,'$.clarification') AS clarification,json_extract(payload_json,'$.plan') AS plan,
   json_extract(payload_json,'$.result.total') AS total,json_extract(payload_json,'$.replyKind') AS kind
  FROM ai_chat_messages WHERE conversation_id=? AND role='assistant' AND (?=0 OR text<>'AI 返回了不支持的数据表，请换一种说法重试') ORDER BY rowid DESC LIMIT 1`).get(id,retryChoice?1:0) as
  {text:string;clarification:string|null;plan:string|null;total:number|null;kind:string|null}|undefined;
 return row?{...row,clarification:readJson<Clarification|null>(row.clarification,null),plan:readJson<AiChatPlan|null>(row.plan,null)}:undefined;
}
function scopeKey(q:LibraryQuery){
 return requestHash({dataset:q.dataset,sourceId:q.sourceId,creatorId:q.creatorId,creatorIds:q.creatorIds?.slice().sort(),feishuSheetId:q.feishuSheetId,feishuRowKey:q.feishuRowKey,q:q.q?.trim()||undefined,filters:q.filters??[],match:q.match??'all'});
}
function optionChoice(text:string,pending:Clarification){
 const answer=normalized(text).replace(/[！!。？?]/gu,'').replace(/^(?:是的?|对的?|好的?|没错)[,，、]\s*/u,'');
 if(/^(?:是|是的|对|对的|没错|是这个|就是这个|好的|好|可以|确定|没问题|对就是它)$/u.test(answer))return pending.defaultIndex??-1;
 const ordinal=answer.match(/^(?:就|看|按|选|那就)?第?(\d{1,3}|[一二三四五六七八九十])(?:个|项|种|条)?(?:看|吧|来查)?$/u);
 if(ordinal)return /^\d/u.test(ordinal[1])?Number(ordinal[1])-1:'一二三四五六七八九十'.indexOf(ordinal[1]);
 const name=answer.replace(/^(?:那就|好的[,，]?|是的[,，]?|就)?(?:按|看|选|用|查)?/u,'').replace(/(?:来看|来查|查找|看|查|吧)$/u,'');
 const matches=pending.options.flatMap((o,i)=>{
  const aliases=[normalized(o.label),normalized(o.label).replace(/^原表[「·]?/u,'').replace(/」$/u,'')];
  if(/^(?:当前账号)?原表·/u.test(o.label))aliases.push('原表','飞书原表','原表分类',normalized(o.label.split('·')[1]));
  if(o.label==='最新 AI 标签')aliases.push('ai标签','最新标签');
  if(o.label==='达人档案分类')aliases.push('人工分类','手工分类','原表/人工分类','档案分类');
  return aliases.includes(name)?[i]:[];
 });
 return matches.length===1?matches[0]:undefined;
}
export function followUpReply(db:Db,text:string,previous:ReturnType<typeof lastAssistant>,context?:LibraryQuery):LookupReply|undefined{
 const pending=previous?.clarification;
 if(!pending?.options.length)return;
 const index=optionChoice(text,pending);
 if(index===undefined)return;
 if(context&&scopeKey(context)!==scopeKey(pending.scope))return ask(context,'查找范围或筛选条件已经变化。请告诉我这次要查的关键词和字段。');
 const option=pending.options[index];
 if(!option)return ask(pending.scope,'你想看哪一项？'+pending.options.map((o,i)=>`${i+1}. ${o.label}`).join('，'),pending.options,pending.defaultIndex);
 const query={...option.query,...(context?.sort?{sort:context.sort}:{})};
 const evidence=queryLibraryEvidence(db,query);
 const plan={query,explanation:'',unresolved:[]};
 return makeAnswer(db,plan,evidence,evidence.result.columns,query.dataset!=='suppliers');
}
export function explainPrevious(previous:ReturnType<typeof lastAssistant>,scope:LibraryQuery):LookupReply{
 if(!previous)return ask(scope,'这段对话还没有查询记录。你想先查什么？');
 if(previous.clarification)return {replyKind:'answer',text:'上轮还在确认查找口径。'+previous.text,clarification:previous.clarification};
 if(previous.kind==='answer'&&previous.plan&&!previous.plan.action)return {replyKind:'answer',text:'上轮'+previous.text+(previous.text.includes('位达人')?' 人数按达人档案去重。':' 记录数按符合筛选条件的表格行统计。')};
 if(previous.plan&&previous.total!==null)return {replyKind:'answer',text:`上轮按${previous.plan.query.filters?.length??0}项字段条件查询，保存时命中 ${previous.total} 条记录。这个数字按表格行计算。`};
 return ask(scope,'上一条回复没有已执行的查询。你想了解哪项筛选条件？');
}
