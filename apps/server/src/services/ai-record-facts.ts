import type {Db} from '../db/connection.js';
import type {AiChatMessage} from '../domain/ai-workspace-contracts.js';
import type {LibraryColumn,LibraryDataset,LibraryFilter,LibraryQuery,LibraryRow,LibraryValue} from '../domain/library-contracts.js';
import {libraryExtensionLabels} from '../domain/library-field-labels.js';
import {feishuBusinessHeaders} from './feishu-library.js';
import {queryLibrarySnapshot} from './rd1-library.js';
import {resolveResourceRedirect} from './rd1-merge.js';

export interface RecordFactsRequest {
 targetName:string;
 dataset:LibraryDataset;
 fields:string[];
 context?:LibraryQuery;
 creatorId?:string;
 filters?:LibraryFilter[];
 match?:'all'|'any';
 sort?:LibraryQuery['sort'];
 lockDataset?:boolean;
 question?:string;
 budgetLimit?:number;
}
type FactsReply=Required<Pick<AiChatMessage,'text'|'replyKind'|'localFacts'>>&{toolIssue?:'invalid_field'};
type Identity={id:string;displayName:string;exact:number};
const tables:Partial<Record<LibraryDataset,string>>={creators:'达人档案',cooperation:'合作记录',submission:'提报记录',review:'红黑榜',case:'优质案例',feishu:'飞书原表',suppliers:'供应商档案'};
const histories=new Set<LibraryDataset>(['cooperation','submission','review','case']);
const clean=(s:string)=>s.normalize('NFKC').replace(/\s+/gu,'').toLowerCase();
const cell=(value:LibraryValue|undefined):string=>Array.isArray(value)?value.filter(Boolean).join('、'):typeof value==='boolean'?(value?'是':'否'):String(value??'').trim();
const compact=(v:string)=>v.length<=300?v:v.slice(0,300)+'…（已截短）';
const businessContacts=new Set(['对接商务','商务姓名','商务名称','商务','联系人','历史商务名称']);

/** Describe traversable supplier fields, without loading any supplier cells into the model catalog. */
export function getRelatedSupplierColumns(db:Db):LibraryColumn[]{
 const columns=new Map<string,string>([['name','供应商名称'],['type','机构类型'],['contactName','登记的对接商务']]);
 for(const header of feishuBusinessHeaders(db,'suppliers')??[])columns.set('original:'+header,header);
 const keys=db.prepare("SELECT DISTINCT j.key FROM supplier_profiles s,json_each(CASE WHEN json_valid(s.profile_json) THEN s.profile_json ELSE '{}' END) j").pluck().all() as string[];
 for(const key of keys)columns.set('profile:'+key,libraryExtensionLabels['profile:'+key]??key);
 return [...columns].map(([key,label])=>({key:'supplier:'+key,label:'供应商档案·'+label,type:'text',origin:'standard',defaultVisible:false}));
}

function identities(db:Db,name:string,creatorId:string|undefined):Identity[]{
 if(creatorId&&!name){
  const row=db.prepare('SELECT id,display_name AS displayName,1 AS exact FROM creators WHERE id=?').get(resolveResourceRedirect(db,creatorId)) as Identity|undefined;
  return row?[row]:[];
 }
 if(!name)return [];
 // A literal fragment may omit the first character of a nickname. Rank exact names only after intersecting the active scope.
 return db.prepare(`WITH terms(id,value) AS (
  SELECT id,display_name FROM creators UNION ALL
  SELECT c.id,a.value FROM creators c JOIN json_each(CASE WHEN json_valid(c.aliases) THEN c.aliases ELSE '[]' END) a WHERE a.type='text' UNION ALL
  SELECT creator_id,nickname FROM platform_accounts UNION ALL SELECT creator_id,platform_user_id FROM platform_accounts
 ) SELECT c.id,c.display_name AS displayName,max(lower(t.value)=lower(@name)) AS exact
 FROM terms t JOIN creators c ON c.id=t.id WHERE instr(lower(t.value),lower(@name))>0 AND NOT EXISTS
 (SELECT 1 FROM merge_redirects m WHERE m.old_id=c.id AND m.entity_type='creator')
  AND (@id IS NULL OR c.id=@id)
  GROUP BY c.id ORDER BY exact DESC,c.display_name,c.id`).all({name,id:creatorId?resolveResourceRedirect(db,creatorId):null}) as Identity[];
}

