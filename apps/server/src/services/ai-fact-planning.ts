import {previousList} from './ai-discussed-creators.js';
import type {Db} from '../db/connection.js';
import {err} from '../domain/errors.js';
import type {LibraryColumn,LibraryDataset,LibraryFilter,LibraryQuery} from '../domain/library-contracts.js';
import {feishuBusinessHeaders} from './feishu-library.js';
import {getRelatedSupplierColumns,resolveRecordFacts} from './ai-record-facts.js';
import {queryLibrary} from './rd1-library.js';
import {analyzeLibrary} from './ai-library-analysis.js';
import {taggingRequest} from './ai-chat-tagging.js';

type Proposal=Record<string,unknown>;
// A project supplied in response to an identity question can itself identify the matching records.
export function projectClueReply(db:Db,text:string,previousQuestion:string,context:LibraryQuery|undefined,locked:boolean){
 if(!/合作/u.test(previousQuestion)||!/(?:项目|案子)/u.test(previousQuestion)||!/(?:他|她|哪位|达人|博主)/u.test(previousQuestion)||/价格|报价|金额|商务|日期|时间|联系/u.test(previousQuestion))return;
 const match=text.trim().match(/^(?:合作的?)?项目(?:的)?(?:名称|名字|名)?\s*(?:是|叫做?|为|[：:])\s*[「“《"]?([^，,。！？?!\n「」“”《》"]{1,100}?)[」”》"]?[。！]?$/u);
 const name=match?.[1]?.trim();
 if(!name||/什么|哪个|哪一个|多少|吗$|呢$/u.test(name))return;
 const answer=analyzeLibrary(db,{dataset:'cooperation',filters:[{field:'projectName',op:'eq',value:name}],groupBy:['displayName'],metrics:[{op:'count'}]},context,locked);
 return {...answer,text:'按项目名「'+name+'」核对：'+answer.text};
}
type Schema={dataset:LibraryDataset;columns:Pick<LibraryColumn,'label'|'key'|'type'>[]};
const historyTables:LibraryDataset[]=['cooperation','submission','case','review'];
const toolsTables:LibraryDataset[]=['creators','suppliers',...historyTables,'feishu'];
const recordFields={
 projectName:'项目名称',dateValue:'记录日期',title:'记录标题',contactName:'历史商务名称',
 price:'历史价格（元）',rebate:'返点比例',workUrl:'作品链接',organizationName:'关联供应商',
 reason:'原因／说明',contentType:'内容形式',factTags:'记录标签',subject:'评价对象',sentiment:'评价类别'
};
export const factInstructions=`
问“他现在的打标是什么”时优先读取当前账号 aiCurrentTags、aiTagState，多账号一起查时也选账号昵称和平台。只有追问历史才取历史标签。对于方案和判断题，区分已知条件、还缺的依据、下一步具体怎么做；用户已经说过的背景直接沿用。
用户想判断这位达人的历史合作价能否落在某个明确预算内，先读取合作项目和 price，可附 budgetQuote（从本轮逐字摘出的单一预算上限，例如“预算是200元”或“预算上限1.2万元”），让本机比较所有相关历史价格。不要为判断预算删掉超过预算的记录。若问价格区间、多个预算、最低门槛或缺少上限，请勿填写 budgetQuote。历史价格只能作为参考。
你负责理解日常说法、自行选表选列。优先用本轮给出的线索和本对话已确认的对象查证。用户仅补充昵称或项目名称时，结合之前未答完的问题继续查。项目名是合作记录的查询条件，不能当作达人昵称；仅给出项目名时可用 analyze_library 按 projectName 或原表合作项目过滤并按需分组。一般交流直接用 guide 自然回答。
selectedCount 是用户当前勾选的人数。只选一人且用户指向他时，read_records 可以用 subject:"selected"。否则“他／她”指向本对话已确定的一人时用 previous；没有可确定对象时，只问对方指的是哪位达人，可以给昵称或账号。不要猜另一段会话里的人，也不要问用户如何选字段或数据表。不要把项目名擅自纠正为另一个词。
你可以调用本地资料工具。先判断用户需要的交付物：要候选名单或人数使用查找；要知道某位达人的资料、之前做过什么、记录里的具体值，就用 read_records，由本地系统查到身份后继续读取相应资料。不要只给姓名筛选或把已提供的资料列列为待核实。
读取返回 {"intent":"read_records","targetName":"本轮出现的达人姓名原词","dataset":"存放答案的表","fields":["要回答的每一项字段键"]}。用户追问上轮同一位达人时可以用 "subject":"previous" 代替 targetName；必须有确定的上一位达人，切换人名时用本轮姓名。筛特定的记录可以追加 filters、match、sort，使用普通查询的条件格式。完整姓名可包含汉字、拉丁字母和“是”等字，以用户原文为准。
relatedRecordSchemas 提供可查的资料表和关联字段。在当前达人表中可以沿达人身份读取合作、提报、案例或评价，不需要用户先切表。feishu 是用户当前飞书工作表。原始表头用 original: 加完整原名，飞书表使用 schema 的实际字段键。若需要的表有未列出的字段可返回 {"intent":"describe_records","dataset":"所需表"} 取得字段目录后再选择。返回的字段将由系统按同一条业务记录配对读取。
问合作及商务时找合作记录，按需读取项目、该笔商务等列。记录上的“达人微信号/供应商”等混合列不能直接作为商务姓名。supplier: 开头的键读取这笔记录对应的供应商档案；若对接人在供应商档案中，选择资料目录里供应商的对接商务列，同时保留用户要求的该笔合作字段。问题涉及多项时在 fields 中一并返回。不要猜数据值。
直接询问某家供应商自身的资料时，使用 read_records，dataset 为 suppliers、targetName 为用户明确写出的机构名、fields 使用供应商原表字段或 contactName（登记的对接人）。supplier: 字段前缀只用于从业务记录引用供应商。
需要比较各组、排行、计算金额或频次、按字段整理统计时，使用 {"intent":"analyze_library","dataset":"目标表","filters":[],"groupBy":["分组字段键"],"metrics":[{"op":"count"},{"op":"avg","field":"price"}],"orderBy":{"metric":0,"direction":"desc"},"limit":5}。groupBy 可留空，最多两列。count 计行，distinct_creators 计已关联达人，distinct 配 field 统计该字段不同值，sum/avg/min/max 配数值 field（日期也可取最早或最晚）。metric 从 0 编号。追问只想换分组或排行时可结合上一轮 analysis 元数据；若仍要沿用上轮分析筛选，明确 inheritFilters:true。普通查几位达人、需要可勾选名单时继续使用原有查询。
同一问题涉及多张表、多个达人或几种统计时使用 {"intent":"research_library","targetName":"可选的共同达人姓名","steps":[{"intent":"read_records","dataset":"cooperation","fields":["projectName"]},{"intent":"read_records","dataset":"submission","fields":["projectName"]}]}。允许最多三个独立的 read_records/analyze_library；沿用上轮共同对象可在顶层指定 subject:"previous"。按需要选择资料表和字段，能在单张表同时读取的列不要分成多步。
一般找人、项目工作方法与操作咨询可返回 {"intent":"guide","advice":"直接给出简短中文建议或追问"}。方法建议不得断言库中的事实、实际人数、项目或已执行的操作；凡是需要本地事实来回答先用资料工具。没有足够信息时说明需要确认的一个业务口径。`;

export function guideReply(value:unknown){
 const advice=typeof value==='string'?value.trim():'';
 // Instructions and suggestions can be free-form. Claims about observed data belong to a local tool.
 if(!advice||advice.length>1600||/(?:经(?:过)?查询|我(?:已|刚刚)(?:经)?(?:查|读|执行|修改|删除|打标)|(?:查到|查得|查出|匹配到|记录显示|库里已有)|(?:资料库|资源库|库里|库中).{0,12}(?:有|包含)\s*[\d一二三四五六七八九十]|https?:\/\/)/iu.test(advice)){
  return {replyKind:'clarification' as const,text:'你想了解找人的方法，还是要查看某个达人的实际资料？'};
 }
 return {replyKind:'answer' as const,text:advice};
}

function relatedTables(context:LibraryQuery|undefined,locked:boolean){
 if(!context)return toolsTables;
 if(context.dataset==='feishu'||context.dataset==='suppliers')return toolsTables.filter(d=>d===context.dataset);
 if(locked&&context.dataset!=='creators')return toolsTables.filter(d=>d===context.dataset);
 return toolsTables.filter(d=>d!=='feishu');
}
const fieldInfo=({key,label}:Pick<LibraryColumn,'key'|'label'>)=>({key,label});

export function relatedRecordSchemas(db:Db,schema:Schema[],context:LibraryQuery|undefined,locked:boolean){
 const tables=relatedTables(context,locked);
 const custom=db.prepare("SELECT 'custom:'||id AS key, display_name AS label FROM custom_field_definitions WHERE entity_type IN ('creator','account') AND active=1 ORDER BY id").all() as {key:string;label:string}[];
 return {
  tables:tables.map(dataset=>({dataset,...(schema.some(table=>table.dataset===dataset)?{columnsInSchema:true}:{originalHeaders:feishuBusinessHeaders(db,dataset)??[]})})),
  historicalFields:recordFields,customFields:custom,
  supplierFields:tables.some(d=>historyTables.includes(d))?getRelatedSupplierColumns(db).map(fieldInfo):[]
 };
}
export function describeRecordTable(db:Db,dataset:unknown,context:LibraryQuery|undefined,locked:boolean){
 if(!relatedTables(context,locked).includes(dataset as LibraryDataset)&&!(dataset==='suppliers'&&(!locked||context?.dataset==='suppliers')))throw err.validation('所选资料表不在本次查找范围中。');
 const query:LibraryQuery=dataset===context?.dataset?context!:{dataset:dataset as LibraryDataset};
 const cols=queryLibrary(db,{...query,page:1,pageSize:1}).columns.map(fieldInfo);
 if(historyTables.includes(query.dataset))cols.push(...getRelatedSupplierColumns(db).map(fieldInfo));
 return {dataset:query.dataset,columns:cols};
}

// A result page can identify the subject only when it accounts for the entire saved result set.
// The id stays in this process; the model sees only whether the previous subject is available.
export function previousSubject(db:Db,conversationId:string):string|undefined{
 const discussed=previousList(db,conversationId);
 if(discussed.length)return discussed.length===1?discussed[0].id:undefined;
 const rows=db.prepare(`SELECT text, (SELECT u.text FROM ai_chat_messages u WHERE u.id=substr(ai_chat_messages.id,7) AND u.conversation_id=ai_chat_messages.conversation_id AND u.role='user') AS question,
  json_extract(payload_json,'$.localFacts.creatorId') AS subject,
  CASE WHEN json_type(payload_json,'$.result.items')='array' AND json_extract(payload_json,'$.result.total')=json_array_length(payload_json,'$.result.items')
   AND json_extract(payload_json,'$.replyKind') IS NOT 'clarification' THEN
   (SELECT CASE WHEN count(*)>0 AND count(*)=count(json_extract(value,'$.creatorId')) AND count(DISTINCT json_extract(value,'$.creatorId'))=1 THEN min(json_extract(value,'$.creatorId')) END
    FROM json_each(ai_chat_messages.payload_json,'$.result.items')) END AS singleCreator
  FROM ai_chat_messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC`).iterate(conversationId);
 for(const item of rows){
  const row=item as {subject:string|null;singleCreator:string|null;text:string;question:string|null};
  // Older replies to “给他打标” saved an empty result, although the person had already been identified.
  if(row.text==='请告诉我达人姓名，或先勾选达人，再说“给选中的人打标”。'&&row.question&&taggingRequest(row.question,{})?.kind==='previous')continue;
  return row.subject??row.singleCreator??undefined;
 }
}
function recallsIdentity(db:Db,id:string,name:string){
 const identities=db.prepare(`SELECT display_name AS name FROM creators WHERE id=@id
  UNION SELECT value FROM creators,json_each(creators.aliases) WHERE creators.id=@id
  UNION SELECT nickname FROM platform_accounts WHERE creator_id=@id
  UNION SELECT platform_user_id FROM platform_accounts WHERE creator_id=@id`).pluck().all({id}) as (string|null)[];
 const clean=(s:string)=>s.trim().normalize('NFKC').toLowerCase();
 return identities.some(entry=>entry&&clean(entry)===clean(name));
}
const operators=new Set(['contains','eq','neq','gt','gte','lt','lte','empty','not_empty']);
function recordOptions(raw:Proposal):Pick<LibraryQuery,'filters'|'match'|'sort'>{
 const criteria:Pick<LibraryQuery,'filters'|'match'|'sort'>={};
 if(raw.filters!==undefined){
  if(!Array.isArray(raw.filters)||raw.filters.length>50||raw.filters.some(f=>!f||typeof f.field!=='string'||!operators.has(f.op)||(f.value!==undefined&&typeof f.value!=='string')))throw err.validation('这次资料查询的筛选条件无效。');
  criteria.filters=(raw.filters as LibraryFilter[]).map(({field,op,value})=>({field,op,value}));
 }
 if(raw.match!==undefined){
  if(raw.match!=='all'&&raw.match!=='any')throw err.validation('这次资料查询的条件组合无效。');
  criteria.match=raw.match;
 }
 if(raw.sort!==undefined){
  const sort=raw.sort as LibraryQuery['sort'];
  if(!sort||typeof sort.field!=='string'||!['asc','desc'].includes(sort.direction))throw err.validation('这次资料查询的排序条件无效。');
  criteria.sort={field:sort.field,direction:sort.direction};
 }
 return criteria;
}
export function runFactProposal(db:Db,raw:Proposal,text:string,context:LibraryQuery|undefined,locked:boolean,priorId:string|undefined){
 if(!relatedTables(context,locked).includes(raw.dataset as LibraryDataset))throw err.validation('当前范围不能读取这张资料表，请选择相应资料表后重试。');
 if(!Array.isArray(raw.fields)||!raw.fields.length||raw.fields.length>12||raw.fields.some(key=>typeof key!=='string'||!key.trim()||key.length>1000))throw err.validation('需要选择 1 至 12 个要读取的资料字段。');
 const proposed=typeof raw.targetName==='string'?raw.targetName.trim():'';
 const quotedHere=proposed&&text.normalize('NFKC').toLowerCase().includes(proposed.normalize('NFKC').toLowerCase());
 const name=quotedHere?proposed:'';
 const recalled=priorId&&proposed&&recallsIdentity(db,priorId,proposed)&&/(?:[他她它]|这(?:位|名|个|两单|几笔)|上(?:一轮|面|述)|刚(?:刚|才)|同一个|这人|还是|那(?:位|个|两笔))/u.test(text);
 const id=!name&&(raw.subject==='previous'||recalled)?priorId:undefined;
 if(!id&&!name)return {text:'想查哪位达人的资料？可以告诉我达人昵称或账号。',replyKind:'clarification' as const};
 const quote=typeof raw.budgetQuote==='string'?raw.budgetQuote.trim():'';
 const budget=quote&&text.includes(quote)&&text.indexOf(quote)===text.lastIndexOf(quote)&&
  !/(?:起步|起价|至少|最低|起投|以上|预算.{0,16}(?:至|到|[-~～—])\s*\d)/u.test(text)
  ?quote.match(/^预算(?:上限|最多|不超过)?(?:是|为)?\s*(\d+(?:\.\d{1,2})?)\s*(万)?元$/u):null;
 const budgetLimit=budget?Number(budget[1])*(budget[2]?10000:1):undefined;
 return resolveRecordFacts(db,{targetName:name,creatorId:id,dataset:raw.dataset as LibraryDataset,fields:raw.fields as string[],context,lockDataset:locked,question:text,budgetLimit,...recordOptions(raw)});
}
