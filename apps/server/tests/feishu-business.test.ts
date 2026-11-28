import { afterEach,beforeEach,describe,expect,it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { freshTestDb } from './helpers.js';
import { identityResource,saveResource } from '../src/services/rd1-identity.js';
import { saveFact,listFacts,getSupplier } from '../src/services/rd1-resources.js';
import { addCandidates,createProject } from '../src/services/rd1-projects.js';
import { syncFeishuBusiness,unlinkedFeishuBusinessRows,type FeishuBusinessRow,type FeishuBusinessSheet } from '../src/services/feishu-business.js';

const row=(rowKey:string,rowNo:number,creatorId:string|null,...values:string[]):FeishuBusinessRow=>({rowKey,rowNo,creatorId,values});
const sheet=(sheetId:string,title:string,headers:string[],rows:FeishuBusinessRow[],merges?:FeishuBusinessSheet['merges']):FeishuBusinessSheet=>({sheetId,title,headers,rows,merges});
const profile='https://www.xiaohongshu.com/user/profile/testbusiness';
describe('business records from a complete Feishu workbook',()=>{
 let env:ReturnType<typeof freshTestDb>,id:string;
 beforeEach(()=>{env=freshTestDb();id=saveResource(env.db,{displayName:'Synthetic Creator',accounts:[{platform:'xiaohongshu',profileUrl:profile}],idempotencyKey:randomUUID()}).id;});
 afterEach(()=>env.cleanup());
 const sync=(sheets:FeishuBusinessSheet[],key='fixture')=>syncFeishuBusiness(env.db,{workbookKey:key,sheets});
 const facts=()=>listFacts(env.db,{creatorId:id,pageSize:100}).items;
 const count=(table:string)=>env.db.prepare('SELECT count(*) FROM '+table).pluck().get();
 it('projects the five source purposes, links only verified creators, scales 万, and retains source-specfic evidence',()=>{
  const good=sheet('quality','优质达人', ['达人昵称','达人类型','主页链接','粉丝数(w)','优质笔记案例 / 项目1\n（同钉钉立项名）','优质笔记案例 / 合作笔记链接（L列）','优质笔记案例 / 理由（N列）','优质笔记案例 / 项目2','优质笔记案例 / 合作笔记链接（P列）','优质笔记案例 / 理由（R列）'],[
    row('g1',3,id,'Synthetic Creator','家居','主页（'+profile+'）','1.26','Synthetic Case','https://example.org/note','明确案例理由','没有证据的项目','',''),
    row('g2',4,null,'未关联','不采用','','88','未知对象','https://example.org/other','理由','','','')]);
  const cooperation=sheet('coop','合作达人库 ',['合作项目\n（同钉钉立项名）','合作形式','合作价格（裸价）','合作年月','合作返点','合作平台','粉丝数(w)'],[
    row('c',2,id,'Synthetic Coop','视频','1,500.50','2025年9月','8%','小红书','0.8')]);
  const submission=sheet('sub','提报达人库',['提报项目','提报笔记形式','提报年月'],[row('s',2,id,'Synthetic Proposal','图文','2026-13-31')]);
  const reviews=sheet('review','达人红黑榜',['红黑榜','上榜理由'],[row('r',2,id,'黑榜','原表有明确提醒'),row('bad',3,id,'待核实','不足以推断红黑榜'),row('empty',4,id,'红榜','')]);
  const orgs=sheet('sup','供应商库',['供应商','资源类型','对接商务','对接商务微信号'],[
    row('o1',2,null,'Synthetic Org','生活方式','Synthetic Contact A','fixture-a'),row('o2',3,null,'','','Synthetic Contact B','fixture-b'),row('o3',4,null,'','','不能推断归属','fiction')],
    [{startRow:1,endRow:2,startColumn:0,endColumn:0}]);
  const sheets=[orgs,cooperation,submission,reviews,good];sync(sheets);
  expect(unlinkedFeishuBusinessRows(good)).toMatchObject([{kind:'case',slot:'case:1',rowNo:4,values:{displayName:'未关联',identityStatus:'身份待核实',projectName:'未知对象'}}]);
  expect(facts().map(f=>f.kind).sort()).toEqual(['case','cooperation','review','submission']);
  expect(facts().find(f=>f.kind==='cooperation')).toMatchObject({datePrecision:'month',dateValue:'2025-09',priceCents:150050,rebate:0.08,payload:{priceBasis:'原表裸价',contentType:'视频'}});
  expect(facts().find(f=>f.kind==='submission')).toMatchObject({dateValue:null});
  expect(facts().find(f=>f.kind==='review')).toMatchObject({payload:{subject:'creator',sentiment:'caution'},reason:'原表有明确提醒'});
  expect(facts().find(f=>f.kind==='case')).toMatchObject({projectName:'Synthetic Case',sources:[{sheet:'优质达人',row:3,columnGroup:'case:1'}]});
  expect(identityResource(env.db,id)).toMatchObject({tags:['家居'],accounts:[{followers:12600,followersObservedAt:null}]});
  expect(count('contacts')).toBe(2);expect(count('organizations')).toBe(1);expect(count('rd1_import_receipts')).toBe(0);expect(count('submission_batches')).toBe(0);
  const receipts=count('rd1_receipts');sync(sheets);expect(count('rd1_receipts')).toBe(receipts);expect(count('fact_revisions')).toBe(0);
 });
 it('shows unverified source rows read-only and only expands case groups that carry usable evidence',()=>{
  const h=['优质笔记案例 / 项目1','优质笔记案例 / 理由（D列）','优质笔记案例 / 项目2','优质笔记案例 / 合作笔记链接'];
  const cases=sheet('cases','优质达人',h,[row('a',3,null,'only a project','','',''),row('b',4,null,'A','reason','B','https://example.org/case')]);
  const found=unlinkedFeishuBusinessRows(cases);expect(found.map(v=>v.slot)).toEqual(['case:1','case:2']);expect(new Set(found.map(r=>r.id)).size).toBe(2);
  expect(unlinkedFeishuBusinessRows(sheet('r','达人红黑榜',['达人昵称','红黑榜','上榜理由'],[row('r',2,null,'Synthetic','红榜','来源理由')]))).toMatchObject([{kind:'review',values:{sentiment:'recommend',identityStatus:'身份待核实',reason:'来源理由'}}]);
  expect(unlinkedFeishuBusinessRows(sheet('c','合作达人库',['达人昵称'],[row('c',3,null,'Synthetic')]))).toHaveLength(1);
  expect(unlinkedFeishuBusinessRows(sheet('s','提报达人库',['提报项目','提报价格（裸价）'],[row('s',3,null,'Pending','12.5')]))).toMatchObject([{kind:'submission',values:{price:12.5,projectName:'Pending'}}]);
  sync([cases]);expect(count('resource_facts')).toBe(0);expect(count('creators')).toBe(1);
 });
 it('corrects the same source record, retracts removed source facts, and preserves local edits, attachments and project history',()=>{
  const project=createProject(env.db,{name:'Local project',idempotencyKey:randomUUID()});
  const [coop]=addCandidates(env.db,project.id,{creatorIds:[id],idempotencyKey:randomUUID()});
  const make=(title:string)=>sheet('s','提报达人库',['提报项目'],[row('r',3,id,title)]);
  sync([make('First')]);const first=facts()[0];
  sync([make('Corrected')]);const corrected=facts()[0];expect(corrected.id).toBe(first.id);expect(corrected.projectName).toBe('Corrected');expect(count('fact_revisions')).toBe(1);
  saveFact(env.db,{kind:'submission',creatorId:id,title:'Local independent fact',sources:[{note:'manual'}],idempotencyKey:randomUUID()});
  sync([]);expect(facts().map(v=>v.title)).toEqual(['Local independent fact']);expect(count('resource_facts')).toBe(2);
  sync([make('New source row')]);const editable=facts().find(f=>f.title==='New source row')!;
  saveFact(env.db,{id:editable.id,version:editable.version,creatorId:id,kind:'submission',title:'Local correction',correctionReason:'human check',sources:[{note:'manual'}],idempotencyKey:randomUUID()});
  sync([make('Updated on sheet')]);sync([], 'replacement-workbook');expect(facts().map(v=>v.title).sort()).toEqual(['Local correction','Local independent fact']);
  sync([make('Returned to the original sheet')]);expect(facts().map(v=>v.title).sort()).toEqual(['Local correction','Local independent fact']);
  expect(env.db.prepare('SELECT id FROM cooperations WHERE id=?').pluck().get(coop.id)).toBe(coop.id);
  const g=sheet('cases','优质达人',['优质笔记案例 / 项目1','优质笔记案例 / 理由'],[row('r',2,id,'Has media','Source reason')]);
  sync([g]);const withAsset=facts().find(f=>f.kind==='case')!;
  env.db.prepare("INSERT INTO case_assets VALUES('fixture-asset',?,'fixture.png','image/png',1,'fixture')").run(withAsset.id);
  sync([]);expect(facts().some(f=>f.id===withAsset.id)).toBe(true);
  sync([g]);expect(facts().filter(f=>f.kind==='case').map(f=>f.id)).toEqual([withAsset.id]);
 });
 it('protects human profile edits and avoids choosing between inconsistent undated observations or multiple accounts',()=>{
  const data=(fan:string,tag:string)=>sheet('people','优质达人',['主页链接','粉丝数(w)','达人类型'],[row('one',3,id,profile,fan,tag)]);
  sync([data('0','阅读')]);let creator=identityResource(env.db,id);expect(creator.accounts[0].followers).toBe(0);
  sync([data('1.5w','户外')]);creator=identityResource(env.db,id);expect(creator.accounts[0].followers).toBe(15000);
  saveResource(env.db,{id,version:creator.version,displayName:creator.displayName,tags:['人工作业'],accounts:[{...creator.accounts[0],followers:77}],idempotencyKey:randomUUID()});
  sync([data('3.75','来源')]);expect(identityResource(env.db,id)).toMatchObject({tags:['人工作业'],accounts:[{followers:77}]});
  const second=saveResource(env.db,{displayName:'Synthetic multi',accounts:[{platform:'xiaohongshu',profileUrl:profile+'1'},{platform:'xiaohongshu',profileUrl:profile+'2'}],idempotencyKey:randomUUID()});
  sync([sheet('people','达人库',['合作平台','粉丝数(w)'],[row('a',2,second.id,'小红书','33')])]);
  expect(identityResource(env.db,second.id).accounts.map(a=>a.followers)).toEqual([null,null]);
 });
 it('reconciles stable supplier identities when an unkeyed source row changes, while leaving manually updated supplier details untouched',()=>{
  const org=(key:string,region:string)=>sheet('org','供应商库',['供应商','所在地','对接商务','对接商务微信号'],[row(key,2,null,'Synthetic Org',region,'Synthetic Person','fixture')]);
  sync([org('old-content','A')]);sync([org('new-content','B')]);expect(count('organizations')).toBe(1);expect(count('contacts')).toBe(1);
  const oid=env.db.prepare('SELECT id FROM organizations').pluck().get() as string;
  expect(getSupplier(env.db,{id:oid}).profile).toMatchObject({region:'B'});
  env.db.prepare("UPDATE organizations SET note='local',version=version+1 WHERE id=?").run(oid);
  sync([org('third','C')]);expect(getSupplier(env.db,{id:oid})).toMatchObject({note:'local',profile:{region:'B'}});
 });
});
