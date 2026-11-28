import {describe,it,expect} from 'vitest';
import {defaultTagAccounts,restoreTagAccounts,filterRoster,rosterTagOptions,rosterSearchMatch,taggingOverview,tagNoteProgress,taggingReturnUrl} from './tagging-state';
import type {ProjectRosterItem,TagAccount,TagItem,TagRun} from '../../../../server/src/domain/tagging-contracts';

describe('tagging selection and roster',()=>{
 it('defaults only one valid account per creator, never guesses among two accounts',()=>{
  const account=(creatorId:string,accountId:string,profileUrl:string|null):TagAccount=>({creatorId,accountId,profileUrl,creatorName:creatorId,accountName:accountId});
  expect(defaultTagAccounts([account('a','a1','https://www.xiaohongshu.com/user/profile/a'),account('b','b1','https://www.xiaohongshu.com/user/profile/b1'),account('b','b2','https://www.xiaohongshu.com/user/profile/b2'),account('c','c1','https://example.com')])).toEqual(['a1']);
 });
 it('restores exact selected accounts but rejects foreign accounts and ambiguous duplicate creators',()=>{
  const accounts:TagAccount[]=[{creatorId:'a',creatorName:'a',accountId:'1',accountName:'1',profileUrl:'https://www.xiaohongshu.com/user/profile/one'},{creatorId:'a',creatorName:'a',accountId:'2',accountName:'2',profileUrl:'https://www.xiaohongshu.com/user/profile/two'}];
  expect(restoreTagAccounts('["2","foreign"]',accounts)).toEqual(['2']);
  expect(restoreTagAccounts('["1","2"]',accounts)).toEqual([]);
  expect(restoreTagAccounts('[]',accounts)).toEqual([]);
 });
 it('filters AI labeling and submissions across the whole project',()=>{
  const row=(creatorId:string,intake:ProjectRosterItem['intake'],aiTags:string[],submitted:boolean):ProjectRosterItem=>({creatorId,intake,aiTags,submitted,creatorName:creatorId,opportunityId:creatorId,cooperationIds:[],originalTags:['旧分类'],lastTaggedAt:null,firstImportedAt:null,confirmed:false,batchIds:[]});
  const rows=[row('new','new',[],false),row('old','existing',[],false),row('tagged','existing',['健身'],true)];
  expect(filterRoster(rows,{untagged:true,unsubmitted:false,status:'all',search:''}).map(x=>x.creatorId)).toEqual(['new','old']);
  expect(filterRoster(rows,{untagged:false,unsubmitted:true,status:'all',search:''}).map(x=>x.creatorId)).toEqual(['new','old']);
  rows[2].lastTaggedAt='2026-10-29T16:30:00.000Z';
  expect(filterRoster(rows,{untagged:false,unsubmitted:false,status:'all',search:'',taggedBefore:'2026-10-30'})).toEqual([]);
  expect(filterRoster(rows,{untagged:false,unsubmitted:false,status:'all',search:'',taggedBefore:'2026-10-31'}).map(x=>x.creatorId)).toEqual(['tagged']);
 });
 it('uses actual per-account styles and dated publication checks without combining results from different accounts',()=>{
  const now=new Date('2026-11-28T04:00:00Z');
  const activity={accountId:'a',accountName:'甲账号',activity:'no_recent' as const,scope:'recent' as const,windowStart:'2026-10-30',windowEnd:'2026-11-28',checkedAt:'2026-11-28T01:00:00Z'};
  const row:ProjectRosterItem={creatorId:'c',creatorName:'达人甲',aliases:['小甲'],accountNames:['甲账号','乙账号','其他平台昵称'],opportunityId:'o',cooperationIds:[],intake:'existing',firstImportedAt:null,originalTags:['底表旧分类'],aiTags:[],lastTaggedAt:null,submitted:true,confirmed:false,batchIds:[],accountTagResults:[
   {accountId:'a',accountName:'甲账号',tags:['探店','探店'],lastTaggedAt:'2026-11-27T16:15:00Z',latestTagActivity:activity},
   {accountId:'b',accountName:'乙账号',tags:['旅行'],lastTaggedAt:'2026-11-24T10:00:00Z',latestTagActivity:{...activity,accountId:'b',accountName:'乙账号',activity:'recent'}}]};
  const second={...row,creatorId:'d',accountTagResults:[{...row.accountTagResults![0],accountId:'z',tags:['旅行'],latestTagActivity:undefined}]};
  const all={status:'all' as const,search:'',untagged:false,unsubmitted:false};
  const identified={...row,accountSearchIds:['creator-001','creator-002','douyin-003'],accountTagResults:row.accountTagResults!.map((account,index)=>({...account,platformUserId:index?'creator-002':'creator-001'}))};
  expect(rosterSearchMatch(identified,'DOUYIN-003',now)).toBe(true);
  expect(filterRoster([identified],{...all,search:'CREATOR-002',styleTag:'旅行'},now)).toHaveLength(1);
  expect(filterRoster([identified],{...all,search:'creator-001',styleTag:'旅行'},now)).toHaveLength(0);
  const options=rosterTagOptions([row,second],all,now);
  expect(options.styles).toEqual([{label:'旅行',count:2},{label:'探店',count:1}]);
  expect(options.activities.map(o=>o.label)).toEqual(expect.arrayContaining(['近30天无发布','近30天有公开发布']));
  const base={status:'submitted' as const,search:'',untagged:false,unsubmitted:false};
  expect(filterRoster([row],{...base,styleTag:'探店',activity:'近30天有公开发布'},now)).toEqual([]);
  expect(filterRoster([row],{...base,styleTag:'探店',taggedBefore:'2026-11-28'},now)).toEqual([]);
  expect(filterRoster([row],{...base,styleTag:'旅行',activity:'近30天有公开发布',taggedBefore:'2026-11-28',search:'小甲'},now)).toEqual([row]);
  expect(filterRoster([row],{...base,untagged:true},now)).toEqual([]);
  for(const search of ['小甲','甲账号','其他平台昵称','乙账号','近30天无发布','旅行'])expect(rosterSearchMatch(row,search,now)).toBe(true);
  expect(rosterSearchMatch(row,'底表旧分类',now)).toBe(false);
  expect(filterRoster([row],{...base,styleTag:'旅行',search:'甲账号'},now)).toEqual([]);
  const inactive={...second,creatorId:'e',submitted:false};
  const project=[row,second,inactive];
  const filtered={...base,styleTag:'探店',activity:'近30天有公开发布',search:'小甲',taggedBefore:'2026-11-29'};
  const choices=rosterTagOptions(project,filtered,now);
  expect(choices.styles).toEqual([{label:'旅行',count:1}]);
  expect(choices.activities).toEqual([{label:'近30天无发布',count:1}]);
  for(const [kind,field] of [['styles','styleTag'],['activities','activity']] as const){
   for(const {label,count} of choices[kind])expect(filterRoster(project,{...filtered,[field]:label},now)).toHaveLength(count);
  }
  const nick=rosterTagOptions(project,{...base,search:'乙账号',taggedBefore:'2026-11-28'},now);
  expect(nick.styles).toEqual([{label:'旅行',count:1}]);
  expect(nick.activities).toEqual([{label:'近30天有公开发布',count:1}]);
  expect(rosterTagOptions(project,{...base,search:'其他平台昵称'},now)).toEqual({styles:[],activities:[]});
  expect(rosterTagOptions(project,{...base,untagged:true},now)).toEqual({styles:[],activities:[]});
  const repeated={...row,accountTagResults:[row.accountTagResults![0],{...row.accountTagResults![0],accountId:'again'}]};
  expect(rosterTagOptions([repeated],all,now).activities).toEqual([{label:'近30天无发布',count:1}]);
  expect(rosterTagOptions([row],all,new Date('2026-11-29T12:00:00Z')).activities.map(o=>o.label)).toContain('截至 2026-11-28 的30天无发布');
 });
 it('preserves selection and filters through settings while reopening same run',()=>{
  const result=taggingReturnUrl('/resources','?view=creators&selectedCreators=%5B%22a%22%5D','run1');
  const u=new URL(result,'http://local');
  expect(u.searchParams.get('view')).toBe('creators');expect(u.searchParams.get('selectedCreators')).toBe('["a"]');expect(u.searchParams.get('tagRun')).toBe('run1');expect(u.searchParams.get('tagging')).toBe('1');
 });
});