function findColumn(field:string,columns:LibraryColumn[]){
 const direct=columns.find(c=>c.key===field);
 if(direct)return direct;
 const label=clean(field),matches=columns.filter(c=>clean(c.label)===label||clean(c.key.replace(/^original:/u,''))===label);
 const raw=matches.filter(c=>c.origin==='original');
 if(raw.length===1)return raw[0];
 if(matches.length===1)return matches[0];
 if(businessContacts.has(label))return columns.find(c=>c.key==='contactName')??columns.find(c=>c.key==='supplier:contactName');
 return undefined;
}

function relatedSuppliers(db:Db,rows=queryLibrarySnapshot(db,{dataset:'suppliers'}).rows){
 const byId=new Map(rows.map(r=>[r.organizationId,r]));
 const byName=new Map<string,LibraryRow[]>();
 for(const row of rows){
  const name=cell(row.values.name);
  const prior=byName.get(name)??[];
  prior.push(row);byName.set(name,prior);
 }
 const contacts=new Map<string,string[]>();
 const names=db.prepare(`SELECT DISTINCT c.name,a.organization_id AS org FROM contacts c JOIN contact_affiliations a ON a.contact_id=c.id
  WHERE (a.valid_to IS NULL OR a.valid_to>=date('now','localtime')) AND (a.valid_from IS NULL OR a.valid_from<=date('now','localtime'))
   AND (c.role IN ('商务','对接商务','商务对接') OR EXISTS (
    SELECT 1 FROM feishu_business_links l JOIN feishu_source s ON s.workbook_key=l.workbook_key
    WHERE l.slot='contact' AND l.entity_id=c.id)) ORDER BY c.name`).all() as {name:string;org:string}[];
 for(const row of names){
  const prior=contacts.get(row.org)??[];
  prior.push(row.name);contacts.set(row.org,prior);
 }
 return (fact:LibraryRow,key:string):{name:string;value:string}|undefined=>{
  // Mixed source columns can contain a private handle as well as a supplier. Only a unique, literal organization match is usable.
  let supplier=fact.organizationId?byId.get(fact.organizationId):undefined;
  if(!supplier){
   const candidates=new Set<LibraryRow>();
   for(const [field,value] of Object.entries(fact.values)){
    if(!field.startsWith('original:')||!['供应商','供应商名称','机构名称','达人微信号/供应商','达人微信/供应商'].includes(clean(field.slice(9))))continue;
    for(const r of byName.get(cell(value))??[])candidates.add(r);
   }
   if(candidates.size===1)supplier=[...candidates][0];
  }
  if(!supplier)return;
  const name=cell(supplier.values.name),contact=key==='contactName'||(key.startsWith('original:')&&businessContacts.has(clean(key.slice(9))));
  let value=cell(supplier.values[key]);
  if(contact){
   const registered=contacts.get(supplier.organizationId!)??[];
   const original=key==='contactName'?['对接商务','商务姓名','联系人'].map(k=>cell(supplier!.values['original:'+k])).find(Boolean):value;
   value=[...new Set([...(original?[original]:[]),...registered])].join('、');
  }
  return {name,value};
 };
}

