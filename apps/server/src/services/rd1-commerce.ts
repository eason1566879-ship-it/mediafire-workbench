import type { Db } from '../db/connection.js';
import { err } from '../domain/errors.js';
import { newId, nowIso } from '../domain/ids.js';
import { assertNonNegativeCents } from '../domain/money.js';
import type { QuoteInput, ConfirmationInput, TaxBasis } from '../domain/rd1-contracts.js';
import { command, assertWritableCooperation, touchCooperation, localDay } from './rd1-core.js';
import { assertProjectWritable } from './project-service.js';
import { sanitizeExportText } from './export-service.js';
import { normalizeProfile } from '../domain/profile-identity.js';
import ExcelJS from 'exceljs';
import {getTagHistory} from './creator-tagging.js';

type Row = Record<string, any>;
type Mutation = { idempotencyKey: string; version?: number };
const parse = <T = Row>(v: string | null, fallback: T): T => v ? JSON.parse(v) : fallback;
const text = (v: unknown, label: string) => { if (typeof v !== 'string' || !v.trim()) throw err.validation(`${label}必填`); return v.trim(); };
function cents(v: unknown, label: string, nullable = false): number | null {
  if (v == null && nullable) return null;
  assertNonNegativeCents(v as number, label);
  if (!Number.isSafeInteger(v) || Number(v) < 0) throw err.validation(`${label}必须为安全范围内的整数分`);
  return v as number;
}
function sum(values: number[]) { return cents(values.reduce((a,b)=>a+b,0),'合计')!; }
function tax(value: unknown, required = false): TaxBasis {
  if (!['inclusive','exclusive','unknown'].includes(value as string) || (required && value === 'unknown')) throw err.validation('税口径必须明确');
  return value as TaxBasis;
}
function context(db: Db, id: string): Row {
  const r=db.prepare(`SELECT c.*,o.project_id,o.creator_id,cr.display_name FROM cooperations c JOIN opportunities o ON o.id=c.opportunity_id JOIN creators cr ON cr.id=o.creator_id WHERE c.id=?`).get(id) as Row|undefined;
  if (!r) throw err.notFound('本次合作不存在'); return r;
}
function writable(db: Db,id:string,version?:number) { assertWritableCooperation(db,id);const c=context(db,id);if(version!==undefined&&c.version!==version) throw err.conflict('本次合作已更新，请刷新后重试');return c; }
function versioned(db:Db,id:string,version:unknown){if(!Number.isSafeInteger(version)||Number(version)<1)throw err.validation('请刷新本次合作后重试（缺少版本）');return writable(db,id,version as number);}
function scope(db:Db,coopId:string,ids:string[]):Row[] {
  if(!Array.isArray(ids)||!ids.length||new Set(ids).size!==ids.length)throw err.validation('请选择不重复的交付范围');
  const c=context(db,coopId);
  return ids.map(id=>{
    const d=db.prepare(`SELECT d.*,a.creator_id AS account_creator_id,a.platform,a.namespace,a.platform_user_id,a.profile_url,a.nickname FROM deliverables d LEFT JOIN platform_accounts a ON a.id=d.account_id WHERE d.id=?`).get(id) as Row|undefined;
    if(!d||d.cooperation_id!==coopId||d.cancelled)throw err.validation('交付范围不属于本次合作或已取消');
    if(d.account_id&&d.account_creator_id!==c.creator_id)throw err.validation('账号不属于本次达人');
    return {deliverableId:d.id,accountId:d.account_id,platform:d.platform,namespace:d.namespace,platformUserId:d.platform_user_id,profileUrl:d.profile_url,accountNickname:d.nickname,contentType:d.content_type,quantity:d.quantity,intendedSchedule:d.intended_schedule,conditions:d.conditions};
  });
}
function sameScope(old:Row|undefined,current:Row):boolean {
  if(!old||!['accountId','platform','namespace','platformUserId','quantity','contentType','conditions','intendedSchedule'].every(key=>(old[key]??null)===(current[key]??null)))return false;
  const profileIdentity=(value:unknown)=>{try{const p=normalizeProfile(typeof value==='string'?value:null);return p.id?`${p.platform}:${p.namespace}:${p.id}`:null;}catch{return null;}};
  return profileIdentity(old.profileUrl)===profileIdentity(current.profileUrl);
}
function getQuote(db:Db,id:string):Row {
  const r=db.prepare('SELECT * FROM quote_revisions WHERE id=?').get(id) as Row|undefined;if(!r)throw err.notFound('报价不存在');
  const lines=(db.prepare('SELECT * FROM quote_lines WHERE quote_id=? ORDER BY rowid').all(id) as Row[]).map(l=>({deliverableId:l.deliverable_id,quantity:l.quantity,unitPriceCents:l.unit_price_cents,lineAmountCents:l.line_amount_cents}));
  const ids=(db.prepare('SELECT deliverable_id FROM quote_deliverables WHERE quote_id=? ORDER BY rowid').all(id) as Row[]).map(x=>x.deliverable_id as string);
  const adopted=(db.prepare('SELECT deliverable_id FROM quote_selections WHERE quote_id=?').all(id) as Row[]).map(x=>x.deliverable_id);
  return {id:r.id,cooperationId:r.cooperation_id,revisionNo:r.revision_no,providerName:r.provider_name,providerSnapshot:parse(r.provider_snapshot,{}),rebate:parse<Row>(r.provider_snapshot,{}).rebate??null,pricingMode:r.pricing_mode,deliverableIds:ids,lines,packageAmountCents:r.package_amount_cents,taxBasis:r.tax_basis,validUntil:r.valid_until,status:r.status,conditions:r.conditions,zeroPriceReason:r.zero_price_reason,adoptedDeliverableIds:adopted,createdAt:r.created_at};
}
export function listQuotes(db:Db,cooperationId:string):Row[] {context(db,cooperationId);return (db.prepare('SELECT id FROM quote_revisions WHERE cooperation_id=? ORDER BY revision_no DESC').all(cooperationId) as Row[]).map(r=>getQuote(db,r.id));}
function validQuote(q:Row) {if(q.status!=='valid'||(q.validUntil&&q.validUntil<localDay()))throw err.illegalConfirm('报价已过期或未生效，请记录新报价');tax(q.taxBasis,true);}
export function saveQuote(db:Db,input:QuoteInput):Row {
  return command(db,input.idempotencyKey,{action:'saveQuote',...input},()=>{
    const c=versioned(db,input.cooperationId,input.version), ds=scope(db,c.id,input.deliverableIds);
    const name=text(input.providerName,'报价提供方'), status=input.status??'valid';
    if(!['draft','valid'].includes(status))throw err.validation('报价状态无效');tax(input.taxBasis,status==='valid');
    if(input.rebate!=null&&(!Number.isFinite(input.rebate)||input.rebate<0||input.rebate>1))throw err.validation('返点须为0%至100%，未知请留空');
    if(input.validUntil&&(!/^\d{4}-\d{2}-\d{2}$/.test(input.validUntil)||Number.isNaN(Date.parse(input.validUntil))||new Date(input.validUntil).toISOString().slice(0,10)!==input.validUntil))throw err.validation('有效期日期无效');
    const org=input.providerOrgId?db.prepare('SELECT id,name FROM organizations WHERE id=?').get(input.providerOrgId) as Row: null;
    const contact=input.providerContactId?db.prepare('SELECT id,name,wechat,phone,email FROM contacts WHERE id=?').get(input.providerContactId) as Row:null;
    if(input.providerOrgId&&!org||input.providerContactId&&!contact)throw err.validation('报价提供机构或商务不存在');
    let amount:number|null=null;let lines:Row[]=[];
    if(input.pricingMode==='package')amount=cents(input.packageAmountCents,'包价');
    else if(input.pricingMode==='itemized'){
      if(!input.lines||input.lines.length!==ds.length||new Set(input.lines.map(l=>l.deliverableId)).size!==ds.length)throw err.validation('每个交付项必须有且仅有一条报价明细');
      lines=input.lines.map(l=>{const d=ds.find(d=>d.deliverableId===l.deliverableId);if(!d||l.quantity!==d.quantity||!Number.isSafeInteger(l.quantity))throw err.validation('报价数量必须与交付范围一致，部分数量请先拆分');const unit=cents(l.unitPriceCents,'单价')!;return {...l,lineAmountCents:cents(unit*l.quantity,'行价')};});sum(lines.map(l=>l.lineAmountCents));
    }else throw err.validation('计价方式无效');
    if(amount===0||lines.some(l=>l.unitPriceCents===0))text(input.zeroPriceReason,'零价或置换依据');
    const id=newId('q'),revision=(db.prepare('SELECT COALESCE(MAX(revision_no),0)+1 AS n FROM quote_revisions WHERE cooperation_id=?').get(c.id) as Row).n;
    db.prepare(`INSERT INTO quote_revisions(id,opportunity_id,cooperation_id,revision_no,provider_name,provider_contact_id,provider_org_id,provider_snapshot,zero_price_reason,pricing_mode,package_amount_cents,tax_basis,valid_until,status,conditions,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,c.opportunity_id,c.id,revision,name,input.providerContactId??null,input.providerOrgId??null,JSON.stringify({name,organization:org,contact,scope:ds,rebate:input.rebate??null}),input.zeroPriceReason??null,input.pricingMode,amount,input.taxBasis,input.validUntil??null,status,quoteCondition(input.conditions),nowIso());
    for(const d of ds)db.prepare('INSERT INTO quote_deliverables(quote_id,deliverable_id) VALUES(?,?)').run(id,d.deliverableId);
    for(const l of lines)db.prepare('INSERT INTO quote_lines(id,quote_id,deliverable_id,quantity,unit_price_cents,line_amount_cents) VALUES(?,?,?,?,?,?)').run(newId('ql'),id,l.deliverableId,l.quantity,l.unitPriceCents,l.lineAmountCents);
    touchCooperation(db,c.id);return getQuote(db,id);
  });
}
export function adoptQuote(db:Db,cooperationId:string,input:Mutation&{quoteId:string}):Row {
  return command(db,input.idempotencyKey,{action:'adoptQuote',cooperationId,...input},()=>{
    versioned(db,cooperationId,input.version);const q=getQuote(db,input.quoteId);if(q.cooperationId!==cooperationId)throw err.validation('报价不属于本次合作');validQuote(q);scope(db,cooperationId,q.deliverableIds);
    // Replacing one item of a previously selected package also unselects its other items.
    const old=db.prepare('SELECT DISTINCT quote_id FROM quote_selections WHERE cooperation_id=?').all(cooperationId) as Row[];
    for(const r of old){const prev=getQuote(db,r.quote_id);if(prev.pricingMode==='package'&&prev.deliverableIds.some((id:string)=>q.deliverableIds.includes(id)))db.prepare('DELETE FROM quote_selections WHERE cooperation_id=? AND quote_id=?').run(cooperationId,prev.id);}
    for(const id of q.deliverableIds)db.prepare('INSERT INTO quote_selections(cooperation_id,quote_id,deliverable_id) VALUES(?,?,?) ON CONFLICT(cooperation_id,deliverable_id) DO UPDATE SET quote_id=excluded.quote_id').run(cooperationId,q.id,id);
    touchCooperation(db,cooperationId);return getQuote(db,q.id);
  });
}

export interface BatchItemInput {cooperationId:string;deliverableIds:string[];clientPriceCents?:number|null;clientTaxBasis:TaxBasis;zeroPriceReason?:string}
export interface BatchInput {projectId:string;batchId?:string;version?:number;name?:string;items:BatchItemInput[];idempotencyKey:string}
function batchVersion(batch:Row,version:unknown){if(!Number.isSafeInteger(version)||version!==batch.version)throw err.conflict('提报批次已更新，请重新读取后再操作');}
function getBatch(db:Db,id:string):Row {
 const r=db.prepare('SELECT * FROM submission_batches WHERE id=?').get(id) as Row|undefined;if(!r)throw err.notFound('提报批次不存在');
 const items=(db.prepare('SELECT * FROM submission_items WHERE batch_id=? ORDER BY rowid').all(id) as Row[]).map(i=>({id:i.id,cooperationId:i.cooperation_id,deliverableIds:(db.prepare('SELECT deliverable_id FROM submission_item_deliverables WHERE item_id=? ORDER BY rowid').all(i.id) as Row[]).map(x=>x.deliverable_id),clientPriceCents:i.client_price_cents,clientTaxBasis:i.client_tax_basis??'unknown',zeroPriceReason:i.zero_price_reason,feedback:i.feedback,snapshot:parse(i.snapshot,null),perDeliverable:Object.fromEntries((db.prepare('SELECT * FROM submission_item_feedback WHERE item_id=?').all(i.id) as Row[]).map(f=>[f.deliverable_id,{feedback:f.feedback,note:f.note,updatedAt:f.updated_at}]))}));
 return {id:r.id,projectId:r.project_id,name:r.name,version:r.version,status:r.status,submittedAt:r.submitted_at,createdAt:r.created_at,items};
}
export function listBatches(db:Db,projectId:string):Row[]{return (db.prepare('SELECT id FROM submission_batches WHERE project_id=? ORDER BY created_at DESC,rowid DESC').all(projectId) as Row[]).map(b=>getBatch(db,b.id));}
function writeBatch(db:Db,input:BatchInput):Row {
 assertProjectWritable(db,input.projectId);if(!input.items?.length)throw err.validation('请至少选择一项提报范围');
 const id=input.batchId??newId('batch');if(input.batchId){const old=getBatch(db,id);batchVersion(old,input.version);if(old.projectId!==input.projectId||old.status!=='draft')throw err.locked('已锁定批次请复制为新草稿');db.prepare('DELETE FROM submission_items WHERE batch_id=?').run(id);db.prepare('UPDATE submission_batches SET name=?,version=version+1 WHERE id=?').run(input.name??old.name,id);}
 else db.prepare('INSERT INTO submission_batches(id,project_id,name,status,created_at) VALUES(?,?,?,\'draft\',?)').run(id,input.projectId,input.name?.trim()||'新提报批次',nowIso());
 const used=new Set<string>();
 for(const item of input.items){const c=writable(db,item.cooperationId);if(c.project_id!==input.projectId)throw err.validation('合作不属于本项目');scope(db,c.id,item.deliverableIds);const price=cents(item.clientPriceCents,'对客价',true);tax(item.clientTaxBasis);if(price===0)text(item.zeroPriceReason,'零价依据');const itemId=newId('si');
 db.prepare(`INSERT INTO submission_items(id,batch_id,opportunity_id,cooperation_id,client_price_cents,client_tax_basis,zero_price_reason,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)`).run(itemId,id,c.opportunity_id,c.id,price,item.clientTaxBasis,item.zeroPriceReason??null,nowIso(),nowIso());
 for(const d of item.deliverableIds){if(used.has(d))throw err.scopeOverlap('同批次交付范围重复');used.add(d);db.prepare('INSERT INTO submission_item_deliverables(batch_id,item_id,deliverable_id) VALUES(?,?,?)').run(id,itemId,d);}}
 return getBatch(db,id);
}
export function saveBatch(db:Db,input:BatchInput):Row {return command(db,input.idempotencyKey,{action:'saveBatch',...input},()=>writeBatch(db,input));}
function procurementSnapshot(db:Db,cooperationId:string,ids:string[],deliveries:Row[]){
 const selections=db.prepare('SELECT quote_id,deliverable_id FROM quote_selections WHERE cooperation_id=?').all(cooperationId) as Row[];
 const groups=[...new Set(ids.flatMap(id=>selections.filter(s=>s.deliverable_id===id).map(s=>s.quote_id)))].map(id=>{
  const q=getQuote(db,id),covered=selections.filter(s=>s.quote_id===id&&ids.includes(s.deliverable_id)).map(s=>s.deliverable_id);
  const scopeMatches=covered.every(id=>{const current=deliveries.find(d=>d.deliverableId===id),old=q.providerSnapshot.scope?.find((d:Row)=>d.deliverableId===id);return current&&sameScope(old,current);});
  const complete=scopeMatches&&q.status==='valid'&&(!q.validUntil||q.validUntil>=localDay())&&(q.pricingMode!=='package'||covered.length===q.deliverableIds.length);
  return {quoteId:id,deliverableIds:covered,purchaseTotalCents:complete?(q.pricingMode==='package'?q.packageAmountCents:sum(q.lines.filter((l:Row)=>covered.includes(l.deliverableId)).map((l:Row)=>l.lineAmountCents))):null,purchaseTaxBasis:q.taxBasis,provider:q.providerSnapshot,rebate:q.rebate};
 });
 const covered=new Set(groups.flatMap(g=>g.deliverableIds)),taxes=new Set(groups.map(g=>g.purchaseTaxBasis));
 const purchaseTotalCents=covered.size===ids.length&&groups.every(g=>g.purchaseTotalCents!=null)&&taxes.size===1?sum(groups.map(g=>g.purchaseTotalCents)):null;
 const contact=Object.fromEntries(['name','wechat','phone','email'].map(k=>[k,[...new Set(groups.map(g=>g.provider.contact?.[k]).filter(Boolean))].join('；')]));
 return {purchaseGroups:groups,purchaseTotalCents,purchaseTaxBasis:taxes.size===1?groups[0].purchaseTaxBasis:'unknown',provider:{name:[...new Set(groups.map(g=>g.provider.name))].join('；'),contact}};
}
function quoteCondition(value:unknown):unknown {
  return typeof value === 'string' && !value.trim() ? null : value ?? null;
}
function lock(db:Db,id:string,version?:number):Row {
 const b=getBatch(db,id);batchVersion(b,version);assertProjectWritable(db,b.projectId);if(b.status!=='draft')return b;
 for(const i of b.items){const c=writable(db,i.cooperationId);const quoteConditions=Object.fromEntries((db.prepare('SELECT qs.deliverable_id,q.conditions FROM quote_selections qs JOIN quote_revisions q ON q.id=qs.quote_id WHERE qs.cooperation_id=?').all(c.id) as Row[]).filter(q=>i.deliverableIds.includes(q.deliverable_id)).map(q=>[q.deliverable_id,quoteCondition(q.conditions)]));const deliveries=scope(db,c.id,i.deliverableIds);const latestTag=getTagHistory(db,c.creator_id)[0];const snap={aiTags:latestTag?.tags??[],aiTagVersionId:latestTag?.id??null,aiTaggedAt:latestTag?.createdAt??null,creatorDisplayName:c.display_name,cooperationId:c.id,cooperationTitle:c.title,scope:deliveries,quoteConditions,clientPriceCents:i.clientPriceCents,clientTaxBasis:i.clientTaxBasis,zeroPriceReason:i.zeroPriceReason,...procurementSnapshot(db,c.id,i.deliverableIds,deliveries)};db.prepare('UPDATE submission_items SET snapshot=?,updated_at=? WHERE id=?').run(JSON.stringify(snap),nowIso(),i.id);}
 db.prepare('UPDATE submission_batches SET status=\'locked\',version=version+1 WHERE id=?').run(id);return getBatch(db,id);
}
export function lockBatch(db:Db,id:string,input:Mutation):Row{return command(db,input.idempotencyKey,{action:'lockBatch',id,...input},()=>lock(db,id,input.version));}
export function cloneBatch(db:Db,id:string,input:Mutation):Row{return command(db,input.idempotencyKey,{action:'cloneBatch',id,...input},()=>{const old=getBatch(db,id);return writeBatch(db,{projectId:old.projectId,name:old.name+'（副本）',items:old.items,idempotencyKey:input.idempotencyKey});});}
export function markSubmitted(db:Db,id:string,input:Mutation):Row {return command(db,input.idempotencyKey,{action:'markSubmitted',id,...input},()=>{const b=getBatch(db,id);batchVersion(b,input.version);assertProjectWritable(db,b.projectId);if(b.status==='draft')throw err.state('请先锁定提报内容');db.prepare('UPDATE submission_batches SET status=\'submitted\',submitted_at=COALESCE(submitted_at,?),version=version+1 WHERE id=?').run(nowIso(),id);return getBatch(db,id);});}
export function recordFeedback(db:Db,id:string,input:Mutation&{itemId:string;perDeliverable:Record<string,{feedback:string;note?:string}>}):Row {return command(db,input.idempotencyKey,{action:'feedback',id,...input},()=>{
 const b=getBatch(db,id);batchVersion(b,input.version);assertProjectWritable(db,b.projectId);if(b.status!=='submitted')throw err.state('尚未标记已提报，不能记录本批客户反馈');const item=b.items.find((i:Row)=>i.id===input.itemId);if(!item)throw err.validation('条目不属于本批次');
 for(const [did,f] of Object.entries(input.perDeliverable??{})){if(!item.deliverableIds.includes(did)||!['pending','approved','rejected','adjustment'].includes(f.feedback))throw err.validation('反馈范围或状态无效');db.prepare(`INSERT INTO submission_item_feedback(id,item_id,deliverable_id,feedback,note,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(item_id,deliverable_id) DO UPDATE SET feedback=excluded.feedback,note=excluded.note,updated_at=excluded.updated_at`).run(newId('fb'),item.id,did,f.feedback,f.note??null,nowIso());}
 db.prepare('UPDATE submission_batches SET version=version+1 WHERE id=?').run(id);return getBatch(db,id);
 });}

function evidence(raw:unknown,label:string):Row {let e:Row;try{e=typeof raw==='string'?JSON.parse(raw):raw as Row;}catch{throw err.validation(`${label}须记录时间、渠道及同意内容`);}if(!e||!e.time||Number.isNaN(Date.parse(e.time))||!e.channel?.trim()||!e.summary?.trim())throw err.validation(`${label}须记录时间、渠道及同意内容`);return e;}
function checkedConfirmation(db:Db,input:ConfirmationInput):Row {
 const c=versioned(db,input.cooperationId,input.version);text(input.schedule,'双方档期决定（待定须明确双方同意）');if(/^(待定|未知|未定)$/.test(input.schedule.trim()))throw err.validation('待定档期需明确记录双方同意');
 if(!input.quoteGroups?.length)throw err.validation('请选择采用报价及确认范围');const used=new Set<string>();const groups:Row[]=[];
 for(const g of input.quoteGroups){const q=getQuote(db,g.quoteId);if(q.cooperationId!==c.id)throw err.validation('报价不属于本次合作');validQuote(q);const ds=scope(db,c.id,g.deliverableIds);
  if(q.pricingMode==='package'&&(ds.length!==q.deliverableIds.length||q.deliverableIds.some((id:string)=>!g.deliverableIds.includes(id))))throw err.illegalConfirm('包内部分通过须取得新单项报价');
  for(const d of ds){if(!q.deliverableIds.includes(d.deliverableId)||!q.adoptedDeliverableIds.includes(d.deliverableId))throw err.illegalConfirm('请先明确采用覆盖本范围的报价');if(!d.accountId)throw err.validation('请补齐交付项账号');if(used.has(d.deliverableId))throw err.scopeOverlap('同一确认的报价组范围重叠');used.add(d.deliverableId);
   if(db.prepare(`SELECT 1 FROM confirmation_deliverables cd JOIN confirmations cf ON cf.id=cd.confirmation_id WHERE cd.deliverable_id=? AND cf.status='confirmed'`).get(d.deliverableId))throw err.scopeOverlap('范围已有有效确认，请先撤销原确认');
   const old=q.providerSnapshot.scope?.find((x:Row)=>x.deliverableId===d.deliverableId);if(!old)throw err.illegalConfirm('旧报价缺少可核对的范围快照，请取得新报价后确认');if(!sameScope(old,d))throw err.illegalConfirm('交付账号身份或条件已改变，请取得新报价');
  }
  const price=cents(g.clientPriceCents,'对客价格')!;tax(g.clientTaxBasis,true);const cb=evidence(g.clientBasis,'客户同意依据'),pb=evidence(g.creatorBasis,'达人或商务同意依据');
  if(price===0&&!/置换|零价|免费/.test(cb.summary))throw err.validation('对客零价须在客户依据说明置换或零价');
  if(cb.batchId){const b=getBatch(db,cb.batchId);const item=b.items.find((i:Row)=>i.id===cb.itemId);if(b.projectId!==c.project_id||b.status!=='submitted'||!item||item.cooperationId!==c.id||item.deliverableIds.length!==ds.length||ds.some(d=>!item.deliverableIds.includes(d.deliverableId)||item.perDeliverable[d.deliverableId]?.feedback!=='approved'))throw err.illegalConfirm('所选提报通过依据与本次合作、范围或客户反馈不一致，请重新核对');
   if(ds.some(d=>!sameScope(item.snapshot?.scope?.find((x:Row)=>x.deliverableId===d.deliverableId),d)))throw err.illegalConfirm('提报后账号身份或范围条件发生变化，请重新取得客户同意');
   const differences:string[]=[];
   const compare=(label:string,prior:string,current:string)=>differences.push(`${label}：提报时「${prior}」，当前「${current}」`);
   if(item.clientPriceCents!==price){
    const yuan=(amount:number|null)=>amount==null?'未记录':(amount/100).toFixed(2)+' 元';
    compare('对客价格',yuan(item.clientPriceCents),yuan(price));
   }
   if(item.clientTaxBasis!==g.clientTaxBasis){
    const labels:Record<TaxBasis,string>={inclusive:'含税',exclusive:'未税',unknown:'税口径未知'};
    compare('对客税口径',labels[item.clientTaxBasis as TaxBasis]??'未知',labels[g.clientTaxBasis]);
   }
   const current=quoteCondition(q.conditions);
   for(const d of ds){
    const prior=quoteCondition(item.snapshot?.quoteConditions?.[d.deliverableId]);
    if(prior!==current){
     const kind=({image_text:'图文',video:'视频',live:'直播',other:'其他'} as Record<string,string>)[d.contentType]??'交付项';
     compare(`${kind} × ${d.quantity} 报价条件`,String(prior??'无'),String(current??'无'));
    }
   }
   if(input.terms?.trim())compare('本次补充限制','无',input.terms.trim());
   if(differences.length)throw err.illegalConfirm(['以下条件与原批次不同，请记录新的客户同意依据。',...differences].join('\n'));
  }
  const purchase=q.pricingMode==='package'?cents(q.packageAmountCents,'采购包价')!:sum(q.lines.filter((l:Row)=>g.deliverableIds.includes(l.deliverableId)).map((l:Row)=>l.lineAmountCents));
  groups.push({...g,clientBasis:cb,creatorBasis:pb,purchaseTotalCents:purchase,purchaseTaxBasis:q.taxBasis,provider:q.providerSnapshot,pricingMode:q.pricingMode,conditions:q.conditions,scope:ds});
 }
 const purchaseTaxes=new Set(groups.map(g=>g.purchaseTaxBasis)),clientTaxes=new Set(groups.map(g=>g.clientTaxBasis));
 return {creatorDisplayName:c.display_name,cooperationId:c.id,cooperationTitle:c.title,quoteGroups:groups,purchaseTotalCents:purchaseTaxes.size===1?sum(groups.map(g=>g.purchaseTotalCents)):null,clientTotalCents:clientTaxes.size===1?sum(groups.map(g=>g.clientPriceCents)):null,mixedTax:purchaseTaxes.size>1||clientTaxes.size>1,schedule:input.schedule,terms:input.terms??null};
}
export function validateConfirmation(db:Db,input:ConfirmationInput):{valid:boolean;issues:{field:string;message:string}[];snapshot?:Row}{
 const issues:{field:string;message:string}[]=[];
 const check=(field:string,fn:()=>unknown,label='')=>{try{fn();}catch(e){issues.push({field,message:label+(e as Error).message});}};
 check('schedule',()=>text(input.schedule,'双方档期决定'));
 if(!Array.isArray(input.quoteGroups)||!input.quoteGroups.length)issues.push({field:'quoteGroups',message:'请选择采用报价及确认范围'});
 for(const [index,g] of (Array.isArray(input.quoteGroups)?input.quoteGroups:[]).entries()){
  const field=`quoteGroups.${index}`,label=`第 ${index+1} 组 · `;
  check(field+'.clientPriceCents',()=>cents(g.clientPriceCents,'对客价格'),label);
  check(field+'.clientTaxBasis',()=>tax(g.clientTaxBasis,true),label);
  check(field+'.clientBasis',()=>evidence(g.clientBasis,'客户同意依据'),label);
  check(field+'.creatorBasis',()=>evidence(g.creatorBasis,'达人或商务同意依据'),label);
  check(field+'.deliverableIds',()=>{const ds=scope(db,input.cooperationId,g.deliverableIds);if(ds.some(d=>!d.accountId))throw err.validation('请补齐交付项账号');},label);
 }
 if(issues.length)return {valid:false,issues};
 try{return {valid:true,issues:[],snapshot:checkedConfirmation(db,input)};}catch(e){return {valid:false,issues:[{field:(e as Error).message.includes('档期')?'schedule':'quoteGroups',message:(e as Error).message}]};}
}
function getConfirmation(db:Db,id:string):Row{const r=db.prepare('SELECT * FROM confirmations WHERE id=?').get(id) as Row|undefined;if(!r)throw err.notFound('确认记录不存在');return {id:r.id,cooperationId:r.cooperation_id,status:r.status,snapshot:parse(r.snapshot,{}),createdAt:r.created_at,revokedAt:r.revoked_at,revokeReason:r.revoke_reason};}
export function listConfirmations(db:Db,cooperationId:string):Row[]{return (db.prepare('SELECT id FROM confirmations WHERE cooperation_id=? ORDER BY created_at DESC,rowid DESC').all(cooperationId) as Row[]).map(c=>getConfirmation(db,c.id));}
export function confirm(db:Db,input:ConfirmationInput):Row{return command(db,input.idempotencyKey,{action:'confirm',...input},()=>{
 const snapshot=checkedConfirmation(db,input),c=context(db,input.cooperationId),id=newId('cf');
 db.prepare(`INSERT INTO confirmations(id,opportunity_id,cooperation_id,selected_quote_id,client_price_cents,client_tax_basis,schedule,terms,status,snapshot,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id,c.opportunity_id,c.id,input.quoteGroups.length===1?input.quoteGroups[0].quoteId:null,snapshot.clientTotalCents,snapshot.mixedTax?'unknown':input.quoteGroups[0].clientTaxBasis,input.schedule,input.terms??null,'confirmed',JSON.stringify(snapshot),nowIso());
 for(const g of snapshot.quoteGroups){db.prepare(`INSERT INTO confirmation_quote_groups(id,confirmation_id,quote_id,deliverable_ids,client_price_cents,client_tax_basis,client_basis,creator_basis,snapshot) VALUES(?,?,?,?,?,?,?,?,?)`).run(newId('cqg'),id,g.quoteId,JSON.stringify(g.deliverableIds),g.clientPriceCents,g.clientTaxBasis,JSON.stringify(g.clientBasis),JSON.stringify(g.creatorBasis),JSON.stringify(g));for(const did of g.deliverableIds){db.prepare('INSERT INTO confirmation_deliverables(confirmation_id,deliverable_id) VALUES(?,?)').run(id,did);db.prepare('UPDATE deliverables SET locked=1 WHERE id=?').run(did);}}
 touchCooperation(db,c.id);return getConfirmation(db,id);
});}
export function revokeConfirmation(db:Db,id:string,input:Mutation&{reason:string}):Row{return command(db,input.idempotencyKey,{action:'revoke',id,...input},()=>{const existing=getConfirmation(db,id);versioned(db,existing.cooperationId,input.version);const reason=text(input.reason,'撤销理由');if(existing.status==='revoked')throw err.state('该确认已撤销');db.prepare('UPDATE confirmations SET status=\'revoked\',revoked_at=?,revoke_reason=? WHERE id=?').run(nowIso(),reason,id);for(const r of db.prepare('SELECT deliverable_id FROM confirmation_deliverables WHERE confirmation_id=?').all(id) as Row[])db.prepare('UPDATE deliverables SET locked=0 WHERE id=? AND NOT EXISTS(SELECT 1 FROM confirmation_deliverables cd JOIN confirmations c ON c.id=cd.confirmation_id WHERE cd.deliverable_id=? AND c.status=\'confirmed\')').run(r.deliverable_id,r.deliverable_id);touchCooperation(db,existing.cooperationId);return getConfirmation(db,id);});}

export interface ExportInput {projectId:string;batchId?:string;kind:'client'|'internal'|'final';privateColumns?:string[];idempotencyKey:string}
export function exportData(db:Db,input:ExportInput):{filename:string;columns:string[];rows:(string|number|null)[][];csv:string}{return command(db,input.idempotencyKey,{action:'export',...input},()=>{
 if(!db.prepare('SELECT id FROM projects WHERE id=?').get(input.projectId))throw err.notFound('项目不存在');
 if(!['client','internal','final'].includes(input.kind))throw err.validation('导出类型无效');
 const columns=['达人','合作','报价组','账号标识','交付范围','对客价（元）','对客税口径','账号主页','档期与范围条件'];const rows:(string|number|null)[][]=[];
 const includePurchase=input.kind==='internal'&&input.privateColumns?.includes('purchase');const includeProvider=input.kind==='internal'&&input.privateColumns?.includes('provider');
 const includeRebate=input.kind==='internal'&&input.privateColumns?.includes('rebate');
 const includeContacts=input.kind==='internal'&&input.privateColumns?.includes('contacts');if(includeContacts)columns.push('商务','微信','电话','邮箱');if(includePurchase)columns.push('采购价（元）','采购税口径','采购分组明细');if(includeRebate)columns.push('本次返点');if(includeProvider)columns.push('报价提供方');
 const rebateText=(v:unknown)=>typeof v==='number'?new Intl.NumberFormat('zh-CN',{style:'percent',maximumFractionDigits:4}).format(v):'未记录';
 const procurementText=(g:Row)=>g.purchaseGroups?.map((p:Row,n:number)=>`第${n+1}组（${p.deliverableIds.map((id:string)=>{const d=g.scope?.find((v:Row)=>v.deliverableId===id);return d?`${({image_text:'图文',video:'视频',live:'直播',other:'其他'} as Row)[d.contentType]??d.contentType} × ${d.quantity}`:'范围见快照';}).join('、')}）：${p.purchaseTotalCents==null?'需新报价 / 未明确':String(p.purchaseTotalCents/100)+'元'} / ${{inclusive:'含税',exclusive:'未税',unknown:'未知'}[p.purchaseTaxBasis as TaxBasis]??'未知'}`).join('；')??'';
 const add=(s:Row,g:Row,index:number)=>{const ds:Row[]=g.scope??[];const row:(string|number|null)[]=[s.creatorDisplayName,s.cooperationTitle??'',String(index+1),ds.map(d=>d.platformUserId??d.accountNickname??'').join(' / '),ds.map(d=>`${({image_text:'图文',video:'视频',live:'直播',other:'其他'} as Row)[d.contentType]??d.contentType} × ${d.quantity}`).join('；'),g.clientPriceCents==null?null:g.clientPriceCents/100,({inclusive:'含税',exclusive:'未税',unknown:'未知'} as Row)[g.clientTaxBasis??'unknown'],ds.map(d=>d.profileUrl??'').filter(Boolean).join(' / '),[...new Set([s.schedule,s.terms,g.conditions,...Object.values(s.quoteConditions??{}),...ds.flatMap(d=>[d.intendedSchedule,d.conditions])].filter(Boolean))].join('；')];if(includeContacts)row.push(g.provider?.contact?.name??'',g.provider?.contact?.wechat??'',g.provider?.contact?.phone??'',g.provider?.contact?.email??'');if(includePurchase)row.push(g.purchaseTotalCents==null?null:g.purchaseTotalCents/100,({inclusive:'含税',exclusive:'未税',unknown:'未知'} as Row)[g.purchaseTaxBasis??'unknown'],procurementText(g));if(includeRebate)row.push(g.purchaseGroups?g.purchaseGroups.map((p:Row,n:number)=>`第${n+1}组：${rebateText(p.rebate??p.provider?.rebate)}`).join('；'):rebateText(g.provider?.rebate));if(includeProvider)row.push(g.provider?.name??'');rows.push(row.map(v=>typeof v==='string'?sanitizeExportText(v):v));};
 if(input.batchId){const b=getBatch(db,input.batchId);if(b.projectId!==input.projectId)throw err.validation('批次不属于项目');if(input.kind==='final')throw err.validation('最终名单从有效确认生成');if(b.status==='draft')throw err.state('请先锁定批次再导出');const locked=b;for(const [index,i] of locked.items.entries())add(i.snapshot,i.snapshot,index);}
 else {if(input.kind==='client')throw err.validation('客户提报导出请选择批次');const cs=db.prepare(`SELECT cf.id FROM confirmations cf JOIN opportunities o ON o.id=cf.opportunity_id WHERE o.project_id=? AND cf.status='confirmed' ORDER BY cf.created_at`).all(input.projectId) as Row[];for(const c of cs){const s=getConfirmation(db,c.id).snapshot;const groups=s.quoteGroups??[{scope:s.scope??[],clientPriceCents:s.clientPriceCents,purchaseTotalCents:s.purchaseTotalCents,purchaseTaxBasis:s.taxBasis,clientTaxBasis:s.clientTaxBasis??'unknown',provider:{name:'历史快照未记录提供方'}}];for(const [i,g] of groups.entries())add(s,g,i);}}
 const csv='\uFEFF'+[columns,...rows].map(row=>row.map(v=>'"'+String(v??'').replaceAll('"','""')+'"').join(',')).join('\r\n');return {filename:`MediaFire-${input.kind}.csv`,columns,rows,csv};
});}
/** Serialize already checked, immutable export rows outside the write transaction. */
export async function exportWorkbook(data:ReturnType<typeof exportData>):Promise<Buffer> {
 const workbook=new ExcelJS.Workbook();const sheet=workbook.addWorksheet('合作名单');
 sheet.addRow(data.columns);sheet.getRow(1).font={bold:true};sheet.views=[{state:'frozen',ySplit:1}];
 for(const values of data.rows){const row=sheet.addRow(values);row.eachCell((cell)=>{cell.numFmt=typeof cell.value==='number'?'0.00':'@';});}
 sheet.columns.forEach((column,index)=>{column.width=index===4?45:24;});
 return Buffer.from(await workbook.xlsx.writeBuffer());
}