describe('后台打标状态取自服务保存的任务',()=>{
 const item:TagItem={creatorId:'c',creatorName:'测试',accountId:'a',accountName:'测试账号',profileUrl:null,status:'reading',tags:[],coverage:'',error:null,versionId:null,noteCount:0};
 function run(id:string,status:TagRun['status'],updatedAt:string,state:TagItem['status']):TagRun{
  return {id,status,updatedAt,createdAt:'2026-11-01',projectId:null,windowStart:'2026-10-30',windowEnd:'2026-11-28',items:[{...item,status:state}]};
 }
 it('后台运行和排队均可恢复，已结束的任务只进记录，最近一次重试失败可直接查看',()=>{
  const running=run('active','running','2026-11-28','reading'),queued=run('queued','queued','2026-11-27','queued');
  const retried=run('old-id','completed','2026-11-26','error'),ok=run('newer-id','completed','2026-11-25','ready');
  expect(taggingOverview([running,queued,ok,retried])).toEqual({active:[running,queued],issue:retried,history:[ok]});
  expect(taggingOverview([queued,running,{...ok,updatedAt:'2026-11-29'},retried]).issue).toBeUndefined();
 });
 it('同一任务从后台运行变为失败时进入最近结果，手动取消不会显示成失败',()=>{
  const active=run('target','running','2026-11-01','analyzing');
  expect(taggingOverview([active]).active).toEqual([active]);
  const failed=run('target','completed','2026-11-02','error');
  expect(taggingOverview([failed])).toEqual({active:[],issue:failed,history:[]});
  const cancelled=run('target','cancelled','2026-11-02','cancelled');
  expect(taggingOverview([cancelled])).toEqual({active:[],issue:undefined,history:[cancelled]});
 });
 it('逐篇进度只显示分析阶段服务已保存的计数，未记录的旧任务仍使用原状态',()=>{
  const current={...item,status:'analyzing' as const,noteCount:4};
  expect(tagNoteProgress({...current,analyzedCount:0})).toBe('已分析 0 / 4 篇');
  expect(tagNoteProgress({...current,analyzedCount:2})).toBe('已分析 2 / 4 篇');
  for(const candidate of [current,{...current,analyzedCount:5},{...current,analyzedCount:-1},{...current,status:'reading' as const,analyzedCount:2}])expect(tagNoteProgress(candidate)).toBeNull();
 });
});