function summarize(rows:LibraryRow[],fields:LibraryColumn[],supplierValue:ReturnType<typeof relatedSuppliers>|undefined){
 const groups=new Map<string,{line:string;count:number;rowNo?:number}>();
 for(const row of rows){
  const pairs=fields.map(col=>{
   let label=col.label.replace(/\s+/gu,' ').trim(),value=cell(row.values[col.key]);
   if(col.key.startsWith('supplier:')){
    const key=col.key.slice(9),entry=supplierValue?.(row,key);
    if(key==='name'){label='供应商';value=entry?.name??'';}
    else{
     const isContact=key==='contactName'||key.startsWith('original:')&&businessContacts.has(clean(key.slice(9)));
     if(isContact)label='对接商务（供应商档案）';
     value=entry?.value?entry.value+'（'+entry.name+'）':'';
    }
   }
   if(col.key==='organizationName'&&!value)value=supplierValue?.(row,'name')?.name??'';
   if(col.key==='contactName'&&!value){
    const contact=Object.keys(row.values).find(k=>k.startsWith('original:')&&businessContacts.has(clean(k.slice(9)))&&cell(row.values[k]));
    if(contact)value=cell(row.values[contact]);
    else {
     const entry=supplierValue?.(row,'contactName');
     value=entry?.value?entry.value+'（'+entry.name+'）':'';
     label=value?'对接商务（供应商档案）':'本次对接商务';
    }
   }
   return {label,value};
  });
  const key=JSON.stringify(pairs),existing=groups.get(key);
  if(existing){existing.count++;continue;}
  const line=pairs.map(({label,value})=>label+'：'+(value?compact(value):'未登记')).join('，');
  groups.set(key,{line,count:1,rowNo:row.feishuRowNo});
 }
 const shown=[...groups.values()].slice(0,25);
 return shown.map(group=>group.line+(group.count>1?'（'+group.count+' 条记录）':group.rowNo?'（原表第 '+group.rowNo+' 行）':''))
  .join('\n')+(groups.size>shown.length?'\n另有 '+(groups.size-shown.length)+' 组取值，可缩小条件继续查看。':'');
}

function currentTagAnswer(name:string,rows:LibraryRow[],question:string,fields:LibraryColumn[]){
 if(!/打标|标签|标的是什么/u.test(question)||/历史|以前|曾经|之前|时间|何时|什么时候|哪天|对比|变化/u.test(question))return;
 const tagKeys=['aiCurrentTags','aiTagState','aiTaggedAt','aiTags','latestAnalysisTags'];
 if(!fields.some(c=>c.key==='aiCurrentTags'||c.key==='aiTagState')||
  fields.some(c=>![...tagKeys,'platform','nickname','displayName'].includes(c.key)))return;
 const lines=rows.map(row=>{
  const tags=cell(row.values.aiCurrentTags),state=cell(row.values.aiTagState);
  const account=[cell(row.values.platform),cell(row.values.nickname)||cell(row.values.platformUserId)].filter(Boolean).join(' · ');
  const who=rows.length===1?`「${name}」`:account||'账号（昵称未登记）';
  if(tags)return who+'当前的 AI 标签是「'+tags+'」。';
  if(state==='未打标')return who+'目前还没有 AI 标签。';
  return who+'暂无可显示的 AI 标签。'+(state?'当前状态为「'+state+'」。':'');
 });
 return (rows.length>1?`「${name}」在当前范围有 ${rows.length} 条账号记录。\n`:'')+lines.slice(0,25).join('\n')+
  (lines.length>25?`\n另有 ${lines.length-25} 条，可按账号继续查。`:'');
}

