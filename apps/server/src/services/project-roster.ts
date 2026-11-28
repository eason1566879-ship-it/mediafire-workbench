import type {Db} from '../db/connection.js';
import type {ProjectResourceCandidates,ProjectRoster,ProjectRosterItem,ProjectTagPickerResult,RosterBatch} from '../domain/tagging-contracts.js';
import {err} from '../domain/errors.js';
import {readJson} from './rd1-core.js';
import {currentAccountTags} from './tag-activity.js';

type Row=Record<string,any>;
type Batch=RosterBatch & {members:Map<string,boolean|null>;order:number};

const nameSearchConnections=new WeakSet<Db>();

function creatorResolver(db:Db){
 const redirects=new Map((db.prepare("SELECT old_id,new_id FROM merge_redirects WHERE entity_type='creator'").all() as {old_id:string;new_id:string}[]).map(r=>[r.old_id,r.new_id]));
 return (id:string)=>{
  if(!redirects.has(id))return id;
  const visited=new Set<string>();let target=id;
  while(redirects.has(target)){if(visited.has(target))throw err.state('合并重定向异常');visited.add(target);target=redirects.get(target)!;}
  for(const prior of visited)redirects.set(prior,target);
  return target;
 };
}

type TaggedPerson=Omit<ProjectTagPickerResult['items'][number],'inProject'>;

function currentTaggedPeople(db:Db,canonical:(id:string)=>string,selectedIds?:string[]):TaggedPerson[]{
 // The index on version owners avoids visiting every untagged resource when building the picker.
 // For a write, keep the exact selected identities so a merge cannot silently substitute another person.
 const ownerIds=selectedIds??(db.prepare('SELECT DISTINCT creator_id FROM creator_tag_versions').pluck().all() as string[]).map(canonical);
 if(!ownerIds.length)return [];
 const active=db.prepare('SELECT id,display_name FROM creators WHERE archived=0 AND id IN (SELECT value FROM json_each(?))')
  .all(JSON.stringify([...new Set(ownerIds)])) as {id:string;display_name:string}[];
 const people=active.filter(person=>canonical(person.id)===person.id);
 if(!people.length)return [];
 const {accountsByCreator,styleByAccount}=currentAccountTags(db,canonical,people.map(person=>person.id));
 const result:TaggedPerson[]=[];
 for(const person of people){
  const accounts:TaggedPerson['accounts']=[];
  for(const account of accountsByCreator.get(person.id)??[]){
   const style=styleByAccount.get(account.id);
   if(style?.tags.length)accounts.push({accountId:account.id,accountName:account.nickname||account.platformUserId||person.display_name,tags:style.tags});
  }
  if(accounts.length)result.push({creatorId:person.id,creatorName:person.display_name,accounts});
 }
 return result;
}

export function currentProjectTagMatches(db:Db,tag:string,creatorIds:string[]):Set<string>{
 if(!tag||!creatorIds.length)return new Set();
 return new Set(currentTaggedPeople(db,creatorResolver(db),creatorIds)
  .filter(person=>person.accounts.some(account=>account.tags.includes(tag))).map(person=>person.creatorId));
}

export function projectTagPicker(db:Db,projectId:string,tag='',page=1):ProjectTagPickerResult{
 return db.transaction(()=>{
  if(!db.prepare('SELECT 1 FROM projects WHERE id=?').get(projectId))throw err.notFound('项目不存在');
  const canonical=creatorResolver(db),counts=new Map<string,number>();
  const matches:TaggedPerson[]=[];
  for(const person of currentTaggedPeople(db,canonical)){
   const labels=new Set(person.accounts.flatMap(account=>account.tags));
   for(const label of labels)if(typeof label==='string'&&label.trim())counts.set(label,(counts.get(label)??0)+1);
   if(tag&&labels.has(tag))matches.push({...person,accounts:person.accounts.filter(account=>account.tags.includes(tag))});
  }
  const options=[...counts].map(([label,count])=>({label,count})).sort((a,b)=>b.count-a.count||a.label.localeCompare(b.label,'zh-CN'));
  const pageSize=30,total=matches.length;
  if(!total)return {options,items:[],total,inProject:0,page:1,pageSize};
  const members=new Set((db.prepare('SELECT creator_id FROM opportunities WHERE project_id=?').pluck().all(projectId) as string[]).map(canonical));
  const rows=matches.map(person=>({...person,inProject:members.has(person.creatorId)}));
  rows.sort((a,b)=>Number(a.inProject)-Number(b.inProject)||a.creatorName.localeCompare(b.creatorName,'zh-CN')||a.creatorId.localeCompare(b.creatorId));
  const actualPage=Math.min(Math.max(1,Number.isSafeInteger(page)?page:1),Math.ceil(total/pageSize));
  const offset=(actualPage-1)*pageSize;
  return {options,items:rows.slice(offset,offset+pageSize),total,inProject:rows.filter(row=>row.inProject).length,page:actualPage,pageSize};
 })();
}

