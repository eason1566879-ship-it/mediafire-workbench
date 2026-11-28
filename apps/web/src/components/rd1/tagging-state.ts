import type {ProjectRosterItem,TagAccount,TagItem,TagRun} from '../../../../server/src/domain/tagging-contracts';
import {safeReviewLink} from './content-review-state';
import {publicationLabel} from './tagging-presentation';
export function defaultTagAccounts(accounts:TagAccount[]){return accounts.filter(a=>safeReviewLink(a.profileUrl,'profile')&&accounts.filter(b=>b.creatorId===a.creatorId).length===1).map(a=>a.accountId);}
export function restoreTagAccounts(raw:string|null,accounts:TagAccount[]){if(raw===null)return defaultTagAccounts(accounts);try{const ids:unknown=JSON.parse(raw);if(!Array.isArray(ids)||ids.length>100||ids.some(id=>typeof id!=='string'))return [];const choices=accounts.filter(a=>ids.includes(a.accountId)&&safeReviewLink(a.profileUrl,'profile'));return choices.filter(a=>choices.filter(b=>a.creatorId===b.creatorId).length===1).map(a=>a.accountId);}catch{return [];}}
export type RosterFilter={untagged:boolean;unsubmitted:boolean;status:'all'|'pending'|'submitted'|'confirmed';search:string;taggedBefore?:string;styleTag?:string;activity?:string};
function taggedDate(raw:string|null){if(!raw)return null;const timestamp=new Date(raw).getTime();return Number.isFinite(timestamp)?new Date(timestamp+8*3600000).toISOString().slice(0,10):null;}
type RosterTags={accountName:string;platformUserId?:string;tags:string[];lastTaggedAt:string|null;latestTagActivity?:ProjectRosterItem['latestTagActivity']};
function rosterAccounts(row:ProjectRosterItem):RosterTags[]{
 if(row.accountTagResults?.length)return row.accountTagResults;
 const accountName=row.latestTagActivity?.accountName??(row.accountNames?.length===1?row.accountNames[0]:'');
 return [{accountName,tags:row.aiTags,lastTaggedAt:row.lastTaggedAt,latestTagActivity:row.latestTagActivity}];
}
function matchesRosterState(row:ProjectRosterItem,accounts:RosterTags[],filter:RosterFilter){
 if(filter.unsubmitted&&row.submitted)return false;
 if(filter.status==='pending'&&(row.submitted||row.confirmed)||filter.status==='submitted'&&!row.submitted||filter.status==='confirmed'&&!row.confirmed)return false;
 return !filter.untagged||!accounts.some(account=>account.tags.length);
}
function matchesAccountContext(row:ProjectRosterItem,account:RosterTags,publication:string,filter:Pick<RosterFilter,'taggedBefore'|'search'>,accountScoped:boolean){
 if(filter.taggedBefore){
  const updated=taggedDate(account.lastTaggedAt);
  if(!updated||updated>=filter.taggedBefore)return false;
 }
 const needle=filter.search.trim().toLocaleLowerCase();
 if(!needle)return true;
 const values=[row.creatorName,...account.tags,publication,account.accountName,...(row.aliases??[])];
 if(account.platformUserId)values.push(account.platformUserId);
 if(!accountScoped)values.push(...(row.accountNames??[]),...(row.accountSearchIds??[]));
 return values.join(' ').toLocaleLowerCase().includes(needle);
}
const currentPublication=(account:RosterTags,now:Date)=>account.latestTagActivity?publicationLabel(account.latestTagActivity,now):'';
const hasStyle=(account:RosterTags,tag?:string)=>!tag||account.tags.includes(tag);
const hasActivity=(publication:string,activity?:string)=>!activity||publication===activity;

export function rosterTagOptions(items:ProjectRosterItem[],filter:RosterFilter,now=new Date()){
 const styles=new Map<string,Set<string>>(),activities=new Map<string,Set<string>>();
 function include(groups:Map<string,Set<string>>,label:string,creatorId:string){
  if(!label.trim())return;
  const members=groups.get(label);
  if(members)members.add(creatorId);else groups.set(label,new Set([creatorId]));
 }
 for(const row of items){
  const accounts=rosterAccounts(row);
  if(!matchesRosterState(row,accounts,filter))continue;
  for(const account of accounts){
   const publication=currentPublication(account,now);
   // Choosing either option will constrain the result to this account.
   if(!matchesAccountContext(row,account,publication,filter,true))continue;
   if(hasActivity(publication,filter.activity))for(const tag of account.tags)include(styles,tag,row.creatorId);
   if(hasStyle(account,filter.styleTag))include(activities,publication,row.creatorId);
  }
 }
 const options=(groups:Map<string,Set<string>>)=>[...groups].map(([label,members])=>({label,count:members.size})).sort((a,b)=>b.count-a.count||a.label.localeCompare(b.label,'zh-CN'));
 return {styles:options(styles),activities:options(activities)};
}
export function rosterSearchMatch(row:ProjectRosterItem,search:string,now=new Date()){
 return rosterAccounts(row).some(account=>matchesAccountContext(row,account,currentPublication(account,now),{search},false));
}
export function filterRoster(items:ProjectRosterItem[],filter:RosterFilter,now=new Date()){
 const accountScoped=!!(filter.styleTag||filter.activity||filter.taggedBefore);
 return items.filter(row=>{
  const accounts=rosterAccounts(row);
  if(!matchesRosterState(row,accounts,filter))return false;
  return accounts.some(account=>{
   const publication=currentPublication(account,now);
   return hasStyle(account,filter.styleTag)&&hasActivity(publication,filter.activity)&&matchesAccountContext(row,account,publication,filter,accountScoped);
  });
 });
}
export function taggingReturnUrl(pathname:string,search:string,runId?:string){const params=new URLSearchParams(search);params.set('tagging','1');if(runId)params.set('tagRun',runId);else params.delete('tagRun');return `${pathname}?${params}`;}
export function tagDate(value:string|null|undefined){if(!value)return '—';const date=new Date(value);return Number.isNaN(date.getTime())?value:date.toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});}
export const tagItemStatus={queued:'排队中',reading:'正在读取笔记',analyzing:'逐篇分析中',ready:'已更新风格标签',noted:'仅记录活跃备注',error:'失败，旧标签保留',cancelled:'已取消'};
export const tagRunStatus={queued:'排队中',running:'打标中',completed:'本批处理结束',cancelled:'已取消',interrupted:'已中断'};

export function isActiveTagRun(run:TagRun){return run.status==='queued'||run.status==='running';}
export function tagNoteProgress(item:TagItem){
 const count=item.analyzedCount;
 return item.status==='analyzing'&&typeof count==='number'&&Number.isInteger(count)&&count>=0&&count<=item.noteCount&&item.noteCount>0
  ?`已分析 ${count} / ${item.noteCount} 篇`:null;
}
export function taggingOverview(runs:TagRun[]){
 const active=runs.filter(isActiveTagRun),finished=runs.filter(run=>!isActiveTagRun(run));
 // A retry updates the original run. Its creation order can be much older than its latest outcome.
 const latest=finished.reduce<TagRun|undefined>((last,run)=>!last||run.updatedAt>last.updatedAt?run:last,undefined);
 const issue=latest&&(latest.status==='interrupted'||latest.items.some(item=>item.status==='error'))?latest:undefined;
 return {active,issue,history:finished.filter(run=>run.id!==issue?.id)};
}
