import {afterEach,beforeEach,expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {freshTestDb} from './helpers.js';
import {createProject,addCandidates,createCooperation} from '../src/services/rd1-projects.js';
import {saveResource} from '../src/services/rd1-identity.js';
import {createImportJob,configureImportJob,previewImportJob,commitImportJob} from '../src/services/rd1-import.js';
import {currentProjectTagMatches,findProjectResourceCandidates,getProjectRoster,projectTagPicker} from '../src/services/project-roster.js';
let env:ReturnType<typeof freshTestDb>;
beforeEach(()=>{env=freshTestDb();});afterEach(()=>env.cleanup());const key=()=>randomUUID();
it('suggests distinct active resource people outside the project, ranks exact names first and reports the full total',()=>{
 const {db}=env,p=createProject(db,{name:'目标项目',idempotencyKey:key()}),other=createProject(db,{name:'其他项目',idempotencyKey:key()});
 const make=(displayName:string,nickname?:string)=>saveResource(db,{displayName,confirmDistinct:true,idempotencyKey:key(),accounts:nickname?[{platform:'xiaohongshu',nickname}]:[]});
 const main=make('花园','第一账号'),homonym=make('花园','第二账号'),alias=make('春季作者'),nick=make('剪辑师','花园'),partial=make('花园日记');
 for(const name of ['花园笔记','周末花园'])make(name);
 db.prepare('UPDATE creators SET aliases=? WHERE id=?').run(JSON.stringify(['花园','花园日记']),alias.id);
 const archived=make('花园已归档'),member=make('项目内花园');
 db.prepare('UPDATE creators SET archived=1 WHERE id=?').run(archived.id);
 addCandidates(db,p.id,{creatorIds:[member.id],idempotencyKey:key()});addCandidates(db,other.id,{creatorIds:[partial.id],idempotencyKey:key()});
 const find=(q:string)=>findProjectResourceCandidates(db,p.id,q);
 expect(find('花园')).toMatchObject({total:7});
 const hits=find(' 花园 ').items;
 expect(hits).toHaveLength(5);expect(new Set(hits.map(h=>h.creatorId)).size).toBe(5);
 expect(hits.slice(0,2)).toEqual(expect.arrayContaining([{creatorId:main.id,creatorName:'花园',matchedName:'第一账号'},{creatorId:homonym.id,creatorName:'花园',matchedName:'第二账号'}]));
 expect(hits).toContainEqual({creatorId:alias.id,creatorName:'春季作者',matchedName:'花园'});
 expect(hits).toContainEqual({creatorId:nick.id,creatorName:'剪辑师',matchedName:'花园'});
 expect(find('项目内')).toEqual({total:0,items:[]});expect(find('已归档')).toEqual({total:0,items:[]});
 expect(find('花园日记').items[0].creatorId).toBe(partial.id);
 expect(find('   ')).toEqual({total:0,items:[]});expect(()=>findProjectResourceCandidates(db,'missing','')).toThrow('项目不存在');
});
it('searches literal aliases and account IDs including Unicode case and safely excludes merged membership references',()=>{
 const {db}=env,p=createProject(db,{name:'项目',idempotencyKey:key()});
 const creator=saveResource(db,{displayName:'合成达人',accounts:[{platform:'xiaohongshu',namespace:'user_id',platformUserId:'QA_20%OFF',nickname:'ÉTOILE'}],idempotencyKey:key()});
 saveResource(db,{displayName:'QA120XOFF',note:'只有备注命中',tags:['合成分类'],idempotencyKey:key()});
 const find=(q:string)=>findProjectResourceCandidates(db,p.id,q);
 for(const q of ['_', '%','qa_20%off'])expect(find(q)).toEqual({total:1,items:[{creatorId:creator.id,creatorName:'合成达人',matchedName:'QA_20%OFF'}]});
 expect(find('étoile').items[0].matchedName).toBe('ÉTOILE');
 for(const q of ['合成分类','只有备注命中',"' OR 1=1 --"])expect(find(q)).toEqual({items:[],total:0});
 const source=saveResource(db,{displayName:'旧档案',idempotencyKey:key()}),middle=saveResource(db,{displayName:'中间档案',idempotencyKey:key()});
 addCandidates(db,p.id,{creatorIds:[source.id],idempotencyKey:key()});
 const redirect=db.prepare("INSERT INTO merge_redirects(old_id,new_id,entity_type,created_at) VALUES(?,?,'creator','2026-11-28')");
 redirect.run(source.id,middle.id);redirect.run(middle.id,creator.id);
 expect(find('étoile').total).toBe(0);expect(find('中间档案').total).toBe(0);
});
it('retains the matching platform ID after the picked creator joins, including accounts from other platforms',()=>{
 const {db}=env,p=createProject(db,{name:'项目',idempotencyKey:key()});
 const creator=saveResource(db,{displayName:'测试达人',idempotencyKey:key(),accounts:[
  {platform:'xiaohongshu',namespace:'user_id',platformUserId:'test-xhs',nickname:'小红书昵称'},
  {platform:'douyin',namespace:'sec_uid',platformUserId:'test-dy',nickname:'抖音昵称'}
 ]});
 expect(findProjectResourceCandidates(db,p.id,'test-dy').items).toEqual([{creatorId:creator.id,creatorName:'测试达人',matchedName:'test-dy'}]);
 addCandidates(db,p.id,{creatorIds:[creator.id],idempotencyKey:key()});
 expect(findProjectResourceCandidates(db,p.id,'test-dy').total).toBe(0);
 expect(getProjectRoster(db,p.id).items[0].accountSearchIds).toEqual(['test-xhs','test-dy']);
});
async function intake(projectId:string,csv:string){const j=await createImportJob(env.db,{fileName:'synthetic.csv',buffer:Buffer.from(csv)});configureImportJob(env.db,{id:j.id,configVersion:j.configVersion,configs:[{sheet:'CSV',purpose:'candidate',projectId,headerRow:1,mapping:{name:'displayName',id:'platformUserId'},platform:'xiaohongshu',namespace:'user_id'}]});const p=previewImportJob(env.db,{id:j.id});return commitImportJob(env.db,{id:j.id,configVersion:p.configVersion,previewVersion:p.previewVersion,selectedRowKeys:p.rows.filter(r=>r.state==='ready').map(r=>r.rowKey),idempotencyKey:key()});}
it('includes candidates without cooperation records and counts distinct creator status independently from batch filter',async()=>{
 const p=createProject(env.db,{name:'Project',targetCreatorCount:4,idempotencyKey:key()});
 const first=await intake(p.id,'name,id\nA,a\nB,b');const second=await intake(p.id,'name,id\nA,a');
 env.db.prepare('DELETE FROM cooperations').run();
 let roster=getProjectRoster(env.db,p.id);expect(roster.items).toHaveLength(2);expect(roster.items.every(i=>!i.cooperationIds.length)).toBe(true);
 const a=roster.items.find(i=>i.creatorName==='A')!,b=roster.items.find(i=>i.creatorName==='B')!;
 expect(a.intake).toBe('existing');expect(b.intake).toBe('new');
 const cooperation=createCooperation(env.db,a.opportunityId,{idempotencyKey:key()});
 env.db.prepare("INSERT INTO submission_batches(id,project_id,name,status,created_at) VALUES('submitted',?,'Batch','submitted','2026-10-30')").run(p.id);
 env.db.prepare("INSERT INTO submission_items(id,batch_id,opportunity_id,cooperation_id,created_at,updated_at) VALUES('s1','submitted',?,?,'2026-10-30','2026-10-30')").run(a.opportunityId,cooperation.id);
 env.db.prepare("INSERT INTO confirmations(id,opportunity_id,cooperation_id,status,created_at) VALUES('c1',?,?,'confirmed','2026-10-30')").run(a.opportunityId,cooperation.id);
 const filtered=getProjectRoster(env.db,p.id,second.id);expect(filtered.items).toHaveLength(1);expect(filtered.counts).toEqual({total:2,pending:1,submitted:1,confirmed:1,target:4,gap:3});
 expect(getProjectRoster(env.db,p.id,first.id).items.every(i=>i.intake==='new')).toBe(true);
 expect(filtered.batches.map(b=>b.id)).toContain(first.id);expect(()=>getProjectRoster(env.db,p.id,'missing')).toThrow();
 env.db.prepare("UPDATE confirmations SET status='revoked' WHERE id='c1'").run();expect(getProjectRoster(env.db,p.id).counts.confirmed).toBe(0);
});
it('keeps old batch intake unknown with traceable first import and does not infer project membership by overlapping creator',async()=>{
 const p=createProject(env.db,{name:'Project',idempotencyKey:key()}),q=createProject(env.db,{name:'Other',idempotencyKey:key()});
 const old=await intake(p.id,'name,id\nA,a');await intake(q.id,'name,id\nA,a');
 env.db.prepare('DELETE FROM import_creator_memberships WHERE batch_id=?').run(old.id);
 // Historical receipts do not have the new per-row metadata.
 const receipt=JSON.parse((env.db.prepare('SELECT result_json FROM rd1_import_receipts WHERE id=?').get(old.id) as any).result_json);for(const row of receipt.rowResults){delete row.isNewCreator;delete row.projectId;}delete receipt.creatorSummary;
 env.db.prepare('UPDATE rd1_import_receipts SET result_json=? WHERE id=?').run(JSON.stringify(receipt),old.id);
 const roster=getProjectRoster(env.db,p.id);expect(roster.batches).toHaveLength(1);expect(roster.batches[0]).toMatchObject({id:old.id,unknownCount:1,newCount:0,existingCount:0});expect(roster.items[0].intake).toBe('unknown');expect(roster.items[0].firstImportedAt).toBe(old.createdAt);
 const manual=saveResource(env.db,{displayName:'Manual',tags:['original'],idempotencyKey:key()});addCandidates(env.db,p.id,{creatorIds:[manual.id],idempotencyKey:key()});expect(getProjectRoster(env.db,p.id).items.find(i=>i.creatorId===manual.id)).toMatchObject({intake:'unknown',firstImportedAt:null,originalTags:['original'],aiTags:[]});
});
it('resolves merged intake and immutable tag history while keeping original categories separate',async()=>{
 const p=createProject(env.db,{name:'Merged project',idempotencyKey:key()});
 const receipt=await intake(p.id,'name,id\nOld,old-account');const oldId=receipt.rowResults[0].creatorId!;
 const target=saveResource(env.db,{displayName:'Survivor',tags:['original-category'],idempotencyKey:key()});
 const account=(env.db.prepare('SELECT id FROM platform_accounts WHERE creator_id=?').get(oldId) as any).id;
 const stamp='2026-10-30T01:00:00.000Z';
 env.db.prepare("INSERT INTO merge_redirects(old_id,new_id,entity_type,created_at) VALUES(?,?,'creator',?)").run(oldId,target.id,stamp);
 env.db.prepare('UPDATE opportunities SET creator_id=? WHERE creator_id=?').run(target.id,oldId);
 const version=(id:string,tags:string[],createdAt:string)=>{const detail={id,creatorId:oldId,accountId:account,runId:id,tags,createdAt,windowStart:'2026-10-01',windowEnd:'2026-10-30',coverage:'test',notes:[]};env.db.prepare("INSERT INTO tagging_runs(id,run_json,status,created_at,updated_at) VALUES(?,'{}','completed',?,?)").run(id,stamp,stamp);env.db.prepare('INSERT INTO creator_tag_versions(id,creator_id,account_id,run_id,tags_json,detail_json,created_at) VALUES(?,?,?,?,?,?,?)').run(id,oldId,account,id,JSON.stringify(tags),JSON.stringify(detail),createdAt);};
 version('v1',['fitness'],stamp);
 expect(projectTagPicker(env.db,p.id,'fitness')).toMatchObject({options:[{label:'fitness',count:1}],inProject:1,items:[{creatorId:target.id,inProject:true}]});
 expect(currentProjectTagMatches(env.db,'fitness',[oldId,target.id])).toEqual(new Set([target.id]));
 let item=getProjectRoster(env.db,p.id).items[0];expect(item).toMatchObject({creatorId:target.id,originalTags:['original-category'],aiTags:['fitness'],lastTaggedAt:stamp,intake:'new',firstImportedAt:receipt.createdAt});
 expect(item.accountTagResults?.[0]).toMatchObject({accountId:account,platformUserId:'old-account'});expect(item.accountSearchIds).toContain('old-account');
 // Current means most recently appended success, even if an earlier clock time was recorded.
 version('v2',[],'2026-10-29T01:00:00.000Z');item=getProjectRoster(env.db,p.id).items[0];expect(item.aiTags).toEqual([]);expect(item.originalTags).toEqual(['original-category']);expect(item.lastTaggedAt).toBe('2026-10-29T01:00:00.000Z');
 expect(projectTagPicker(env.db,p.id,'fitness').total).toBe(0);
 expect(getProjectRoster(env.db,p.id,receipt.id).batches[0].total).toBe(1);
});

function savePickerPerson(name:string,...nicknames:string[]){
 return saveResource(env.db,{displayName:name,tags:['飞书分类'],idempotencyKey:key(),accounts:nicknames.map(nickname=>({
  platform:'xiaohongshu',nickname,profileUrl:'https://www.xiaohongshu.com/user/profile/'+key()
 }))});
}
function tagVersion(creator:ReturnType<typeof savePickerPerson>,accountIndex:number,tags?:string[]){
 const account=creator.accounts[accountIndex],runId=key(),stamp='2026-11-29T00:00:00Z';
 const run={windowStart:'2026-10-30',windowEnd:'2026-11-28',items:[{creatorId:creator.id,accountId:account.id,accountName:account.nickname,
  scope:'recent',profileUrl:account.profileUrl,status:tags?'ready':'noted',activity:tags?'recent':'no_recent',noteCount:tags?1:0,checkedAt:stamp}]};
 env.db.prepare("INSERT INTO tagging_runs VALUES(?,?,'completed',?,?)").run(runId,JSON.stringify(run),stamp,stamp);
 if(tags)env.db.prepare('INSERT INTO creator_tag_versions VALUES(?,?,?,?,?,?,?)').run(key(),creator.id,account.id,runId,JSON.stringify(tags),'{}',stamp);
}
it('offers distinct current styles from the whole library, with exact membership and only the matching accounts',()=>{
 const {db}=env,project=createProject(db,{name:'全库测评',idempotencyKey:key()});
 const member=savePickerPerson('甲','项目号'),outside=savePickerPerson('乙','家电号','数码号','美食号');
 tagVersion(member,0,['测评','家电']);addCandidates(db,project.id,{creatorIds:[member.id],idempotencyKey:key()});
 tagVersion(outside,0,['旧标签']);tagVersion(outside,0,['测评','家电']);tagVersion(outside,0);
 tagVersion(outside,1,['测评','数码']);tagVersion(outside,2,['美食']);
 const onlyActivity=savePickerPerson('仅有核对','活动号');tagVersion(onlyActivity,0);
 const archived=savePickerPerson('已归档','档案号');tagVersion(archived,0,['测评','归档标签']);db.prepare('UPDATE creators SET archived=1 WHERE id=?').run(archived.id);
 const changed=savePickerPerson('已换号','原号');tagVersion(changed,0,['测评','旧主页标签']);db.prepare('UPDATE platform_accounts SET profile_url=? WHERE id=?').run('https://www.xiaohongshu.com/user/profile/different',changed.accounts[0].id);
 const catalog=projectTagPicker(db,project.id);
 expect(catalog.items).toEqual([]);expect(catalog.total).toBe(0);
 expect(Object.fromEntries(catalog.options.map(o=>[o.label,o.count]))).toEqual({'测评':2,'家电':2,'数码':1,'美食':1});
 const result=projectTagPicker(db,project.id,'测评');
 expect(result).toMatchObject({total:2,inProject:1,page:1,pageSize:30,items:[
  {creatorId:outside.id,inProject:false,accounts:[{accountName:'家电号',tags:['测评','家电']},{accountName:'数码号',tags:['测评','数码']}]},
  {creatorId:member.id,inProject:true,accounts:[{accountName:'项目号'}]}
 ]});
 expect(projectTagPicker(db,project.id,'测').total).toBe(0);expect(()=>projectTagPicker(db,'missing','测评')).toThrow('项目不存在');
 expect(currentProjectTagMatches(db,'测评',[outside.id,archived.id,changed.id,onlyActivity.id])).toEqual(new Set([outside.id]));
 expect(currentProjectTagMatches(db,'测评',[]).size).toBe(0);
 tagVersion(outside,0,['家电']);tagVersion(outside,1,['数码']);
 expect(currentProjectTagMatches(db,'测评',[outside.id])).toEqual(new Set());
 expect(projectTagPicker(db,project.id,'测评').total).toBe(1);
});
it('pages all distinct matching people in stable order, offering project outsiders first',()=>{
 const {db}=env,project=createProject(db,{name:'跨页',idempotencyKey:key()});
 const people=Array.from({length:32},(_,i)=>{
  const name='达人'+String(i).padStart(2,'0'),person=savePickerPerson(name,name);
  tagVersion(person,0,['测评']);return person;
 });
 addCandidates(db,project.id,{creatorIds:[people[0].id],idempotencyKey:key()});
 const first=projectTagPicker(db,project.id,'测评',1),last=projectTagPicker(db,project.id,'测评',2);
 expect(first.options).toEqual([{label:'测评',count:32}]);expect(last).toMatchObject({total:32,inProject:1,page:2});
 expect(first.items).toHaveLength(30);expect(last.items).toHaveLength(2);
 expect([...first.items,...last.items].map(p=>p.creatorId)).toEqual([...people.slice(1),people[0]].map(p=>p.id));
 expect(projectTagPicker(db,project.id,'测评',100).items).toEqual(last.items);
 expect(projectTagPicker(db,project.id,'测评',-1).items).toEqual(first.items);
});
