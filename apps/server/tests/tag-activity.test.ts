import {afterEach,beforeEach,describe,expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import ExcelJS from 'exceljs';
import {freshTestDb} from './helpers.js';
import {latestTagActivity} from '../src/services/tag-activity.js';
import {noPublicationLabel,type TagActivity,type TagReadScope} from '../src/domain/tagging-contracts.js';
import {reviewWindow} from '../src/domain/review-window.js';
import {saveResource} from '../src/services/rd1-identity.js';
import {saveFact} from '../src/services/rd1-resources.js';
import {createProject,addCandidateReceipt,addCandidates,addDeliverable} from '../src/services/rd1-projects.js';
import {getProjectRoster} from '../src/services/project-roster.js';
import {queryLibrary,exportLibrary} from '../src/services/rd1-library.js';

it('shows the last completed observation for each account even when the old style was retained',()=>{
 const env=freshTestDb();
 try{
  const insert=env.db.prepare('INSERT INTO tagging_runs(id,run_json,status,created_at,updated_at) VALUES(?,?,?,?,?)');
  const put=(id:string,checkedAt:string,status:string,activity:string,accountId='a')=>{
   const items=[{creatorId:'c',accountId,accountName:'测试账号',scope:'sample',checkedAt,status,activity}];
   const stamp='2026-11-27T12:00:00Z';
   insert.run(id,JSON.stringify({windowStart:'2026-10-29',windowEnd:'2026-11-27',items}),'completed',stamp,stamp);
  };
  put('newer','2026-11-27T11:00:00Z','noted','sample_no_recent');
  put('older','2026-11-26T11:00:00Z','ready','recent');
  put('failed','2026-11-27T12:00:00Z','error','unknown');
  put('another','2026-11-26T12:00:00Z','ready','unknown','b');
  expect(latestTagActivity(env.db,'c').map(r=>[r.accountId,r.activity])).toEqual([['a','sample_no_recent'],['b','unknown']]);
  expect(latestTagActivity(env.db,'different')).toEqual([]);
 }finally{env.cleanup();}
});

describe('current account activity in the library and project',()=>{
 let env:ReturnType<typeof freshTestDb>;
 beforeEach(()=>{env=freshTestDb();});afterEach(()=>env.cleanup());
 const window=reviewWindow(),stamp=(hour:number)=>window.windowEnd+'T'+String(hour).padStart(2,'0')+':00:00Z';
 const person=(name:string,accounts:string[])=>saveResource(env.db,{displayName:name,tags:['原分类'],idempotencyKey:randomUUID(),accounts:accounts.map(token=>({platform:'xiaohongshu',nickname:token,profileUrl:'https://www.xiaohongshu.com/user/profile/'+token}))});
 function record(account:{id:string;profileUrl:string|null},creatorId:string,hour:number,activity:TagActivity|undefined,options:{
  scope?:TagReadScope;tags?:string[];window?:typeof window;status?:string;noteCount?:number;omitCheckedAt?:boolean;updatedAt?:string;
 }={}){
  const id=randomUUID(),at=stamp(hour),status=options.status??(options.tags?'ready':'noted');
  const item={accountId:account.id,creatorId,accountName:'合成账号',profileUrl:account.profileUrl,scope:activity?(options.scope??'recent'):undefined,activity,status,noteCount:options.noteCount??(options.tags?1:0),checkedAt:options.omitCheckedAt?undefined:at};
  const run={...options.window??window,items:[item]};
  env.db.prepare("INSERT INTO tagging_runs VALUES(?,?,'completed',?,?)").run(id,JSON.stringify(run),at,options.updatedAt??at);
  if(options.tags)env.db.prepare('INSERT INTO creator_tag_versions VALUES(?,?,?,?,?,?,?)').run(randomUUID(),creatorId,account.id,id,JSON.stringify(options.tags),'{}',at);
 }
 const rows=()=>queryLibrary(env.db,{dataset:'creators'}).items;
 it('checks every selected current tag atomically and replays a successful addition after a later tag change',()=>{
  const p=createProject(env.db,{name:'合成标签选人项目',idempotencyKey:'project'});
  const one=person('合成甲',['one']),two=person('合成乙',['two']);
  record(one.accounts[0],one.id,1,'recent',{tags:['测评','家电']});
  record(two.accounts[0],two.id,1,'recent',{tags:['测评']});
  const pick={sourceTag:'测评',creatorIds:[one.id,two.id],idempotencyKey:'both'};
  record(two.accounts[0],two.id,2,'recent',{tags:['游泳']});
  expect(()=>addCandidateReceipt(env.db,p.id,pick)).toThrow('重新核对');
  expect(getProjectRoster(env.db,p.id).counts.total).toBe(0);
  record(two.accounts[0],two.id,3,'recent',{tags:['测评']});
  addCandidateReceipt(env.db,p.id,{creatorIds:[two.id],idempotencyKey:'other-window'});
  const receipt=addCandidateReceipt(env.db,p.id,pick);
  expect(receipt).toEqual({creatorIds:pick.creatorIds,addedCount:1,existingCount:1});
  record(one.accounts[0],one.id,4,'recent',{tags:['家电']});
  expect(addCandidateReceipt(env.db,p.id,pick)).toEqual(receipt);
  expect(()=>addCandidateReceipt(env.db,p.id,{...pick,sourceTag:'家电'})).toThrow('相同请求标识');
  expect(getProjectRoster(env.db,p.id).counts.total).toBe(2);
 });
 it('makes the verified result visible, filterable and exportable for only the checked account without changing prior style tags',async()=>{
  const c=person('合成多账号',['one','two']),[a,b]=c.accounts;
  record(a,c.id,1,'recent',{tags:['户外']});record(a,c.id,2,'no_recent');record(b,c.id,3,'unknown');
  record(a,c.id,4,'unknown',{status:'error'});
  const observed=rows().find(r=>r.id===a.id)!,other=rows().find(r=>r.id===b.id)!;
  expect(observed).toMatchObject({latestTagActivity:{accountId:a.id,activity:'no_recent',checkedAt:stamp(2)},styleTags:['户外'],values:{aiCurrentTags:['近30天无发布','户外'],aiTaggedAt:stamp(1),tags:['原分类']}});
  expect(other).toMatchObject({latestTagActivity:{accountId:b.id,activity:'unknown'},values:{aiCurrentTags:[],aiTagState:'已核对，近期发布情况未确定',aiTaggedAt:null}});
  const filters=[{field:'aiCurrentTags',op:'eq' as const,value:'近30天无发布'}];
  expect(queryLibrary(env.db,{dataset:'creators',filters}).items.map(r=>r.id)).toEqual([a.id]);
  const bytes=await exportLibrary(env.db,{dataset:'creators',filters,columns:['aiCurrentTags','aiTagState']});
  const book=new ExcelJS.Workbook();await book.xlsx.load(bytes as any);const sheet=book.worksheets[0];
  expect(sheet.rowCount).toBe(2);expect(sheet.getCell('A2').value).toBe('近30天无发布、户外');expect(sheet.getCell('B2').value).toBe('近30天无发布');
  expect(env.db.prepare('SELECT tags_json FROM creator_tag_versions').pluck().all()).toEqual(['["户外"]']);
 });
 it('qualifies old windows and supersedes the result after a newer check or successful legacy classification',()=>{
  const c=person('单账号',['single']),a=c.accounts[0],past=reviewWindow(new Date(Date.parse(window.windowEnd+'T00:00:00Z')-86400000));
  record(a,c.id,1,'no_recent',{window:past});expect(rows()[0].values.aiCurrentTags).toEqual(['截至 '+past.windowEnd+' 的30天无发布']);
  record(a,c.id,2,'sample_no_recent',{scope:'sample'});expect(rows()[0]).toMatchObject({latestTagActivity:{scope:'sample'},values:{aiCurrentTags:[],aiTagState:'样本未见近期发布'}});
  record(a,c.id,3,'unknown');expect(rows()[0].values.aiCurrentTags).toEqual([]);
  record(a,c.id,4,'no_recent');
  record(a,c.id,0,'unknown',{omitCheckedAt:true,updatedAt:stamp(11)});expect(rows()[0].values.aiCurrentTags).toEqual(['近30天无发布']);
  record(a,c.id,5,undefined,{tags:['旅行']});expect(rows()[0].values.aiCurrentTags).toEqual(['旅行']);expect(rows()[0].latestTagActivity).toBeUndefined();
  record(a,c.id,6,'no_recent',{scope:'sample'});expect(rows()[0].values.aiCurrentTags).toEqual(['旅行']);
  record(a,c.id,7,'no_recent',{noteCount:1});expect(rows()[0].values.aiCurrentTags).toEqual(['旅行']);
 });
 it('follows a merged account, scopes a project remark to a single account, and clears current observations when the homepage changes',()=>{
  const c=person('原档案',['before']),a=c.accounts[0],merged=person('合并主档',[]);
  record(a,c.id,1,'no_recent');
  env.db.prepare("INSERT INTO merge_redirects(old_id,new_id,entity_type,created_at) VALUES(?,?,'creator',?)").run(c.id,merged.id,stamp(2));
  env.db.prepare('UPDATE platform_accounts SET creator_id=? WHERE id=?').run(merged.id,a.id);
  const p=createProject(env.db,{name:'合成项目',idempotencyKey:randomUUID()});addCandidates(env.db,p.id,{creatorIds:[merged.id],idempotencyKey:randomUUID()});
  expect(getProjectRoster(env.db,p.id).items[0]).toMatchObject({creatorId:merged.id,aiTags:[],latestTagActivity:{accountId:a.id,activity:'no_recent'}});
  expect(rows().find(r=>r.id===a.id)?.latestTagActivity?.accountId).toBe(a.id);
  const b=person('另一档案',['different']).accounts[0];env.db.prepare('UPDATE platform_accounts SET creator_id=? WHERE id=?').run(merged.id,b.id);
  expect(getProjectRoster(env.db,p.id).items[0].latestTagActivity).toBeUndefined();
  env.db.prepare('UPDATE platform_accounts SET profile_url=? WHERE id=?').run('https://www.xiaohongshu.com/user/profile/oldOwnerReplaced',a.id);
  const current=rows().find(r=>r.id===a.id)!;expect(current.latestTagActivity).toBeUndefined();expect(current.values.aiCurrentTags).toEqual([]);
  expect(latestTagActivity(env.db,merged.id)).toMatchObject([{accountId:a.id,activity:'no_recent'}]);
 });
 it('keeps multi-account project results separate, follows active delivery accounts and indexes the current names',()=>{
  const c=person('合成达人',['project-main','project-second']),[a,b]=c.accounts;
  env.db.prepare('UPDATE creators SET aliases=? WHERE id=?').run(JSON.stringify(['原艺名']),c.id);
  const rename=env.db.prepare('UPDATE platform_accounts SET nickname=? WHERE id=?');
  rename.run('主号',a.id);rename.run('分号',b.id);
  const p=createProject(env.db,{name:'账号归属验证',idempotencyKey:randomUUID()});
  addCandidates(env.db,p.id,{creatorIds:[c.id],idempotencyKey:randomUUID()});
  record(a,c.id,1,'recent',{tags:['游泳']});record(b,c.id,2,'recent',{tags:['户外']});
  record(b,c.id,3,'no_recent');record(a,c.id,4,'unknown',{status:'error'});
  const item=()=>getProjectRoster(env.db,p.id).items[0];
  const both=item();
  expect(both).toMatchObject({aliases:['原艺名'],accountNames:['主号','分号'],aiTags:[],lastTaggedAt:null,accountTagResults:[
   {accountId:a.id,accountName:'主号',tags:['游泳'],lastTaggedAt:stamp(1),latestTagActivity:{activity:'recent'}},
   {accountId:b.id,accountName:'分号',tags:['户外'],lastTaggedAt:stamp(2),latestTagActivity:{activity:'no_recent'}},
  ]});
  expect(both.tagAccountId).toBeUndefined();expect(both.latestTagActivity).toBeUndefined();
  const coop=both.cooperationIds[0];
  const first=addDeliverable(env.db,coop,{version:1,accountId:b.id,contentType:'video',quantity:1,idempotencyKey:randomUUID()});
  expect(item()).toMatchObject({tagAccountId:b.id,aiTags:['户外'],lastTaggedAt:stamp(2),latestTagActivity:{accountId:b.id,activity:'no_recent'}});
  addDeliverable(env.db,coop,{version:2,accountId:a.id,contentType:'image_text',quantity:1,idempotencyKey:randomUUID()});
  expect(item().accountTagResults).toEqual(both.accountTagResults);expect(item().tagAccountId).toBeUndefined();
  env.db.prepare('UPDATE deliverables SET cancelled=1 WHERE id=?').run(first.id);
  expect(item()).toMatchObject({tagAccountId:a.id,aiTags:['游泳'],latestTagActivity:{accountId:a.id}});
  const stale={...a,profileUrl:'https://www.xiaohongshu.com/user/profile/old-owner'};
  record(stale,c.id,5,'recent',{tags:['旧主页']});record({...a,profileUrl:'broken'},c.id,6,'recent',{tags:['错误主页']});
  expect(item()).toMatchObject({tagAccountId:a.id,aiTags:['游泳'],lastTaggedAt:stamp(1)});
  env.db.prepare('UPDATE platform_accounts SET profile_url=? WHERE id=?').run(stale.profileUrl,a.id);
  expect(item()).toMatchObject({tagAccountId:a.id,aiTags:['旧主页'],lastTaggedAt:stamp(5)});
  env.db.prepare('UPDATE platform_accounts SET profile_url=? WHERE id=?').run('https://www.xiaohongshu.com/user/profile/new-identity',a.id);
  expect(item()).toMatchObject({aiTags:[],lastTaggedAt:null,accountTagResults:[]});
 });
 it('projects single-account creator-only facts and exact source profiles without borrowing a different platform or account',()=>{
  const c=person('来源验证',['source-a']),a=c.accounts[0];
  record(a,c.id,1,'recent',{tags:['游泳']});record(a,c.id,2,'no_recent');
  const fact=(kind:'submission'|'cooperation'|'case'|'review',title:string,accountId?:string,platform?:string)=>saveFact(env.db,{
   kind,title,creatorId:c.id,accountId,reason:'合成记录',payload:{platform,subject:'creator',scope:'测试',sentiment:'recommend'},
   sources:[{note:'合成依据'}],idempotencyKey:randomUUID(),
  }).id as string;
  for(const kind of ['cooperation','submission','case','review'] as const){
   const id=fact(kind,kind);
   const row=queryLibrary(env.db,{dataset:kind}).items.find(r=>r.id===id)!;
   expect(row).toMatchObject({tagAccountId:a.id,styleTags:['游泳'],latestTagActivity:{accountId:a.id,activity:'no_recent'},values:{aiCurrentTags:['近30天无发布','游泳'],aiTaggedAt:stamp(1)}});
  }
  const otherPlatform=fact('submission','其他平台',undefined,'抖音');
  expect(queryLibrary(env.db,{dataset:'submission'}).items.find(r=>r.id===otherPlatform)?.values.aiCurrentTags).toEqual([]);
  const other=person('其他来源',['source-b']),b=other.accounts[0];
  env.db.prepare('UPDATE platform_accounts SET creator_id=? WHERE id=?').run(c.id,b.id);
  record(b,c.id,3,'recent',{tags:['旅行']});
  const bound=fact('submission','指定账号',b.id),original=fact('submission','原行指定主页'),wrong=fact('submission','主页不符',b.id);
  const old=saveFact(env.db,{kind:'submission',title:'旧来源主页',creatorId:c.id,payload:{unknownColumns:{'主页链接':b.profileUrl}},sources:[{note:'历史导入'}],idempotencyKey:randomUUID()});
  env.db.prepare("UPDATE feishu_source SET workbook_key='book'").run();
  env.db.prepare('INSERT INTO feishu_sheets VALUES(?,?,?,?,?,?)').run('s','提报',1,0,'submission',JSON.stringify(['达人主页','提报平台']));
  for(const [rowNo,id] of [original,wrong].entries()){
   const key='r'+rowNo;
   env.db.prepare('INSERT INTO feishu_rows(sheet_id,row_key,row_no,values_json,creator_id) VALUES(?,?,?,?,?)').run('s',key,rowNo+2,JSON.stringify(['达人主页（'+a.profileUrl+'）','小红书']),c.id);
   env.db.prepare('INSERT INTO feishu_business_links VALUES(?,?,?,?,?,?,?)').run('book','s',key,'submission',id,1,'test');
  }
  const read=()=>queryLibrary(env.db,{dataset:'submission'});
  const result=read();expect(result).toEqual(env.db.transaction(read)());
  const row=(id:string)=>result.items.find(r=>r.id===id)!;
  expect(row(bound)).toMatchObject({tagAccountId:b.id,styleTags:['旅行'],latestTagActivity:{accountId:b.id}});
  expect(row(original)).toMatchObject({tagAccountId:a.id,styleTags:['游泳'],latestTagActivity:{accountId:a.id}});
  expect(row(old.id)).toMatchObject({tagAccountId:b.id,styleTags:['旅行']});
  expect(row(wrong).values.aiCurrentTags).toEqual([]);expect(row(wrong).tagAccountId).toBeUndefined();
  const ambiguous=result.items.find(r=>r.values.title==='submission')!;
  expect(ambiguous.values).toMatchObject({aiCurrentTags:[],aiTaggedAt:null,aiTagState:'仅关联达人，账号待核实'});expect(ambiguous.tagAccountId).toBeUndefined();
  for(const plain of [queryLibrary(env.db,{dataset:'feishu',feishuSheetId:'s'}),queryLibrary(env.db,{dataset:'suppliers'})]){
   expect(plain.columns.some(col=>col.key==='aiCurrentTags')).toBe(false);
   expect(plain.items.every(row=>!row.tagAccountId&&!row.latestTagActivity)).toBe(true);
  }
 });
 it('validates full Beijing-day coverage before giving a no-publication label',()=>{
  const now=new Date('2026-11-28T16:00:00Z'),base={activity:'no_recent' as const,scope:'recent' as const,windowStart:'2026-10-31',windowEnd:'2026-11-29'};
  expect(noPublicationLabel(base,now)).toBe('近30天无发布');
  expect(noPublicationLabel({...base,windowStart:'2026-11-01'},now)).toBeNull();
  expect(noPublicationLabel({...base,windowEnd:'2026-11-31'},now)).toBeNull();
  expect(noPublicationLabel(base,new Date('2026-11-28T15:59:59Z'))).toBeNull();
  expect(noPublicationLabel({...base,activity:'sample_no_recent',scope:'sample'},now)).toBeNull();
 });
});
