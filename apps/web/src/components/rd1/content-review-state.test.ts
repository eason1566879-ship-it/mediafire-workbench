import {describe,it,expect} from 'vitest';
import {ApiError} from '@/lib/api/client';
import {pendingAiTask,resumeAiTaskId,taskPollInterval,newestReviewTask} from './content-review-state';
import {defaultReviewAccounts, reviewCounts, reviewCriteria, safeReviewLink, reviewCanAnalyze, parseReviewCreators, reviewDraftCriteria,reviewSettingsUrl,reviewAccountCounts,reviewProfileIssue} from './content-review-state';
import type {ReviewAccountChoice,ReviewTask} from '../../../../server/src/domain/content-review-contracts';
import type {AiWorkspaceDraft} from '../../../../server/src/domain/ui-draft-contracts';

describe('content review scope and evidence',()=>{
 it('resumes a running job before newer history and can recover a completed or partly failed job after leaving',()=>{
  const row=(id:string,status:string,day:number)=>({id,status,updatedAt:`2026-11-${day}T00:00:00Z`});
  const old=row('older','reviewed',10),fresh=row('new-form','collecting',19),done=row('done','completed',17),active=row('active','analyzing',12);
  expect(resumeAiTaskId([fresh,done,old,active])).toBe('active');
  expect(resumeAiTaskId([fresh,old,done])).toBe('done');
  expect(resumeAiTaskId([old,{...fresh,errorCount:1}])).toBe('new-form');
  expect(resumeAiTaskId([fresh])).toBeUndefined();
 });
 it('retries a status read after transport failures but stops polling completed or missing tasks',()=>{
  expect(taskPollInterval(pendingAiTask('queued'),null)).toBe(2000);
  expect(taskPollInterval(pendingAiTask('running'),new Error('temporary network error'))).toBe(2000);
  expect(taskPollInterval(false,new Error('initial read interrupted'))).toBe(2000);
  expect(taskPollInterval(pendingAiTask('completed'),null)).toBe(false);
  expect(taskPollInterval(true,new ApiError('NOT_FOUND','missing',404))).toBe(false);
 });
 it('keeps a newer start, cancellation or completion when a prior fetch arrives late',()=>{
  const active={id:'a',version:2,status:'analyzing'} as ReviewTask;
  expect(newestReviewTask(active,{...active,version:1,status:'collecting'})).toBe(active);
  const cancelled={...active,version:3,status:'cancelled' as const};expect(newestReviewTask(cancelled,active)).toBe(cancelled);
  const done={...active,version:4,status:'reviewed' as const};expect(newestReviewTask(cancelled,done)).toBe(done);
  expect(newestReviewTask(done,{...active,id:'other'}).id).toBe('other');
 });
 it('does not silently select an account for a creator with multiple accounts',()=>{
  const choices:ReviewAccountChoice[]=[{creatorId:'a',creatorName:'A',accountId:'a1',accountName:'one',profileUrl:'https://www.xiaohongshu.com/user/profile/a'}, {creatorId:'a',creatorName:'A',accountId:'a2',accountName:'two',profileUrl:null}, {creatorId:'b',creatorName:'B',accountId:'b1',accountName:'one',profileUrl:'https://www.xiaohongshu.com/user/profile/b'}, {creatorId:'c',creatorName:'C',accountId:'c1',accountName:'one',profileUrl:null}];
  expect(defaultReviewAccounts(choices)).toEqual(['b1']);
 });
 it('deduplicates creator scope without inventing an all-library scope',()=>{
  expect(parseReviewCreators(null)).toEqual([]);expect(parseReviewCreators(' a,b,a,, ')).toEqual(['a','b']);
 });
 it('counts only analyzed per-note results and keeps unknown separate',()=>{
  const task={rule:{criteria:['留学','健身']},notes:[{status:'ready',results:[{criterion:'留学',verdict:'match'},{criterion:'健身',verdict:'unknown'}]},{status:'error',results:[{criterion:'留学',verdict:'match'}]},{status:'pending',results:[]}]} as unknown as ReviewTask;
  expect(reviewCounts(task)).toEqual([{criterion:'留学',match:1,not_match:0,unknown:0},{criterion:'健身',match:0,not_match:0,unknown:1}]);
 });
 it('requires model, one-off consent and pending or failed notes',()=>{
  const task={status:'reviewed',notes:[{status:'ready'}]} as ReviewTask;
  expect(reviewCanAnalyze(task,true,true)).toBe(false);
  task.notes.push({status:'error'} as ReviewTask['notes'][number]);
  expect(reviewCanAnalyze(task,true,true)).toBe(true);expect(reviewCanAnalyze(task,false,true)).toBe(false);expect(reviewCanAnalyze(task,true,false)).toBe(false);
  task.status='cancelled';expect(reviewCanAnalyze(task,true,true)).toBe(false);
 });
 it('normalizes rules and refuses unsafe external links',()=>{
  expect(reviewCriteria(' 留学\n\n健身\n留学 ')).toEqual(['留学','健身']);
  expect(safeReviewLink('javascript:alert(1)')).toBeUndefined();expect(safeReviewLink('https://example.com/a')).toBeUndefined();
  expect(safeReviewLink('https://www.xiaohongshu.com/explore/abc?xsec_token=test#x','note')).toBe('https://www.xiaohongshu.com/explore/abc?xsec_token=test');
 });
 it('opens an account-scoped note with the saved note ID and original access query',()=>{
  const url='https://www.xiaohongshu.com/user/profile/author/note1?xsec_token=sample';
  const evidence={id:'note1',profileUrl:'https://xiaohongshu.com/user/profile/author/'};
  expect(safeReviewLink(url+'#fragment','note',evidence)).toBe(url);
  expect(safeReviewLink(url,'note',{id:'note1'})).toBe(url);
  expect(safeReviewLink(url,'profile')).toBeUndefined();
  expect(safeReviewLink(url,'note',{...evidence,id:'another'})).toBeUndefined();
  expect(safeReviewLink(url,'note',{...evidence,profileUrl:'https://xiaohongshu.com/user/profile/other'})).toBeUndefined();
  expect(safeReviewLink(url,'note',{...evidence,profileUrl:null})).toBeUndefined();
  expect(safeReviewLink('https://xiaohongshu.com/discovery/item/note1','note',evidence)).toBe('https://xiaohongshu.com/discovery/item/note1');
 });
 it('applies the existing host, transport, credential and path limits to account-scoped notes',()=>{
  for(const url of [
   'http://xiaohongshu.com/user/profile/author/note1',
   'https://xiaohongshu.com.evil.test/user/profile/author/note1',
   'https://user@xiaohongshu.com/user/profile/author/note1',
   'https://xiaohongshu.com:8443/user/profile/author/note1',
   'https://xiaohongshu.com/user/profile/author/note1/other',
   'https://xiaohongshu.com/user/profile/author%2Fother/note1'
  ])expect(safeReviewLink(url,'note',{id:'note1'})).toBeUndefined();
 });
 it('carries task rules only for an explicitly identical creator scope',()=>{
  const draft={creatorIds:['a','b'],criteria:'留学'} as AiWorkspaceDraft;
  expect(reviewDraftCriteria(draft,['b','a','a'])).toBe('留学');expect(reviewDraftCriteria(draft,['a'])).toBe('');expect(reviewDraftCriteria(draft,[])).toBe('');
 });
 it('rejects links that the server cannot use as a profile',()=>{
  for(const url of ['http://www.xiaohongshu.com/user/profile/abc','https://user@www.xiaohongshu.com/user/profile/abc','https://www.xiaohongshu.com:8443/user/profile/abc','https://www.xiaohongshu.com/explore/abc','https://www.xiaohongshu.com.evil.test/user/profile/abc','https://www.xiaohongshu.com/user/profile/']){
   expect(safeReviewLink(url,'profile')).toBeUndefined();expect(reviewProfileIssue(url)).not.toBe('');
   expect(defaultReviewAccounts([{creatorId:'a',creatorName:'A',accountId:'a1',accountName:'one',profileUrl:url}])).toEqual([]);
  }
  expect(reviewProfileIssue(null)).toContain('缺少');expect(reviewProfileIssue('https://xiaohongshu.com/user/profile/abc')).toBe('');
 });
 it('preserves the full nested finding context when returning from settings',()=>{
  const params=new URLSearchParams({taskId:'task-1',creatorIds:'a,b',projectId:'project-1',returnTo:'/resources?state=abc&page=3&selectedCreators=%5B%22a%22%5D'});
  const settings=new URL(reviewSettingsUrl(params),'https://local.test');
  const review=new URL(settings.searchParams.get('returnTo')!,'https://local.test');
  expect(review.pathname).toBe('/resources/content-review');expect(review.searchParams.toString()).toBe(params.toString());
 });
 it('does not mix results belonging to different accounts in summaries',()=>{
  const task={accounts:[{accountId:'a',creatorName:'A'},{accountId:'b',creatorName:'B'}],rule:{criteria:['留学']},notes:[{accountId:'a',status:'ready',results:[{criterion:'留学',verdict:'match'}]},{accountId:'b',status:'ready',results:[{criterion:'留学',verdict:'not_match'}]},{accountId:'b',status:'pending',results:[]}]} as ReviewTask;
  const groups=reviewAccountCounts(task);expect(groups.map(g=>[g.account.accountId,g.readyCount,g.noteCount,g.counts[0].match,g.counts[0].not_match])).toEqual([['a',1,1,1,0],['b',1,2,0,1]]);
 });
});
