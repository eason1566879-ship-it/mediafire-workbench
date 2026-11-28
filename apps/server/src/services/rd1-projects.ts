import type { Db } from '../db/connection.js';
import { err } from '../domain/errors.js';
import { newId, nowIso } from '../domain/ids.js';
import { yuanToCents, assertNonNegativeCents } from '../domain/money.js';
import type { Cooperation, Delivery, Action, FollowupInput, CommunicationStatus, ContentType, QuoteInput } from '../domain/rd1-contracts.js';
import { command, assertWritableCooperation, touchCooperation, localDay, requireText } from './rd1-core.js';
import { createProject as baseCreate, getProject as baseGet, listProjects as baseList, assertProjectWritable, type CreateProjectInput } from './project-service.js';
import { addToProject } from './opportunity-service.js';
import { currentProjectTagMatches } from './project-roster.js';
import { saveResource } from './rd1-identity.js';
import { saveQuote } from './rd1-commerce.js';
import { projectSheetOverview } from './project-sheet-overview.js';

const statuses: CommunicationStatus[] = ['to_contact','awaiting_reply','in_progress','paused','closed'];
const contentTypes: ContentType[] = ['image_text','video','live','other'];
type Key = { idempotencyKey: string };
type Versioned = Key & { version: number };
type Row = Record<string, any>;
function requiredVersion(version:number):number {
  if(!Number.isSafeInteger(version)||version<1)throw err.validation('请提供当前合作版本');
  return version;
}
function dateOnly(value: string | null | undefined, label: string): string | null {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString().slice(0,10) !== value) throw err.validation(`${label}须为有效日期`);
  return value;
}
function checkProjectVersion(db: Db, id: string, version?: string) {
  if(typeof version!=='string'||!version)throw err.validation('请提供当前项目版本');
  const row = db.prepare('SELECT updated_at FROM projects WHERE id=?').get(id) as {updated_at:string}|undefined;
  if (!row) throw err.notFound('项目不存在');
  if (row.updated_at !== version) throw err.state('项目已更新，请刷新后重试');
}
function touchProject(db: Db, id: string) {
  const row = db.prepare('SELECT updated_at FROM projects WHERE id=?').get(id) as {updated_at:string};
  db.prepare('UPDATE projects SET updated_at=? WHERE id=?').run(new Date(Math.max(Date.now(), Date.parse(row.updated_at)+1)).toISOString(),id);
}
export function getProject(db: Db, id: string) {
  const project = baseGet(db,id); if (!project) throw err.notFound('项目不存在');
  const row = db.prepare('SELECT updated_at FROM projects WHERE id=?').get(id) as {updated_at:string};
  const counts = db.prepare(`SELECT COUNT(DISTINCT o.creator_id) candidateCount,COUNT(c.id) cooperationCount,
    COUNT(DISTINCT CASE WHEN EXISTS(SELECT 1 FROM confirmations cf WHERE cf.cooperation_id=c.id AND cf.status='confirmed') THEN o.creator_id END) confirmedCreatorCount
    FROM opportunities o LEFT JOIN cooperations c ON c.opportunity_id=o.id WHERE o.project_id=?`).get(id) as {candidateCount:number;cooperationCount:number;confirmedCreatorCount:number};
  return { ...project, version: row.updated_at, ...counts };
}
export function listProjects(db: Db) {
  const sheets = projectSheetOverview(db, false).filter(project => project.sources > 0);
  const byProject = new Map(sheets.map(p => [p.projectId, {
    records: p.total, people: p.people, published: p.published, confirmed: p.confirmed,
  }]));
  return baseList(db).map(p => ({...getProject(db,p.id), sheetSummary: byProject.get(p.id)}));
}
function validateProject(input:Partial<CreateProjectInput>) {
  dateOnly(input.deadline,'截止日期');
  if (input.targetCreatorCount != null && (!Number.isSafeInteger(input.targetCreatorCount)||input.targetCreatorCount<0)) throw err.validation('目标人数须为非负整数');
}
export function createProject(db: Db, input: CreateProjectInput & Key) {
  return command(db,input.idempotencyKey,{op:'createProject',input},()=> { validateProject(input); return getProject(db,baseCreate(db,input).id); });
}
export function updateProject(db: Db,id:string,input: Partial<CreateProjectInput> & Key & {version:string;status?:'active'|'closed'}) {
  return command(db,input.idempotencyKey,{op:'updateProject',id,input},()=> {
    const old=assertProjectWritable(db,id); checkProjectVersion(db,id,input.version); validateProject(input);
    const money=(value:number|null|undefined,prev:number|null)=>{const n=value===undefined?prev:yuanToCents(value);assertNonNegativeCents(n,'预算');return n;};
    const total=money(input.totalBudgetYuan,old.totalBudgetCents),min=money(input.perCreatorBudgetMinYuan,old.perCreatorBudgetMinCents),max=money(input.perCreatorBudgetMaxYuan,old.perCreatorBudgetMaxCents);
    if(min!==null&&max!==null&&min>max)throw err.validation('预算下限不能大于上限');
    if(input.status&&!['active','closed'].includes(input.status))throw err.validation('项目状态无效');
    db.prepare(`UPDATE projects SET name=?,client=?,brief=?,platforms=?,deadline=?,target_creator_count=?,total_budget_cents=?,per_creator_budget_min_cents=?,per_creator_budget_max_cents=?,status=? WHERE id=?`).run(
      requireText(input.name??old.name,'项目名称'),input.client===undefined?old.client:input.client,input.brief===undefined?old.brief:input.brief,JSON.stringify(input.platforms??old.platforms),input.deadline===undefined?old.deadline:input.deadline,input.targetCreatorCount===undefined?old.targetCreatorCount:input.targetCreatorCount,total,min,max,input.status??old.status,id);
    touchProject(db,id); return getProject(db,id);
  });
}
function mapDelivery(r:Row): Delivery { return {id:r.id,cooperationId:r.cooperation_id,accountId:r.account_id,contentType:r.content_type,quantity:r.quantity,intendedSchedule:r.intended_schedule,conditions:r.conditions,locked:!!r.locked,cancelled:!!r.cancelled}; }
function mapAction(r:Row): Action { return {id:r.id,cooperationId:r.cooperation_id,text:r.text,dueAt:r.due_at,status:r.status}; }
function initialContactStatus(db:Db,id:string,status:CommunicationStatus) {
  return status==='to_contact'&&!db.prepare("SELECT 1 FROM rd1_audit WHERE entity_type='cooperation' AND entity_id=? AND action='set_communication_status' LIMIT 1").get(id);
}
export function getCooperation(db: Db,id: string): Cooperation {
  const r=db.prepare(`SELECT c.*,o.project_id,o.creator_id,cr.display_name,p.status project_status FROM cooperations c JOIN opportunities o ON o.id=c.opportunity_id JOIN creators cr ON cr.id=o.creator_id JOIN projects p ON p.id=o.project_id WHERE c.id=?`).get(id) as Row|undefined;
  if(!r)throw err.notFound('本次合作不存在');
  if(initialContactStatus(db,id,r.communication_status)&&db.prepare('SELECT 1 FROM interactions WHERE cooperation_id=? LIMIT 1').get(id))r.communication_status='in_progress';
  const action=db.prepare("SELECT * FROM next_actions WHERE cooperation_id=? AND status='todo'").get(id) as Row|undefined;
  return {id:r.id,opportunityId:r.opportunity_id,projectId:r.project_id,creatorId:r.creator_id,creatorName:r.display_name,sequence:r.sequence,title:r.title,communicationStatus:r.communication_status,primaryContactId:r.primary_contact_id,archived:!!r.archived||r.project_status==='archived',version:r.version,deliverables:(db.prepare('SELECT * FROM deliverables WHERE cooperation_id=? ORDER BY rowid').all(id) as Row[]).map(mapDelivery),nextAction:action?mapAction(action):null};
}
/** Resolve source records on detail reads so both existing and newly added members see the latest sync. */
function rawSourcePrice(headers:string,cells:string,kind:'cooperation'|'submission') {
  const wanted=kind==='cooperation'?'合作价格(裸价)':'提报价格(裸价)';
  const names=JSON.parse(headers) as string[],values=JSON.parse(cells) as string[];
  const columns=names.map(name=>name.normalize('NFKC').replace(/\s+/gu,''));
  const index=columns.indexOf(wanted);
  if(index<0||columns.lastIndexOf(wanted)!==index)return null;
  const raw=String(values[index]??'').normalize('NFKC').trim();
  const m=/^[¥￥]?\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)\s*元?$/.exec(raw);
  if(!m)return null;
  const cents=Math.round(Number(m[1].replace(/,/g,''))*100);
  return Number.isSafeInteger(cents)?cents:null;
}
export function getCooperationDetail(db:Db,id:string) {
  const cooperation=getCooperation(db,id);
  const rows=db.prepare(`WITH RECURSIVE family(id) AS (
    SELECT ? UNION SELECT m.old_id FROM merge_redirects m JOIN family child ON child.id=m.new_id WHERE m.entity_type='creator'
  ) SELECT f.id, f.kind, f.project_name AS projectName, f.date_value AS period,
      s.headers_json AS headers,r.values_json AS cells, json_extract(f.payload,'$.contentType') AS format, f.rebate,
      a.id AS accountId, a.nickname AS accountName, s.title AS sheet, r.row_no AS rowNo,
      f.project_name=p.name COLLATE BINARY AS sameProject
    FROM resource_facts f JOIN feishu_business_links l ON l.entity_id=f.id AND l.slot=f.kind AND l.entity_version=f.version
    JOIN feishu_source book ON book.workbook_key=l.workbook_key
    JOIN feishu_rows r ON r.sheet_id=l.sheet_id AND r.row_key=l.row_key AND r.creator_id IN (SELECT id FROM family)
    JOIN feishu_sheets s ON s.sheet_id=r.sheet_id JOIN projects p ON p.id=?
    LEFT JOIN platform_accounts a ON a.id=f.account_id AND a.creator_id=f.creator_id
    WHERE f.creator_id=? AND f.kind IN ('cooperation','submission') AND f.retracted_at IS NULL
    ORDER BY sameProject DESC,f.date_value DESC,s.position,r.row_no`).all(cooperation.creatorId,cooperation.projectId,cooperation.creatorId) as {
      id:string;kind:'cooperation'|'submission';projectName:string|null;period:string|null;headers:string;cells:string;
      format:string|null;rebate:number|null;accountId:string|null;accountName:string|null;sheet:string;rowNo:number;sameProject:number|null;
    }[];
  const records=rows.map(({headers,cells,...r})=>({...r,priceCents:rawSourcePrice(headers,cells,r.kind)}));
  const matches=records.filter(r=>r.sameProject===1);
  const singleOccurrence=!(db.prepare('SELECT 1 FROM cooperations WHERE opportunity_id=? AND id<>? LIMIT 1').get(cooperation.opportunityId,id));
  const uniqueProjectName=!db.prepare('SELECT 1 FROM projects WHERE name=(SELECT name FROM projects WHERE id=?) AND id<>? LIMIT 1').get(cooperation.projectId,cooperation.projectId);
  const source=singleOccurrence&&uniqueProjectName&&matches.length===1&&matches[0].accountId?matches[0]:null;
  const submitted=!!db.prepare("SELECT 1 FROM submission_items i JOIN submission_batches b ON b.id=i.batch_id WHERE i.cooperation_id=? AND b.status='submitted' LIMIT 1").get(id);
  const confirmed=!!db.prepare("SELECT 1 FROM confirmations WHERE cooperation_id=? AND status='confirmed' LIMIT 1").get(id);
  const partiallyConfirmed=confirmed&&cooperation.deliverables.some(d=>!d.locked&&!d.cancelled);
  const quoted=!!db.prepare("SELECT 1 FROM quote_revisions WHERE cooperation_id=? AND status='valid' LIMIT 1").get(id);
  const followed=!!db.prepare('SELECT 1 FROM interactions WHERE cooperation_id=? LIMIT 1').get(id);
  const progressLabel=partiallyConfirmed?'部分范围已确认':confirmed?'已确认':submitted?'已提报':quoted?'已记录报价':followed?'已记录跟进':'已加入项目';
  return {...cooperation,progressLabel,sourceContext:{matches,recent:records.filter(r=>!r.sameProject).slice(0,5),suggestedId:source?.id??null}};
}
function workSummary(db:Db,c:Cooperation) {
  const active=c.deliverables.filter(d=>!d.cancelled),quoted=new Set<string>();
  const quotes=db.prepare('SELECT * FROM quote_revisions WHERE cooperation_id=?').all(c.id) as Row[];
  for(const q of quotes){
    if(q.status!=='valid'||q.valid_until&&q.valid_until<localDay())continue;
    const ids=(db.prepare('SELECT deliverable_id FROM quote_deliverables WHERE quote_id=?').all(q.id) as {deliverable_id:string}[]).map(r=>r.deliverable_id);
    const snap=JSON.parse(q.provider_snapshot??'{}') as {scope?:Row[]};
    const matches=(id:string)=>{const d=active.find(d=>d.id===id);if(!d)return false;const before=snap.scope?.find(s=>s.deliverableId===id);return !before||before.accountId===d.accountId&&before.quantity===d.quantity&&before.contentType===d.contentType&&before.conditions===d.conditions&&before.intendedSchedule===d.intendedSchedule;};
    if(q.pricing_mode==='package'&&!ids.every(matches))continue;
    for(const id of ids)if(matches(id))quoted.add(id);
  }
  const confirmed=new Set((db.prepare("SELECT cd.deliverable_id FROM confirmation_deliverables cd JOIN confirmations cf ON cf.id=cd.confirmation_id WHERE cf.cooperation_id=? AND cf.status='confirmed'").all(c.id) as {deliverable_id:string}[]).map(r=>r.deliverable_id));
  const confirmedCount=active.filter(d=>confirmed.has(d.id)).length;
  const hasConfirmation=!!db.prepare("SELECT 1 FROM confirmations WHERE cooperation_id=? AND status='confirmed' LIMIT 1").get(c.id);
  const pendingFeedbackCount=(db.prepare(`SELECT COUNT(*) n FROM submission_items si JOIN submission_batches b ON b.id=si.batch_id JOIN submission_item_deliverables sd ON sd.item_id=si.id JOIN deliverables d ON d.id=sd.deliverable_id LEFT JOIN submission_item_feedback f ON f.item_id=si.id AND f.deliverable_id=sd.deliverable_id WHERE si.cooperation_id=? AND b.status='submitted' AND d.cancelled=0 AND COALESCE(f.feedback,si.feedback)='pending'`).get(c.id) as {n:number}).n;
  const unquotedCount=active.filter(d=>!quoted.has(d.id)&&!confirmed.has(d.id)).length;
  const blockers:string[]=[];
  if(!active.length)blockers.push('合作范围待补充');
  if(unquotedCount)blockers.push(`${unquotedCount} 项范围尚无有效报价`);
  if(pendingFeedbackCount)blockers.push(`${pendingFeedbackCount} 项提报尚待客户反馈`);
  if(confirmedCount&&confirmedCount<active.length)blockers.push(`已确认 ${confirmedCount}/${active.length} 项范围`);
  return {activeDeliveryCount:active.length,unquotedCount,confirmedCount,hasConfirmation,pendingFeedbackCount,quoteCount:quotes.length,confirmationState:active.length>0&&confirmedCount===active.length?'all':confirmedCount?'partial':'none',blockers};
}
export function listCooperations(db:Db,projectId:string) {
  getProject(db,projectId); return (db.prepare('SELECT c.id FROM cooperations c JOIN opportunities o ON o.id=c.opportunity_id WHERE o.project_id=? ORDER BY o.rowid,c.sequence').all(projectId) as {id:string}[]).map(r=>{const c=getCooperation(db,r.id);return {...c,workSummary:workSummary(db,c)};});
}
export function addCandidates(db:Db,projectId:string,input:Key & {creatorIds?:string[];temporaryNames?:string[];confirmDistinctTemporary?:boolean}) {
  return command(db,input.idempotencyKey,{op:'addCandidates',projectId,input},()=> {
    assertProjectWritable(db,projectId); const ids=[...new Set(input.creatorIds??[])];
    for(const name of input.temporaryNames??[])ids.push(saveResource(db,{displayName:requireText(name,'临时达人昵称'),assetStatus:'temporary',confirmDistinct:input.confirmDistinctTemporary===true,idempotencyKey:newId('temp-command')}).id);
    if(!ids.length)throw err.validation('请选择资源或填写临时达人昵称');
    addToProject(db,{projectId,creatorIds:ids});touchProject(db,projectId);return listCooperations(db,projectId).filter(c=>ids.includes(c.creatorId));
  });
}
export function addCandidateReceipt(db: Db, projectId: string, input: Key & {creatorIds: string[];sourceTag?:string}) {
  if (!Array.isArray(input.creatorIds) || !input.creatorIds.length || input.creatorIds.length > 100 ||
      input.creatorIds.some(id => typeof id !== 'string' || !id.trim())) {
    throw err.validation('请选择 1 至 100 位达人');
  }
  const creatorIds = [...new Set(input.creatorIds)];
  const {sourceTag}=input;
  if(sourceTag!==undefined&&(typeof sourceTag!=='string'||!sourceTag.trim()))throw err.validation('请选择有效的 AI 标签');
  const request={op:'candidateReceipt',projectId,creatorIds,...(sourceTag?{sourceTag}:{})};
  return command(db, input.idempotencyKey, request, () => {
    if(sourceTag&&currentProjectTagMatches(db,sourceTag,creatorIds).size!==creatorIds.length){
      throw err.state('所选达人的最新标签或档案已变化，请重新核对名单后加入。');
    }
    const rows = addToProject(db, {projectId, creatorIds});
    const addedCount = rows.filter(row => row.created).length;
    if (addedCount) touchProject(db, projectId);
    return {creatorIds, addedCount, existingCount: rows.length - addedCount};
  });
}
export function createCooperation(db:Db,opportunityId:string,input:Key & {title?:string}) {
  return command(db,input.idempotencyKey,{op:'createCooperation',opportunityId,input},()=> {
    const opp=db.prepare('SELECT * FROM opportunities WHERE id=?').get(opportunityId) as Row|undefined;if(!opp)throw err.notFound('项目达人关系不存在');
    assertProjectWritable(db,opp.project_id);
    const seq=(db.prepare('SELECT COALESCE(MAX(sequence),0)+1 n FROM cooperations WHERE opportunity_id=?').get(opportunityId) as {n:number}).n;
    const id=newId('co'),at=nowIso();db.prepare('INSERT INTO cooperations(id,opportunity_id,sequence,title,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(id,opportunityId,seq,input.title?.trim()||`第${seq}次合作`,at,at);
    touchProject(db,opp.project_id);return getCooperation(db,id);
  });
}
export function updateCooperation(db:Db,id:string,input:Versioned & {title?:string;communicationStatus?:CommunicationStatus;primaryContactId?:string|null}) {
  return command(db,input.idempotencyKey,{op:'updateCooperation',id,input},()=> {
    const old=assertWritableCooperation(db,id,requiredVersion(input.version));if(input.communicationStatus&&!statuses.includes(input.communicationStatus))throw err.validation('沟通状态无效');
    if(input.primaryContactId&&!db.prepare('SELECT id FROM contacts WHERE id=?').get(input.primaryContactId))throw err.validation('联系人不存在');
    if(input.communicationStatus)db.prepare("INSERT INTO rd1_audit(id,entity_type,entity_id,action,snapshot,created_at) VALUES(?,'cooperation',?,'set_communication_status',?,?)").run(newId('audit'),id,JSON.stringify({status:input.communicationStatus}),nowIso());
    db.prepare('UPDATE cooperations SET title=?,communication_status=?,primary_contact_id=? WHERE id=?').run(input.title===undefined?old.title:requireText(input.title,'合作名称'),input.communicationStatus??old.communication_status,input.primaryContactId===undefined?old.primary_contact_id:input.primaryContactId,id);
    touchCooperation(db,id);return getCooperation(db,id);
  });
}
type DeliveryInput = Versioned & {contentType:ContentType;quantity:number;accountId?:string|null;intendedSchedule?:string|null;conditions?:string|null;cancelled?:boolean};
function validateDelivery(db:Db,creatorId:string,input:DeliveryInput) {
  if(!contentTypes.includes(input.contentType))throw err.validation('内容形式无效');
  if(!Number.isSafeInteger(input.quantity)||input.quantity<1)throw err.validation('数量须为正整数');
  if(input.accountId&&!db.prepare('SELECT id FROM platform_accounts WHERE id=? AND creator_id=?').get(input.accountId,creatorId))throw err.validation('账号不属于本次达人');
}
export function addDeliverable(db:Db,cooperationId:string,input:DeliveryInput) {
  return command(db,input.idempotencyKey,{op:'addDeliverable',cooperationId,input},()=> {
    const c=assertWritableCooperation(db,cooperationId,requiredVersion(input.version));validateDelivery(db,c.creator_id,input);const id=newId('d'),at=nowIso();
    db.prepare('INSERT INTO deliverables(id,opportunity_id,cooperation_id,account_id,content_type,quantity,intended_schedule,conditions,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,c.opportunity_id,cooperationId,input.accountId??null,input.contentType,input.quantity,input.intendedSchedule??null,input.conditions??null,at,at);
    touchCooperation(db,cooperationId);return getCooperation(db,cooperationId).deliverables.find(d=>d.id===id)!;
  });
}
export function updateDeliverable(db:Db,id:string,input:DeliveryInput) {
  return command(db,input.idempotencyKey,{op:'updateDeliverable',id,input},()=> {
    const old=db.prepare('SELECT * FROM deliverables WHERE id=?').get(id) as Row|undefined;if(!old)throw err.notFound('交付项不存在');
    const c=assertWritableCooperation(db,old.cooperation_id,requiredVersion(input.version));validateDelivery(db,c.creator_id,input);
    if(db.prepare("SELECT 1 FROM confirmation_deliverables cd JOIN confirmations c ON c.id=cd.confirmation_id WHERE cd.deliverable_id=? AND c.status='confirmed'").get(id))throw err.locked('交付项已有有效确认，请先撤销确认');
    if(old.locked&&!input.cancelled)throw err.locked('交付项已锁定，修改范围请新增交付项');
    if(old.locked&&input.cancelled)db.prepare('UPDATE deliverables SET cancelled=1,updated_at=? WHERE id=?').run(nowIso(),id);
    else db.prepare('UPDATE deliverables SET account_id=?,content_type=?,quantity=?,intended_schedule=?,conditions=?,cancelled=?,updated_at=? WHERE id=?').run(input.accountId??null,input.contentType,input.quantity,input.intendedSchedule??null,input.conditions??null,input.cancelled?1:0,nowIso(),id);
    touchCooperation(db,c.id);return getCooperation(db,c.id).deliverables.find(d=>d.id===id)!;
  });
}
export function listFollowups(db:Db,cooperationId:string) {
  getCooperation(db,cooperationId);return (db.prepare('SELECT i.*,ct.name contact_name FROM interactions i LEFT JOIN contacts ct ON ct.id=i.contact_id WHERE i.cooperation_id=? ORDER BY i.time DESC,i.rowid DESC').all(cooperationId) as Row[]).map(r=>({id:r.id,cooperationId:r.cooperation_id,summary:r.summary,occurredAt:r.time,contactId:r.contact_id,contactName:r.contact_name??null,channel:r.channel}));
}
export function recordFollowup(db:Db,cooperationId:string,input:FollowupInput & {quoteDraft?:Omit<QuoteInput,'cooperationId'|'version'|'idempotencyKey'>}) {
  return command(db,input.idempotencyKey,{op:'recordFollowup',cooperationId,input},()=> {
    const c=assertWritableCooperation(db,cooperationId,requiredVersion(input.version)),summary=requireText(input.summary,'沟通摘要');
    if(!['keep','replace','complete','cancel'].includes(input.actionDecision))throw err.validation('请选择下一步处理方式');
    if(input.nextAction&&!['replace','complete'].includes(input.actionDecision))throw err.validation('保留或取消时不能同时提交新动作');
    if(input.actionDecision==='replace'&&!input.nextAction)throw err.validation('请填写替换动作');
    const dueAt=dateOnly(input.nextAction?.dueAt,'到期日期'),text=input.nextAction?requireText(input.nextAction.text,'下一步'):null,occurredAt=input.occurredAt??nowIso();
    if(Number.isNaN(Date.parse(occurredAt)))throw err.validation('沟通时间无效');
    const contactId=input.contactId===undefined?c.primary_contact_id:input.contactId;if(contactId&&!db.prepare('SELECT id FROM contacts WHERE id=?').get(contactId))throw err.validation('联系人不存在');
    const id=newId('i'),at=nowIso();db.prepare('INSERT INTO interactions(id,creator_id,opportunity_id,cooperation_id,contact_id,time,channel,summary,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run(id,c.creator_id,c.opportunity_id,cooperationId,contactId,occurredAt,input.channel??null,summary,at);
    if(initialContactStatus(db,cooperationId,c.communication_status))db.prepare("UPDATE cooperations SET communication_status='in_progress' WHERE id=?").run(cooperationId);
    const current=db.prepare("SELECT * FROM next_actions WHERE cooperation_id=? AND status='todo'").get(cooperationId) as Row|undefined;
    if((input.actionDecision==='cancel'||input.actionDecision==='complete')&&current)db.prepare('UPDATE next_actions SET status=?,updated_at=? WHERE id=?').run(input.actionDecision==='cancel'?'cancelled':'done',at,current.id);
    if(text) {
      if(input.actionDecision==='replace'&&current)db.prepare('UPDATE next_actions SET text=?,due_at=?,updated_at=? WHERE id=?').run(text,dueAt,at,current.id);
      else db.prepare("INSERT INTO next_actions(id,opportunity_id,cooperation_id,text,due_at,status,created_at,updated_at) VALUES(?,?,?,?,?,'todo',?,?)").run(newId('a'),c.opportunity_id,cooperationId,text,dueAt,at,at);
    }
    if(input.contactId!==undefined)db.prepare('UPDATE cooperations SET primary_contact_id=? WHERE id=?').run(contactId,cooperationId);
    if(input.quoteDraft)saveQuote(db,{...input.quoteDraft,status:'draft',cooperationId,version:c.version,idempotencyKey:`followup-quote:${input.idempotencyKey}`});
    touchCooperation(db,cooperationId);return {interactionId:id,cooperation:getCooperation(db,cooperationId)};
  });
}
export function getWorkbench(db:Db,today=localDay(),options:{bucket?:string;page?:number|string;pageSize?:number|string}={}) {
  dateOnly(today,'今日日期');
  const buckets=['overdue','today','unscheduled','upcoming'] as const;
  type Bucket=typeof buckets[number];
  if(options.bucket&&!buckets.includes(options.bucket as Bucket))throw err.validation('工作台分类无效');
  const page=Number(options.page??1),pageSize=Number(options.pageSize??50);
  if(!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>100)throw err.validation('分页参数无效');
  // SQLite's localtime matches localDay for legacy timestamps; date-only values retain their calendar day.
  const cte=`WITH source AS (
    SELECT c.id,p.name project_name,p.deadline,cr.display_name,a.due_at,
      CASE WHEN length(a.due_at)=10 THEN a.due_at ELSE date(a.due_at,'localtime') END due_day
    FROM cooperations c JOIN opportunities o ON o.id=c.opportunity_id
    JOIN projects p ON p.id=o.project_id JOIN creators cr ON cr.id=o.creator_id
    LEFT JOIN next_actions a ON a.cooperation_id=c.id AND a.status='todo'
    WHERE p.status='active' AND c.archived=0 AND c.communication_status<>'closed'
  ), classified AS (SELECT *,CASE WHEN due_day IS NULL THEN 'unscheduled' WHEN due_day<? THEN 'overdue' WHEN due_day=? THEN 'today' ELSE 'upcoming' END bucket FROM source)`;
  const counts:Record<Bucket,number>={overdue:0,today:0,unscheduled:0,upcoming:0};
  for(const row of db.prepare(`${cte} SELECT bucket,COUNT(*) n FROM classified GROUP BY bucket`).all(today,today) as {bucket:Bucket;n:number}[])counts[row.bucket]=row.n;
  type Item=Cooperation&{projectName:string;deadline:string|null;bucket:Bucket};
  const groups:Record<Bucket,Item[]>={overdue:[],today:[],unscheduled:[],upcoming:[]};
  const select=db.prepare(`${cte} SELECT id,project_name,deadline,bucket FROM classified WHERE bucket=? ORDER BY COALESCE(due_at,'9999'),COALESCE(deadline,'9999'),display_name,id LIMIT ? OFFSET ?`);
  for(const bucket of options.bucket?[options.bucket as Bucket]:buckets){
    const rows=select.all(today,today,bucket,pageSize,(page-1)*pageSize) as Row[];
    groups[bucket]=rows.map(row=>({...getCooperation(db,row.id),projectName:row.project_name,deadline:row.deadline,bucket}));
  }
  return {date:today,counts,page,pageSize,...groups};
}
export function archiveProject(db:Db,id:string,input:Key & {cancelPending:boolean;version?:string}) {
  return command(db,input.idempotencyKey,{op:'archiveProject',id,input},()=> {
    assertProjectWritable(db,id);checkProjectVersion(db,id,input.version);
    const pending=db.prepare("SELECT a.id FROM next_actions a JOIN cooperations c ON c.id=a.cooperation_id JOIN opportunities o ON o.id=c.opportunity_id WHERE o.project_id=? AND a.status='todo'").all(id);
    if(pending.length&&!input.cancelPending)throw err.state(`仍有 ${pending.length} 条待办，请处理或明确取消后归档`);
    if(input.cancelPending)db.prepare("UPDATE next_actions SET status='cancelled',updated_at=? WHERE status='todo' AND cooperation_id IN(SELECT c.id FROM cooperations c JOIN opportunities o ON o.id=c.opportunity_id WHERE o.project_id=?)").run(nowIso(),id);
    db.prepare("UPDATE projects SET status='archived' WHERE id=?").run(id);touchProject(db,id);return getProject(db,id);
  });
}
export function restoreProject(db:Db,id:string,input:Key & {version?:string}) {
  return command(db,input.idempotencyKey,{op:'restoreProject',id,input},()=> {
    const p=getProject(db,id);checkProjectVersion(db,id,input.version);if(p.status!=='archived')throw err.state('项目尚未归档');
    db.prepare("UPDATE projects SET status='active' WHERE id=?").run(id);touchProject(db,id);return getProject(db,id);
  });
}