export function findProjectResourceCandidates(db:Db,projectId:string,term:string):ProjectResourceCandidates{
 const project=db.prepare('SELECT status FROM projects WHERE id=?').get(projectId) as {status:string}|undefined;
 if(!project)throw err.notFound('项目不存在');
 const needle=term.trim().toLowerCase();
 if(!needle||project.status==='archived')return {items:[],total:0};

 // SQLite's built-in lower() only folds ASCII. Use the same literal, Unicode-aware matching as the UI.
 if(!nameSearchConnections.has(db)){
  db.function('roster_name_match',{deterministic:true},(value:unknown,query:unknown)=>{
   if(typeof value!=='string'||typeof query!=='string')return null;
   const name=value.toLowerCase();
   if(name===query)return 0;
   return name.includes(query)?1:null;
  });
  nameSearchConnections.add(db);
 }
 // Current merges move opportunities and accounts. Follow any older opportunity reference to its survivor as well.
 const rows=db.prepare(`
  WITH RECURSIVE members(id) AS (
   SELECT creator_id FROM opportunities WHERE project_id=@projectId
   UNION SELECT m.new_id FROM merge_redirects m JOIN members ON members.id=m.old_id WHERE m.entity_type='creator'
  ), eligible AS (
   SELECT id,display_name,aliases FROM creators c
   WHERE c.archived=0 AND c.id NOT IN (SELECT id FROM members)
    AND NOT EXISTS(SELECT 1 FROM merge_redirects m WHERE m.entity_type='creator' AND m.old_id=c.id)
  ), names(id,name,kind) AS (
   SELECT id,display_name,0 FROM eligible
   UNION ALL SELECT c.id,j.value,1 FROM eligible c JOIN json_each(CASE WHEN json_valid(c.aliases) THEN c.aliases ELSE '[]' END) j WHERE j.type='text'
   UNION ALL SELECT a.creator_id,a.nickname,2 FROM platform_accounts a JOIN eligible c ON c.id=a.creator_id
   UNION ALL SELECT a.creator_id,a.platform_user_id,3 FROM platform_accounts a JOIN eligible c ON c.id=a.creator_id
  ), matches AS MATERIALIZED (
   SELECT id,name,kind,roster_name_match(name,@needle) AS quality FROM names
  ), ranked AS (
   SELECT *,row_number() OVER (PARTITION BY id ORDER BY quality,kind,length(name),name) AS position
   FROM matches WHERE quality IS NOT NULL
  ), suggestions AS (
   SELECT c.id creatorId,c.display_name creatorName,r.name,count(*) OVER () total
   FROM ranked r JOIN eligible c ON c.id=r.id WHERE r.position=1
   ORDER BY r.quality,r.kind,length(c.display_name),c.display_name,c.id LIMIT 5
  )
  SELECT creatorId,creatorName,total,CASE WHEN name<>creatorName THEN name ELSE (
   SELECT coalesce(nullif(nullif(a.nickname,s.creatorName),''),nullif(a.platform_user_id,'')) FROM platform_accounts a
   WHERE a.creator_id=s.creatorId AND (a.nickname<>s.creatorName AND a.nickname<>'' OR coalesce(a.platform_user_id,'')<>'')
   ORDER BY a.rowid LIMIT 1
  ) END matchedName FROM suggestions s
 `).all({projectId,needle}) as {creatorId:string;creatorName:string;matchedName:string|null;total:number}[];
 const items=rows.map(({creatorId,creatorName,matchedName})=>matchedName?{creatorId,creatorName,matchedName}:{creatorId,creatorName});
 return {items,total:rows[0]?.total??0};
}

