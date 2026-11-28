import type {Db} from '../db/connection.js';
import {noPublicationLabel,type TagActivitySummary} from '../domain/tagging-contracts.js';
import {resolveResourceRedirect} from './rd1-merge.js';
import {readJson} from './rd1-core.js';

type Observation=TagActivitySummary & {
 runId:string;creatorId:string;profileUrl:string|null;status:string;noteCount:number|null;
};
type CurrentAccount={id:string;creatorId:string;platform:string;nickname:string|null;namespace:string;platformUserId:string|null;profileUrl:string|null};
type TagStyle={tags:string[];createdAt:string;accountId:string;runId:string};

function observations(db:Db,scope?:{creatorId:string}|{accountIds:string[]}){
 if(scope&&'accountIds' in scope&&!scope.accountIds.length)return [];
 const filter=scope&&'creatorId' in scope?`WITH RECURSIVE ids(id) AS (
  SELECT ? UNION SELECT m.old_id FROM merge_redirects m JOIN ids ON m.new_id=ids.id WHERE m.entity_type='creator'
 )`:'';
 const where=!scope?'':'creatorId' in scope?"AND (i.value ->> 'creatorId') IN (SELECT id FROM ids)"
   :"AND (i.value ->> 'accountId') IN (SELECT value FROM json_each(?))";
 const args=!scope?[]:['creatorId' in scope?scope.creatorId:JSON.stringify(scope.accountIds)];
 return db.prepare(`${filter}
  SELECT r.id runId,i.value ->> 'creatorId' creatorId,i.value ->> 'accountId' accountId,
   i.value ->> 'accountName' accountName,i.value ->> 'profileUrl' profileUrl,i.value ->> 'status' status,
   i.value ->> 'noteCount' noteCount,i.value ->> 'activity' activity,i.value ->> 'scope' scope,
   r.run_json ->> 'windowStart' windowStart,r.run_json ->> 'windowEnd' windowEnd,
   coalesce(i.value ->> 'checkedAt',v.created_at,r.created_at) checkedAt,
   i.value ->> 'checkedPublishedAt' checkedPublishedAt
  FROM tagging_runs r JOIN json_each(r.run_json,'$.items') i
  LEFT JOIN creator_tag_versions v ON v.run_id=r.id AND v.creator_id=(i.value ->> 'creatorId') AND v.account_id=(i.value ->> 'accountId')
  WHERE (i.value ->> 'status') IN ('noted','ready')
  ${where}
  ORDER BY julianday(checkedAt) DESC,r.rowid DESC`).all(...args) as Observation[];
}

function summary(row:Observation):TagActivitySummary|null{
 const {accountId,accountName,scope,activity,windowStart,windowEnd,checkedAt}=row;
 if(!['recent','sample'].includes(scope)||!['recent','no_recent','sample_no_recent','unknown'].includes(activity))return null;
 const result={accountId,accountName,scope,activity,windowStart,windowEnd,checkedAt,...(row.checkedPublishedAt?{checkedPublishedAt:row.checkedPublishedAt}:{})};
 if(activity==='no_recent'&&(row.status!=='noted'||row.noteCount!==0||!noPublicationLabel(result)))return null;
 if(activity==='sample_no_recent'&&scope!=='sample')return null;
 return result;
}

// History retains the original account even after the user corrects its current homepage.
export function latestTagActivity(db:Db,creatorId:string):TagActivitySummary[]{
 const latest=new Map<string,TagActivitySummary>();
 for(const row of observations(db,{creatorId:resolveResourceRedirect(db,creatorId)})){
  const note=summary(row);
  if(note&&!latest.has(row.accountId))latest.set(row.accountId,note);
 }
 return [...latest.values()];
}

function profileIdentity(value:string|null){
 try{
  const url=new URL(value??'');
  if(url.protocol!=='https:'||url.port||url.username||url.password||!['www.xiaohongshu.com','xiaohongshu.com'].includes(url.hostname))return null;
  return /^\/user\/profile\/([a-zA-Z0-9_-]{1,128})\/?$/.exec(url.pathname)?.[1]??null;
 }catch{return null;}
}

