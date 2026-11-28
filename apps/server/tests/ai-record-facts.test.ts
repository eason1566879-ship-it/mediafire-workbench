import {afterEach,describe,expect,it} from 'vitest';
import {openDatabase,runMigrations,type Db} from '../src/db/connection.js';
import {applyFeishuWorkbook} from '../src/services/feishu-sync.js';
import {resolveRecordFacts,getRelatedSupplierColumns,type RecordFactsRequest} from '../src/services/ai-record-facts.js';
import {saveResource} from '../src/services/rd1-identity.js';
import {saveSupplier} from '../src/services/rd1-resources.js';
import type {LibraryDataset,LibraryQuery} from '../src/domain/library-contracts.js';

const opened:Db[]=[];
afterEach(()=>opened.splice(0).forEach(db=>db.close()));
function fixture(){
 const db=openDatabase(':memory:');runMigrations(db);opened.push(db);
 const sheet=(sheetId:string,title:string,index:number,rows:string[][])=>({sheetId,title,index,rows,rowCount:rows.length,columnCount:rows[0].length,hidden:false,revision:'1'});
 const profile='https://www.xiaohongshu.com/user/profile/synthetic_record_fact',name='是合成甲';
 db.prepare('UPDATE feishu_source SET url=?').run('https://team.feishu.cn/sheets/syntheticrecord?sheet=people');
 applyFeishuWorkbook(db,0,{spreadsheetToken:'syntheticrecord',title:'合成测试',revision:'1',sheets:[
  sheet('people','全部达人',0,[['达人昵称','主页链接'],[name,profile]]),
  sheet('deals','合作记录',1,[
   ['达人昵称','主页链接','合作项目\n（同钉钉立项名）','达人微信号/供应商','自定义活动名称'],
   [name,profile,'甲活动','合成机构','涂色日'],[name,profile,'乙活动','private_synthetic_handle','摄影日'],
   ['待关联','','丙活动','合成机构','其他日']]),
  sheet('suppliers','供应商',2,[['供应商','对接商务','对接商务微信号','所在地'],['合成机构','样例商务','sample_wechat_private','样例城市']]),
 ]});
 const id=db.prepare('SELECT id FROM creators WHERE display_name=?').pluck().get(name) as string;
 const read=(fields:string[],extra:Partial<RecordFactsRequest>={})=>resolveRecordFacts(db,{targetName:'合成甲',dataset:'cooperation',fields,context:{dataset:'creators'},...extra});
 return {db,id,read};
}
describe('read requested facts from records linked to a verified identity',()=>{
 it('joins only a unique supplier, labels the directory contact, never presents a mixed handle as a name',()=>{
  const {db,id,read}=fixture();
  const choices=getRelatedSupplierColumns(db);
  expect(choices.map(c=>c.key)).toContain('supplier:original:对接商务');
  expect(JSON.stringify(choices)).not.toMatch(/样例商务|sample_wechat_private/);
  for(const field of ['contactName','对接商务','supplier:original:对接商务']){
   const result=read(['original:合作项目\n（同钉钉立项名）',field]);
   expect(result.text).toMatch(/甲活动[^\n]+样例商务（合成机构）/);
   expect(result.text).toMatch(/乙活动[^\n]+未登记/);
   expect(result.text).not.toMatch(/private|丙活动/);
   expect(result).toMatchObject({replyKind:'answer',localFacts:{creatorId:id,dataset:'cooperation'}});
   expect(result).not.toHaveProperty('plan');expect(result).not.toHaveProperty('result');
  }
  const both=read(['projectName','organizationName','supplier:contactName']);
  expect(both.text).toMatch(/甲活动[^\n]+关联供应商：合成机构[^\n]+样例商务/);
  expect(both.text).toMatch(/乙活动[^\n]+关联供应商：未登记/);
  db.prepare("UPDATE resource_facts SET payload=json_set(payload,'$.contactName','当次经办') WHERE kind='cooperation' AND creator_id=?").run(id);
  const direct=read(['contactName']);
  expect(direct.text).toContain('当次经办');expect(direct.text).not.toContain('样例商务');
 });
 it('handles actual worksheet columns, different datasets and all pages without inventing values',()=>{
  const {db,id,read}=fixture();
  const add=db.prepare('INSERT INTO resource_facts(id,kind,creator_id,project_name,price_cents,title,payload,created_at,updated_at) VALUES(?,?,?,?,?,?,?,\'2026\',\'2026\')');
  for(let i=0;i<103;i++)add.run('sample'+i,'submission',id,'同个项目',i===102?0:null,'提报','{}');
  const full=read(['price','projectName'],{dataset:'submission',context:{dataset:'submission',page:3,pageSize:1}});
  expect(full.text).toContain('103 条提报记录');expect(full.text).toContain('102 条记录');expect(full.text).toContain('历史价格（元）：0');
  add.run('case-0','case',id,'项目丙',null,'样例案例','{}');
  expect(read(['title'],{dataset:'case'}).text).toContain('样例案例');
  expect(read(['自定义活动名称']).text).toContain('摄影日');
  expect(read(['不存在的列']).toolIssue).toBe('invalid_field');
  const partial=read(['自定义活动名称','不存在的列']);
  expect(partial.toolIssue).toBe('invalid_field');expect(partial.text).toContain('摄影日');
 });
 it('preserves manual filters, explicit empty rosters, sheet scopes and unlinked rows',()=>{
  const {id,read}=fixture();
  const c:LibraryQuery={dataset:'cooperation',filters:[{field:'original:自定义活动名称',op:'eq',value:'涂色日'}]};
  const narrowed=read(['supplier:original:所在地'],{context:c});
  expect(narrowed.text).toMatch(/1 条合作记录[^]*样例城市/);
  expect(read(['contactName'],{context:c,filters:[{field:'original:自定义活动名称',op:'eq',value:'摄影日'}]}).text).not.toContain('样例商务');
  expect(read(['contactName'],{context:{dataset:'creators',q:'不存在的词'}}).localFacts.creatorId).toBeUndefined();
  expect(read(['contactName'],{context:{dataset:'creators',creatorIds:[]},creatorId:id}).text).not.toContain('样例商务');
  expect(read(['contactName'],{context:{dataset:'feishu',feishuSheetId:'deals'}}).replyKind).toBe('clarification');
  expect(read(['contactName'],{targetName:'待关联'}).text).not.toContain('样例商务');
  expect(read(['contactName'],{targetName:'',creatorId:id}).text).toContain('样例商务');
 });
 it('asks which identity to read before looking up facts, and can disambiguate within a constrained roster',()=>{
  const {db,id,read}=fixture();
  saveResource(db,{displayName:'是合成甲',confirmDistinct:true,idempotencyKey:'different'});
  const ambiguous=read(['contactName']);
  expect(ambiguous.replyKind).toBe('clarification');expect(ambiguous.text).not.toContain('样例商务');expect(ambiguous.localFacts.creatorId).toBeUndefined();
  const chosen=read(['contactName'],{context:{dataset:'creators',creatorIds:[id]}});
  expect(chosen.text).toContain('样例商务');
  for(const dataset of ['case','review','submission'] as LibraryDataset[]){
   expect(read(['title'],{dataset,creatorId:id}).text).toMatch(/没有与这位达人关联/);
  }
 });
 it('reads a supplier identity and directory fields directly, retaining the permitted scope and exact institution',()=>{
  const {db,id,read}=fixture();
  saveSupplier(db,{name:'合成机构分站',profile:{region:'合成郊区'},idempotencyKey:'another-agency'});
  const supplier=(targetName:string,fields:string[],context:LibraryQuery={dataset:'creators'})=>read(fields,{dataset:'suppliers',targetName,context});
  const found=supplier('合成机构',['对接商务','original:所在地']);
  expect(found.text).toContain('样例商务');expect(found.text).toContain('样例城市');
  expect(found.localFacts.creatorId).toBeUndefined();expect(found.text).not.toContain('sample_wechat_private');
  expect(supplier('合成',['name']).replyKind).toBe('clarification');
  expect(supplier('合成机构分站',['profile:region']).text).toContain('合成郊区');
  expect(supplier('合成机构',['contactName'],{dataset:'creators',creatorIds:[id]}).text).not.toContain('样例商务');
  expect(supplier('合成机构',['contactName'],{dataset:'suppliers',q:'合成郊区'}).text).not.toContain('样例商务');
  expect(supplier('合成机构',['unknown']).toolIssue).toBe('invalid_field');
 });
});