/** The scorecard always describes the whole project; batchId scopes only the returned list. */
export function getProjectRoster(db:Db,projectId:string,batchId?:string):ProjectRoster {
 const project=db.prepare('SELECT target_creator_count FROM projects WHERE id=?').get(projectId) as Row|undefined;
 if(!project)throw err.notFound('项目不存在');
 const canonical=creatorResolver(db);
 const firstImported=new Map<string,string>();
 const rememberFirst=(rawId:unknown,at:string)=>{if(typeof rawId!=='string'||!rawId||!at)return;const id=canonical(rawId),before=firstImported.get(id);if(!before||at<before)firstImported.set(id,at);};
 const batches=new Map<string,Batch>();
 const receipts=db.prepare('SELECT r.*,r.rowid sequence,j.file_name,j.configs_json FROM rd1_import_receipts r JOIN rd1_import_jobs j ON j.id=r.job_id ORDER BY r.rowid').all() as Row[];
 const receiptById=new Map(receipts.map(r=>[r.id,r]));
 const ensureBatch=(r:Row):Batch=>{let b=batches.get(r.id);if(!b){b={id:r.id,name:r.file_name,createdAt:r.created_at,total:0,newCount:0,existingCount:0,unknownCount:0,members:new Map(),order:r.sequence};batches.set(r.id,b);}return b;};
 const belongs=(r:Row,result:Row,sheet?:string)=>{
  if(result.projectId)return result.projectId===projectId;
  const sourceSheet=sheet??(typeof result.rowKey==='string'?result.rowKey.slice(0,result.rowKey.lastIndexOf(':')):'');
  return readJson<Row[]>(r.configs_json,[]).some(c=>c.sheet===sourceSheet&&c.purpose==='candidate'&&c.projectId===projectId);
 };
 // Old batches can prove project membership, but cannot prove whether a creator was new at that time.
 for(const r of receipts){const result=readJson<Row>(r.result_json,{});for(const row of result.rowResults??[]){rememberFirst(row.creatorId,r.created_at);if(typeof row.creatorId==='string'&&belongs(r,row))ensureBatch(r).members.set(canonical(row.creatorId),null);}}
 for(const source of db.prepare('SELECT batch_id,sheet,entity_refs FROM rd1_source_rows').all() as Row[]){const r=receiptById.get(source.batch_id);if(!r)continue;const refs=readJson<Row>(source.entity_refs,{});rememberFirst(refs.creatorId,r.created_at);if(typeof refs.creatorId==='string'&&belongs(r,refs,source.sheet))ensureBatch(r).members.set(canonical(refs.creatorId),null);}
 for(const m of db.prepare('SELECT * FROM import_creator_memberships ORDER BY rowid').all() as Row[]){rememberFirst(m.creator_id,m.created_at);if(m.project_id!==projectId)continue;const r=receiptById.get(m.batch_id);if(!r)continue;const b=ensureBatch(r),id=canonical(m.creator_id);const previous=b.members.get(id);b.members.set(id,previous===true||m.is_new===1);}
 const ordered=[...batches.values()].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.order-a.order);
 if(batchId&&!batches.has(batchId))throw err.validation('该导入批次不属于本项目');
 for(const b of ordered){b.total=b.members.size;b.newCount=[...b.members.values()].filter(x=>x===true).length;b.existingCount=[...b.members.values()].filter(x=>x===false).length;b.unknownCount=b.total-b.newCount-b.existingCount;}
 const opportunities=db.prepare(`SELECT o.id,o.creator_id,c.display_name,c.tags,c.aliases,
  EXISTS(SELECT 1 FROM submission_items si JOIN submission_batches sb ON sb.id=si.batch_id WHERE si.opportunity_id=o.id AND sb.project_id=o.project_id AND sb.status='submitted') submitted,
  EXISTS(SELECT 1 FROM confirmations cf WHERE cf.opportunity_id=o.id AND cf.status='confirmed') confirmed
  FROM opportunities o JOIN creators c ON c.id=o.creator_id WHERE o.project_id=? ORDER BY o.created_at DESC,o.rowid DESC`).all(projectId) as Row[];
 const coops=db.prepare('SELECT c.id,c.opportunity_id FROM cooperations c JOIN opportunities o ON o.id=c.opportunity_id WHERE o.project_id=? ORDER BY c.sequence').all(projectId) as Row[];
 const coopsByOpportunity=new Map<string,string[]>();for(const c of coops)coopsByOpportunity.set(c.opportunity_id,[...(coopsByOpportunity.get(c.opportunity_id)??[]),c.id]);
 const boundAccounts=new Map<string,Set<string>>();
 const deliveries=db.prepare(`SELECT DISTINCT d.opportunity_id,d.account_id FROM deliverables d JOIN opportunities o ON o.id=d.opportunity_id
  LEFT JOIN cooperations c ON c.id=d.cooperation_id WHERE o.project_id=? AND d.cancelled=0 AND coalesce(c.archived,0)=0 AND d.account_id IS NOT NULL`).all(projectId) as Row[];
 for(const d of deliveries){
  const group=boundAccounts.get(d.opportunity_id);
  if(group)group.add(d.account_id);else boundAccounts.set(d.opportunity_id,new Set([d.account_id]));
 }
 const tags=currentAccountTags(db,canonical,opportunities.map(o=>o.creator_id));
 const all:ProjectRosterItem[]=opportunities.map(o=>{
  const id=canonical(o.creator_id),memberBatches=ordered.filter(b=>b.members.has(id)),intakeBatch=batchId?batches.get(batchId):memberBatches[0],isNew=intakeBatch?.members.get(id);
  const accounts=tags.accountsByCreator.get(id)??[],bound=boundAccounts.get(o.id);
  const applicable=accounts.filter(a=>a.platform==='xiaohongshu'&&(!bound||bound.has(a.id)));
  const account=applicable.length===1&&(bound?.size??1)===1?applicable[0]:undefined;
  const results=applicable.flatMap(a=>{
   const style=tags.styleByAccount.get(a.id),activity=tags.activityByAccount.get(a.id);
   return style||activity?[{accountId:a.id,accountName:a.nickname||a.platformUserId||o.display_name,...(a.platformUserId?{platformUserId:a.platformUserId}:{}),tags:style?.tags??[],lastTaggedAt:style?.createdAt??null,...(activity?{latestTagActivity:activity}:{})}]:[];
  });
  const single=account?results.find(result=>result.accountId===account.id):undefined;
  return {creatorId:id,creatorName:o.display_name,aliases:readJson<string[]>(o.aliases,[]),accountNames:[...new Set(accounts.flatMap(a=>a.nickname?[a.nickname]:[]))],accountSearchIds:[...new Set(accounts.flatMap(a=>a.platformUserId?[a.platformUserId]:[]))],
   opportunityId:o.id,cooperationIds:coopsByOpportunity.get(o.id)??[],originalTags:readJson<string[]>(o.tags,[]),accountTagResults:results,
   aiTags:single?.tags??[],lastTaggedAt:single?.lastTaggedAt??null,...(account?{tagAccountId:account.id}:{}),...(single?.latestTagActivity?{latestTagActivity:single.latestTagActivity}:{}),
   firstImportedAt:firstImported.get(id)??null,intake:isNew===true?'new':isNew===false?'existing':'unknown',submitted:!!o.submitted,confirmed:!!o.confirmed,batchIds:memberBatches.map(b=>b.id)};
 });
 const confirmed=all.filter(i=>i.confirmed).length,target=project.target_creator_count??null;
 return {items:batchId?all.filter(i=>i.batchIds.includes(batchId)):all,batches:ordered.map(({members,order,...b})=>b),counts:{total:all.length,pending:all.filter(i=>!i.submitted&&!i.confirmed).length,submitted:all.filter(i=>i.submitted).length,confirmed,target,gap:target===null?null:Math.max(0,target-confirmed)}};
}