/** Shared batch projection. Reading a roster never fetches a run or history separately for each row. */
export function currentAccountTags(db:Db,canonical:(id:string)=>string,pageOwnerIds?:readonly string[]){
 const family=pageOwnerIds===undefined?'':`WITH RECURSIVE owners(id) AS (
   SELECT value FROM json_each(?) UNION SELECT m.old_id FROM merge_redirects m JOIN owners o ON m.new_id=o.id WHERE m.entity_type='creator'
 )`;
 const familyIds=pageOwnerIds===undefined?[]:[JSON.stringify([...new Set(pageOwnerIds.map(canonical))])];
 const accounts=db.prepare(`${family} SELECT id,creator_id creatorId,platform,nickname,namespace,platform_user_id platformUserId,profile_url profileUrl FROM platform_accounts
   ${family?'WHERE creator_id IN (SELECT id FROM owners)':''} ORDER BY rowid`).all(...familyIds) as CurrentAccount[];
 const accountsByCreator=new Map<string,CurrentAccount[]>(),byId=new Map<string,CurrentAccount>();
 for(const account of accounts){
  const creator=canonical(account.creatorId),group=accountsByCreator.get(creator);
  if(group)group.push(account);else accountsByCreator.set(creator,[account]);
  if(account.platform==='xiaohongshu')byId.set(account.id,account);
 }
 const profileIds=new Map<string,string|null>();
 function currentProfile(account:CurrentAccount){
  if(!profileIds.has(account.id))profileIds.set(account.id,profileIdentity(account.profileUrl));
  return profileIds.get(account.id);
 }
 function resolveAccount(creatorId:string|undefined,explicitId:string|undefined,profiles:readonly string[]=[]){
  if(!creatorId&&!explicitId)return;
  const explicit=explicitId?byId.get(explicitId):undefined;
  if(explicitId&&(!explicit||(creatorId&&canonical(explicit.creatorId)!==canonical(creatorId))))return;
  const candidates=explicit?[explicit]:(accountsByCreator.get(canonical(creatorId!))??[]).filter(a=>a.platform==='xiaohongshu');
  if(!profiles.length)return candidates.length===1?candidates[0]:undefined;
  const identities=new Set(profiles.map(profileIdentity));
  if(identities.size!==1||identities.has(null))return;
  const matches=candidates.filter(a=>identities.has(currentProfile(a)??null));
  return matches.length===1?matches[0]:undefined;
 }
 const latestItem=new Map<string,Observation>();
 const invalidVersions=new Set<string>(),verifiedVersions=new Set<string>();
 // Match observations by account, including a snapshot from a previous owner: it can invalidate a style version.
 for(const row of observations(db,pageOwnerIds===undefined?undefined:{accountIds:[...byId.keys()]})){
  const current=byId.get(row.accountId),owner=profileIdentity(row.profileUrl);
  const same=!!current&&canonical(row.creatorId)===canonical(current.creatorId);
  if(!same||row.profileUrl&&(!owner||owner!==currentProfile(current!))){
   if(row.status==='ready')invalidVersions.add(JSON.stringify([row.runId,row.accountId]));
   continue;
  }
  // Old style versions may lack the snapshot URL; keep their style but never infer current activity.
  if(!owner)continue;
  if(row.status==='ready')verifiedVersions.add(JSON.stringify([row.runId,row.accountId]));
  if(latestItem.has(row.accountId))continue;
  latestItem.set(row.accountId,row);
 }
 const activityByAccount=new Map<string,TagActivitySummary>();
 for(const [id,row] of latestItem){const note=summary(row);if(note)activityByAccount.set(id,note);}
 const styleByAccount=new Map<string,TagStyle>();
 const versions=db.prepare(`${family} SELECT creator_id,account_id,tags_json,created_at,run_id FROM creator_tag_versions
   ${family?'WHERE creator_id IN (SELECT id FROM owners)':''} ORDER BY rowid DESC`).all(...familyIds) as {
  creator_id:string;account_id:string;tags_json:string;created_at:string;run_id:string;
 }[];
 for(const v of versions){
  const account=byId.get(v.account_id),key=JSON.stringify([v.run_id,v.account_id]);
  if(!account||canonical(account.creatorId)!==canonical(v.creator_id)||invalidVersions.has(key)||styleByAccount.has(v.account_id))continue;
  // Before runs kept homepage snapshots, only a stable platform user ID can identify the same account.
  if(!verifiedVersions.has(key)&&!(account.namespace==='user_id'&&account.platformUserId&&(!account.profileUrl||account.platformUserId===currentProfile(account))))continue;
  const style={tags:readJson<string[]>(v.tags_json,[]),createdAt:v.created_at,accountId:v.account_id,runId:v.run_id};
  styleByAccount.set(v.account_id,style);
  // A later successful legacy classification may have no separate activity fields.
  const check=latestItem.get(v.account_id);
  if(check&&check.runId!==v.run_id&&Date.parse(v.created_at)>Date.parse(check.checkedAt))activityByAccount.delete(v.account_id);
 }
 return {accountsByCreator,resolveAccount,styleByAccount,activityByAccount};
}
