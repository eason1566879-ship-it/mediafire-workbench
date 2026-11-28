import type {ReviewAccountChoice,ReviewTask} from '../../../../server/src/domain/content-review-contracts';
import type {AiWorkspaceDraft} from '../../../../server/src/domain/ui-draft-contracts';
import {ApiError} from '@/lib/api/client';

export function pendingAiTask(status?:string){return status==='queued'||status==='running'||status==='analyzing';}
export function taskPollInterval(pending:boolean,error:unknown){
 if(error instanceof ApiError&&[400,403,404,410].includes(error.status))return false;
 return pending||error?2000:false;
}
export function resumeAiTaskId(tasks:readonly {id:string;status:string;updatedAt:string;readyCount?:number;errorCount?:number}[]){
 const ordered=[...tasks].sort((a,b)=>Date.parse(b.updatedAt)-Date.parse(a.updatedAt));
 const task=ordered.find(t=>pendingAiTask(t.status))??ordered.find(t=>['reviewed','completed','interrupted','cancelled'].includes(t.status)||t.readyCount||t.errorCount);
 return task?.id;
}
export function newestReviewTask(previous:ReviewTask|undefined,next:ReviewTask){
 return previous?.id===next.id&&previous.version>next.version?previous:next;
}

export function parseReviewCreators(raw:string|null){return [...new Set((raw??'').split(',').map(id=>id.trim()).filter(Boolean))];}
export function safeReviewLink(raw:string|null,kind:'profile'|'note'|'any'='any',evidence?:{id:string;profileUrl?:string|null}):string|undefined{
 try{
  if(!raw||raw.length>(kind==='note'?4096:3000))return undefined;
  const u=new URL(raw);
  if(u.protocol!=='https:'||u.username||u.password||u.port||!['xiaohongshu.com','www.xiaohongshu.com'].includes(u.hostname))return undefined;
  const profile=/^\/user\/profile\/[a-zA-Z0-9_-]+\/?$/.test(u.pathname);
  const scoped=/^\/user\/profile\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+)\/?$/.exec(u.pathname);
  const noteId=scoped?.[2]??/^\/(?:explore|discovery\/item)\/([a-zA-Z0-9_-]+)\/?$/.exec(u.pathname)?.[1];
  if(!(kind==='profile'?profile:kind==='note'?noteId:profile||noteId))return undefined;
  if(evidence&&noteId!==evidence.id)return undefined;
  if(scoped&&evidence?.profileUrl!==undefined){
   const owner=safeReviewLink(evidence.profileUrl,'profile');
   if(!owner||new URL(owner).pathname.replace(/\/$/,'')!=='/user/profile/'+scoped[1])return undefined;
  }
  u.hash='';return u.href;
 }catch{return undefined;}
}
export function reviewProfileIssue(raw:string|null){return !raw?'缺少主页链接，请先在资源库补充。':safeReviewLink(raw,'profile')?'':'主页链接无效，请在资源库填写小红书 HTTPS 个人主页链接。';}
export function defaultReviewAccounts(choices:ReviewAccountChoice[]){return choices.filter(c=>safeReviewLink(c.profileUrl,'profile')&&choices.filter(other=>other.creatorId===c.creatorId).length===1).map(c=>c.accountId);}
export function reviewSettingsUrl(params:URLSearchParams){return `/settings?${new URLSearchParams({tab:'ai',returnTo:`/resources/content-review?${params.toString()}`})}`;}
export function reviewCriteria(raw:string){return [...new Set(raw.split('\n').map(s=>s.trim()).filter(Boolean))];}
export function reviewDraftCriteria(draft:AiWorkspaceDraft|null|undefined,ids:string[]){
 if(!draft||!ids.length)return '';
 return JSON.stringify([...new Set(ids)].sort())===JSON.stringify([...new Set(draft.creatorIds)].sort())?draft.criteria:'';
}
export function reviewCounts(task:ReviewTask){return task.rule.criteria.map(criterion=>{
 const counts={criterion,match:0,not_match:0,unknown:0};
 for(const note of task.notes){if(note.status!=='ready')continue;const result=note.results.find(r=>r.criterion===criterion);if(result)counts[result.verdict]++;}
 return counts;
});}
export function reviewAccountCounts(task:ReviewTask){return task.accounts.map(account=>{
 const notes=task.notes.filter(n=>n.accountId===account.accountId);
 return {account,noteCount:notes.length,readyCount:notes.filter(n=>n.status==='ready').length,counts:reviewCounts({...task,notes})};
});}
export function reviewCanAnalyze(task:ReviewTask,modelReady:boolean,consent:boolean){return modelReady&&consent&&!['cancelled','analyzing'].includes(task.status)&&task.notes.some(n=>n.status==='pending'||n.status==='error');}
export const reviewStatus={collecting:'待补充笔记',analyzing:'逐篇分析中',reviewed:'已分析所补笔记',cancelled:'已取消',interrupted:'分析已中断'};