/** Keep all row values inside the local response. Only the planner needs to know field names and relation types. */
export function resolveRecordFacts(db:Db,request:RecordFactsRequest):FactsReply{
 return db.transaction(()=>read(db,request))();
}
function readSupplier(db:Db,req:RecordFactsRequest,localFacts:FactsReply['localFacts']):FactsReply{
 const ask=(text:string):FactsReply=>({replyKind:'clarification',text,localFacts});
 const context=req.context;
 if(req.creatorId||context&&(context.creatorId||context.creatorIds!==undefined||context.dataset!=='suppliers'&&
  (context.q||context.filters?.length||context.sourceId||context.feishuSheetId||context.feishuRowKey||context.dataset!=='creators'&&req.lockDataset!==false)))
  return ask('当前范围限定了达人或业务记录。请到供应商表按机构名称查，或在合作记录中查看关联供应商。');
 const name=clean(req.targetName);
 if(!name)return ask('要查看哪家供应商？请告诉我机构名称。');
 const query:LibraryQuery=context?.dataset==='suppliers'?context:{dataset:'suppliers'};
 const {rows,columns}=queryLibrarySnapshot(db,query);
 let matches=rows.filter(r=>clean(cell(r.values.name)).includes(name));
 if(req.filters?.length){
  const allowed=new Set(queryLibrarySnapshot(db,{dataset:'suppliers',filters:req.filters,match:req.match}).rows.map(r=>r.id));
  matches=matches.filter(r=>allowed.has(r.id));
 }
 const exact=matches.filter(r=>clean(cell(r.values.name))===name);
 if(exact.length)matches=exact;
 if(!matches.length)return {replyKind:'answer',localFacts,text:'当前范围没有找到名称匹配「'+req.targetName+'」的供应商。'};
 if(matches.length>1)return ask('有 '+matches.length+' 家供应商名称匹配，请核对机构全名或再缩小筛选范围。');
 const supplier=matches[0],org=cell(supplier.values.name);
 const facts=relatedSuppliers(db,[supplier]);
 const contactColumn:LibraryColumn={key:'contactName',label:'登记的对接商务',type:'text',origin:'standard',defaultVisible:false};
 const catalog=[...columns,contactColumn],pairs=new Map<string,string>(),missing:string[]=[];
 for(const requested of req.fields){
  const key=requested.replace(/^supplier:/u,''),column=findColumn(key,catalog);
  if(!column){missing.push(key);continue;}
  const isContact=column.key==='contactName'||column.key.startsWith('original:')&&businessContacts.has(clean(column.key.slice(9)));
  const value=isContact?facts(supplier,column.key)?.value:cell(supplier.values[column.key]);
  pairs.set(column.label,compact(value??'')||'未登记');
 }
 if(!pairs.size)return {...ask('供应商档案没有所选字段。想查看哪些已有资料？'),toolIssue:'invalid_field'};
 const text='供应商「'+org+'」'+(supplier.feishuRowNo?'（原表第 '+supplier.feishuRowNo+' 行）':'')+'。\n'+[...pairs].map(([label,v])=>label+'：'+v).join('，')+
  (missing.length?'。未登记字段：'+missing.join('、'):'');
 return {replyKind:'answer',localFacts,text,...(missing.length?{toolIssue:'invalid_field' as const}:{})};
}
function read(db:Db,request:RecordFactsRequest):FactsReply{
 const {dataset,fields,context}=request;
 const localFacts:FactsReply['localFacts']={dataset,fields};
 const ask=(text:string):FactsReply=>({text,replyKind:'clarification',localFacts});
 const answer=(text:string):FactsReply=>({text,replyKind:'answer',localFacts});
 if(fields.length<1||fields.length>12)return ask('这次想了解哪些字段？可以选 1 至 12 项。');
 if(dataset==='suppliers')return readSupplier(db,request,localFacts);
 const table=tables[dataset];
 if(!table)return ask('请选择要读取的达人档案或业务记录。');
 const cross=context&&context.dataset!==dataset;
 if(cross&&(context.feishuSheetId||context.feishuRowKey||context.sourceId||context.dataset==='feishu'||context.dataset==='source'||(context.dataset!=='creators'&&request.lockDataset!==false)))
  return ask('当前查找范围限定在另一张表。要查看'+table+'，请先切换查找范围。');
 const name=request.targetName.trim();
 if(!name&&!request.creatorId)return ask('想看哪位达人的资料？可以告诉我昵称或平台账号。');
 let candidates=identities(db,name,request.creatorId);
 if(context?.creatorId){
  const allowed=resolveResourceRedirect(db,context.creatorId);
  candidates=candidates.filter(c=>c.id===allowed);
 }
 if(context?.creatorIds){
  const allowed=new Set(context.creatorIds.map(id=>resolveResourceRedirect(db,id)));
  candidates=candidates.filter(c=>allowed.has(c.id));
 }
 // When identity matching starts in a filtered roster or sheet, solve membership there before following relations.
 if(candidates.length&&context&&(context.q||context.filters?.length||context.feishuSheetId||context.feishuRowKey||context.sourceId||context.dataset!=='creators'&&candidates.length>1)){
  const source=queryLibrarySnapshot(db,context);
  const allowed=new Set(source.rows.map(r=>r.creatorId).filter(Boolean));
  candidates=candidates.filter(c=>allowed.has(c.id));
 }
 const exact=candidates.filter(c=>c.exact);
 if(exact.length)candidates=exact;
 if(!candidates.length)return answer('在当前范围没有找到与「'+(name||'上轮达人')+'」匹配的达人。');
 if(candidates.length>1){
  const samples=candidates.slice(0,4).map(c=>{
   const accounts=db.prepare('SELECT platform,platform_user_id FROM platform_accounts WHERE creator_id=? ORDER BY id').all(c.id) as {platform:string;platform_user_id:string|null}[];
   return c.displayName+(accounts.some(a=>a.platform_user_id)?'（账号 '+accounts.map(a=>a.platform_user_id).filter(Boolean).join('、')+'）':'');
  });
  return ask('找到 '+candidates.length+' 位可能的达人：'+samples.join('、')+'。请告诉我具体昵称或平台账号。');
 }
 const person=candidates[0];localFacts.creatorId=person.id;
 const query:LibraryQuery={...(context?.dataset===dataset?context:{}),dataset,creatorId:person.id};
 const snapshot=queryLibrarySnapshot(db,query);
 let rows=snapshot.rows;
 if(request.filters?.length||request.sort){
  const target=queryLibrarySnapshot(db,{...query,q:undefined,filters:request.filters,match:request.match,sort:request.sort??query.sort});
  const retained=new Set(rows.map(r=>r.id));
  rows=target.rows.filter(r=>retained.has(r.id));
 }
 if(!rows.length)return answer('已找到「'+person.displayName+'」，当前范围没有与这位达人关联的'+table+'。');
 const columns=histories.has(dataset)?[...snapshot.columns,...getRelatedSupplierColumns(db)]:snapshot.columns;
 const selected=fields.map(field=>findColumn(field,columns));
 const present=[...new Set(selected.filter((c):c is LibraryColumn=>!!c))];
 const missing=fields.filter((_,i)=>!selected[i]);
 if(dataset==='creators'&&!missing.length&&request.question){
  const summary=currentTagAnswer(person.displayName,rows,request.question,present);
  if(summary)return answer(summary);
 }
 if(!present.length)return {...ask(table+'里没有这些字段：'+missing.join('、')+'。想查看哪些已有资料？'),toolIssue:'invalid_field'};
 const supplier=present.some(c=>c.key.startsWith('supplier:')||c.key==='contactName'||c.key==='organizationName')?relatedSuppliers(db):undefined;
 const content=summarize(rows,present,supplier);
 let heading='「'+person.displayName+'」有 '+rows.length+' 条'+table+'。';
 if(dataset==='cooperation'&&request.budgetLimit!==undefined&&Number.isSafeInteger(Math.round(request.budgetLimit*100))&&present.some(col=>col.key==='price')&&!request.filters?.some(f=>f.field==='price')){
  const prices=rows.flatMap(row=>typeof row.values.price==='number'?[row.values.price]:[]);
  const within=prices.filter(price=>price<=request.budgetLimit!).length;
  heading+=prices.length?`按 ${request.budgetLimit} 元预算比较，${within} 笔在预算内，${prices.length-within} 笔超出预算。`:'这些记录都缺少历史价格，暂时无法判断预算是否合适。';
  if(prices.length&&prices.length<rows.length)heading+=`另有 ${rows.length-prices.length} 笔未登记价格。`;
  if(prices.length)heading+='本次报价还需要向对方确认。';
 }
 const text=heading+'\n'+content+(missing.length?'\n'+table+'未提供字段「'+missing.join('、')+'」。':'');
 return {...answer(text),...(missing.length?{toolIssue:'invalid_field' as const}:{})};
}
