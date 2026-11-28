import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { freshTestDb } from './helpers.js';
import { createCreator } from '../src/services/creator-service.js';
import { createProject } from '../src/services/project-service.js';
import { addToProject, addDeliverable } from '../src/services/opportunity-service.js';
import * as commerce from '../src/services/rd1-commerce.js';
import type { QuoteInput, ConfirmationInput } from '../src/domain/rd1-contracts.js';
import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { saveRevision } from '../src/services/quote-service.js';
import { confirm as legacyConfirm } from '../src/services/confirmation-service.js';
import {createTagRun,executeTagRun,getTagHistory} from '../src/services/creator-tagging.js';
let env: ReturnType<typeof freshTestDb>;
beforeEach(() => { env = freshTestDb(); });
afterEach(() => env.cleanup());
function setup() {
  const {db}=env;
  const creator=createCreator(db,{displayName:'=测试达人',accounts:[{platform:'xiaohongshu',platformUserId:'000123',nickname:'测试账号'}]});
  const project=createProject(db,{name:'隔离测试项目'});
  const [{opportunity}]=addToProject(db,{projectId:project.id,creatorIds:[creator.id]});
  const ds=[addDeliverable(db,opportunity.id,{accountId:creator.accounts[0].id,contentType:'image_text',quantity:2}),addDeliverable(db,opportunity.id,{accountId:creator.accounts[0].id,contentType:'video',quantity:1})];
  const id='co_'+opportunity.id;
  const version=()=> (db.prepare('SELECT version FROM cooperations WHERE id=?').get(id) as {version:number}).version;
  const quote=(patch:Partial<QuoteInput>={})=>commerce.saveQuote(db,{cooperationId:id,providerName:'测试商务',pricingMode:'package',deliverableIds:ds.map(d=>d.id),packageAmountCents:480000,taxBasis:'inclusive',version:version(),idempotencyKey:randomUUID(),...patch});
  const basis=JSON.stringify({time:'2026-10-25T10:00:00+08:00',channel:'微信',summary:'同意当前范围和价格'});
  const input=(quoteId:string,patch:Partial<ConfirmationInput>={}):ConfirmationInput=>({cooperationId:id,quoteGroups:[{quoteId,deliverableIds:ds.map(d=>d.id),clientPriceCents:600000,clientTaxBasis:'inclusive',clientBasis:basis,creatorBasis:basis}],schedule:'双方明确同意2026年11月；无其他限制',version:version(),idempotencyKey:randomUUID(),...patch});
  const adopt=(quoteId:string)=>commerce.adoptQuote(db,id,{quoteId,version:version(),idempotencyKey:randomUUID()});
  return {db,id,ds,creator,project,version,quote,input,adopt,basis};
}
describe('RD1 commerce money, scope and immutable evidence',()=>{
  it('freezes the then-current AI version in a submission and preserves it after retagging',async()=>{
    const f=setup();f.db.prepare('UPDATE platform_accounts SET profile_url=? WHERE id=?').run('https://www.xiaohongshu.com/user/profile/tagtest',f.creator.accounts[0].id);
    async function tag(label:string,text:string){
      const r=createTagRun(f.db,{accountIds:[f.creator.accounts[0].id],consent:true,idempotencyKey:randomUUID()},new Date('2026-10-30T00:00:00Z'));
      await executeTagRun(f.db,r.id,{read:async()=>({complete:false,coverage:'合成证据',notes:[{id:'note',url:'https://www.xiaohongshu.com/explore/note',title:'测试',text,publishedAt:'2026-10-29',mediaType:'text_image'}]}),call:async()=>({tags:[label],reason:'合成测试',quote:text})});
    }
    await tag('留学教育','这篇笔记介绍了申请留学的材料和笔试流程。');const old=getTagHistory(f.db,f.creator.id)[0];
    const b=commerce.saveBatch(f.db,{projectId:f.project.id,items:[{cooperationId:f.id,deliverableIds:f.ds.map(d=>d.id),clientPriceCents:820000,clientTaxBasis:'inclusive'}],idempotencyKey:randomUUID()});commerce.lockBatch(f.db,b.id,{version:b.version,idempotencyKey:randomUUID()});
    await tag('跑步','我按训练计划跑了五公里，并记录了每公里的配速。');const row=f.db.prepare('SELECT snapshot FROM submission_items WHERE batch_id=?').get(b.id) as {snapshot:string};expect(JSON.parse(row.snapshot)).toMatchObject({aiTags:['留学教育'],aiTagVersionId:old.id,aiTaggedAt:old.createdAt});expect(getTagHistory(f.db,f.creator.id)[0].tags).toEqual(['跑步']);
  });
  it('requires a new quote when a migrated quote lacks verifiable historical scope',()=>{
    const f=setup(),q=f.quote();f.db.prepare('UPDATE quote_revisions SET provider_snapshot=? WHERE id=?').run(JSON.stringify({name:'旧报价方',source:'legacy'}),q.id);f.adopt(q.id);
    const result=commerce.validateConfirmation(f.db,f.input(q.id));expect(result.valid).toBe(false);expect(result.issues[0].message).toContain('新报价');
  });
  it('freezes rebate independently and exports it only when explicitly selected internally',()=>{
    const f=setup(),q=f.quote({rebate:0.125});f.adopt(q.id);const cf=commerce.confirm(f.db,f.input(q.id));
    expect(cf.snapshot.quoteGroups[0].provider.rebate).toBe(0.125);expect(cf.snapshot.purchaseTotalCents).toBe(480000);
    const request={projectId:f.project.id,kind:'internal' as const,privateColumns:['rebate'],idempotencyKey:randomUUID()};
    const inside=commerce.exportData(f.db,request);expect(inside.rows[0][inside.columns.indexOf('本次返点')]).toBe('12.5%');
    const regular=commerce.exportData(f.db,{...request,privateColumns:[],idempotencyKey:randomUUID()});expect(regular.columns).not.toContain('本次返点');
    const customer=commerce.exportData(f.db,{...request,kind:'final',idempotencyKey:randomUUID()});expect(customer.columns).not.toContain('本次返点');
    expect(()=>f.quote({rebate:-0.01})).toThrow();expect(()=>f.quote({rebate:NaN})).toThrow();
  });
  it('keeps mixed-tax procurement groups visible without duplicating the batch client total',()=>{
    const f=setup(),q1=f.quote({deliverableIds:[f.ds[0].id],packageAmountCents:260000,rebate:0});f.adopt(q1.id);
    const q2=f.quote({providerName:'另一提供方',deliverableIds:[f.ds[1].id],packageAmountCents:400000,taxBasis:'exclusive',rebate:0.15});f.adopt(q2.id);
    const b=commerce.saveBatch(f.db,{projectId:f.project.id,items:[{cooperationId:f.id,deliverableIds:f.ds.map(d=>d.id),clientPriceCents:820000,clientTaxBasis:'inclusive'}],idempotencyKey:randomUUID()});
    commerce.lockBatch(f.db,b.id,{version:b.version,idempotencyKey:randomUUID()});
    const e=commerce.exportData(f.db,{projectId:f.project.id,batchId:b.id,kind:'internal',privateColumns:['purchase','rebate'],idempotencyKey:randomUUID()});
    expect(e.rows).toHaveLength(1);expect(e.rows[0][5]).toBe(8200);expect(e.rows[0][e.columns.indexOf('采购价（元）')]).toBeNull();
    expect(e.rows[0][e.columns.indexOf('采购分组明细')]).toContain('2600');expect(e.rows[0][e.columns.indexOf('采购分组明细')]).toContain('4000');
    expect(e.rows[0][e.columns.indexOf('本次返点')]).toBe('第1组：0%；第2组：15%');
  });
  it('never allocates a package price to a partial batch scope',()=>{
    const f=setup(),q=f.quote({rebate:0.15});f.adopt(q.id);
    const b=commerce.saveBatch(f.db,{projectId:f.project.id,items:[{cooperationId:f.id,deliverableIds:[f.ds[0].id],clientPriceCents:320000,clientTaxBasis:'inclusive'}],idempotencyKey:randomUUID()});commerce.lockBatch(f.db,b.id,{version:b.version,idempotencyKey:randomUUID()});
    const e=commerce.exportData(f.db,{projectId:f.project.id,batchId:b.id,kind:'internal',privateColumns:['purchase'],idempotencyKey:randomUUID()});
    expect(e.rows).toHaveLength(1);expect(e.rows[0][5]).toBe(3200);expect(e.rows[0][e.columns.indexOf('采购价（元）')]).toBeNull();expect(e.rows[0][e.columns.indexOf('采购分组明细')]).toContain('需新报价');
  });
  it('freezes adopted procurement for internal batch export without exposing it to customers',()=>{
    const f=setup(),q=f.quote({rebate:0.15});f.adopt(q.id);
    const batch=commerce.saveBatch(f.db,{projectId:f.project.id,name:'内部采购核对',items:[{cooperationId:f.id,deliverableIds:f.ds.map(d=>d.id),clientPriceCents:600000,clientTaxBasis:'inclusive'}],idempotencyKey:randomUUID()});
    commerce.lockBatch(f.db,batch.id,{version:batch.version,idempotencyKey:randomUUID()});
    const newer=f.quote({packageAmountCents:900000});f.adopt(newer.id);
    const inside=commerce.exportData(f.db,{projectId:f.project.id,batchId:batch.id,kind:'internal',privateColumns:['purchase','provider'],idempotencyKey:randomUUID()});
    expect(inside.rows[0][inside.columns.indexOf('采购价（元）')]).toBe(4800);expect(inside.rows[0][inside.columns.indexOf('报价提供方')]).toBe(q.providerName);
    const outside=commerce.exportData(f.db,{projectId:f.project.id,batchId:batch.id,kind:'client',privateColumns:['purchase','provider'],idempotencyKey:randomUUID()});expect(outside.columns).not.toContain('采购价（元）');expect(commerce.listQuotes(f.db,f.id).find(x=>x.id===q.id)?.rebate).toBe(0.15);
    expect(()=>f.quote({rebate:1.2})).toThrow();
  });
  it('counts package once, requires explicit adoption and preserves immutable identity',()=>{
    const f=setup(); const q=f.quote();
    expect(commerce.validateConfirmation(f.db,f.input(q.id)).valid).toBe(false);
    f.adopt(q.id); const result=commerce.confirm(f.db,f.input(q.id));
    expect(result.snapshot.purchaseTotalCents).toBe(480000);
    expect(result.snapshot.clientTotalCents).toBe(600000);
    f.db.prepare('UPDATE creators SET display_name=? WHERE id=?').run('新名字',f.creator.id);
    expect(commerce.listConfirmations(f.db,f.id)[0].snapshot.creatorDisplayName).toBe('=测试达人');
    expect(()=>commerce.confirm(f.db,f.input(q.id))).toThrow();
  });
  it('rejects partial package, blank schedule, invalid evidence, missing prices and unsafe arithmetic',()=>{
    const f=setup();const q=f.quote();f.adopt(q.id);
    const base=f.input(q.id);
    expect(commerce.validateConfirmation(f.db,{...base,schedule:''}).valid).toBe(false);
    expect(commerce.validateConfirmation(f.db,{...base,quoteGroups:[{...base.quoteGroups[0],deliverableIds:[f.ds[0].id]}]}).valid).toBe(false);
    expect(commerce.validateConfirmation(f.db,{...base,quoteGroups:[{...base.quoteGroups[0],clientBasis:'同意'}]}).valid).toBe(false);
    expect(()=>f.quote({packageAmountCents:0})).toThrow();
    expect(()=>f.quote({packageAmountCents:Number.MAX_SAFE_INTEGER+1})).toThrow();
    expect(()=>f.quote({pricingMode:'itemized',lines:[{deliverableId:f.ds[0].id,quantity:2,unitPriceCents:130000}]})).toThrow();
  });
  it('allows nonoverlapping supplier groups and removes revoked confirmation from final export',()=>{
    const f=setup();const q1=f.quote({pricingMode:'itemized',deliverableIds:[f.ds[0].id],lines:[{deliverableId:f.ds[0].id,quantity:2,unitPriceCents:130000}]});f.adopt(q1.id);
    const q2=f.quote({providerName:'另一商务',deliverableIds:[f.ds[1].id],packageAmountCents:400000});f.adopt(q2.id);
    const input=f.input(q1.id,{quoteGroups:[{quoteId:q1.id,deliverableIds:[f.ds[0].id],clientPriceCents:320000,clientTaxBasis:'inclusive',clientBasis:f.basis,creatorBasis:f.basis},{quoteId:q2.id,deliverableIds:[f.ds[1].id],clientPriceCents:500000,clientTaxBasis:'inclusive',clientBasis:f.basis,creatorBasis:f.basis}]});
    const c=commerce.confirm(f.db,input);
    expect(c.snapshot.purchaseTotalCents).toBe(660000);expect(c.snapshot.clientTotalCents).toBe(820000);
    expect(()=>commerce.revokeConfirmation(f.db,c.id,{reason:'',version:f.version(),idempotencyKey:randomUUID()})).toThrow();
    commerce.revokeConfirmation(f.db,c.id,{reason:'客户调整范围',version:f.version(),idempotencyKey:randomUUID()});
    expect(commerce.listConfirmations(f.db,f.id)[0].status).toBe('revoked');
    expect(commerce.exportData(f.db,{projectId:f.project.id,kind:'final',idempotencyKey:randomUUID()}).rows).toHaveLength(0);
  });
  it('locks client snapshot on export without marking sent; feedback and clone remain scoped',()=>{
    const f=setup();const b=commerce.saveBatch(f.db,{projectId:f.project.id,name:'第一轮',items:[{cooperationId:f.id,deliverableIds:f.ds.map(d=>d.id),clientPriceCents:600000,clientTaxBasis:'inclusive'}],idempotencyKey:randomUUID()});
    commerce.lockBatch(f.db,b.id,{version:b.version,idempotencyKey:randomUUID()});
    const output=commerce.exportData(f.db,{projectId:f.project.id,batchId:b.id,kind:'client',privateColumns:['purchase'],idempotencyKey:randomUUID()});
    expect(output.csv).toContain("'=测试达人");expect(output.csv).not.toContain('采购');
    expect(commerce.listBatches(f.db,f.project.id)[0].status).toBe('locked');
    f.db.prepare('UPDATE creators SET display_name=? WHERE id=?').run('新名字',f.creator.id);
    expect(commerce.exportData(f.db,{projectId:f.project.id,batchId:b.id,kind:'client',idempotencyKey:randomUUID()}).csv).toBe(output.csv);
    expect(()=>commerce.recordFeedback(f.db,b.id,{version:b.version+2,itemId:b.items[0].id,perDeliverable:{alien:{feedback:'approved'}},idempotencyKey:randomUUID()})).toThrow();
    commerce.markSubmitted(f.db,b.id,{version:b.version+1,idempotencyKey:randomUUID()});
    commerce.recordFeedback(f.db,b.id,{version:b.version+2,itemId:b.items[0].id,perDeliverable:{[f.ds[0].id]:{feedback:'approved'},[f.ds[1].id]:{feedback:'rejected'}},idempotencyKey:randomUUID()});
    const clone=commerce.cloneBatch(f.db,b.id,{idempotencyKey:randomUUID()});expect(clone.status).toBe('draft');expect(clone.items[0].feedback).toBe('pending');
  });
  it('rejects expired quotes, cross-cooperation scopes and reused request keys with different data',()=>{
    const f=setup();const q=f.quote({validUntil:'2020-01-01'});expect(()=>f.adopt(q.id)).toThrow();
    const key=randomUUID();const input:QuoteInput={cooperationId:f.id,providerName:'提供方',pricingMode:'package',deliverableIds:[f.ds[0].id],packageAmountCents:10,taxBasis:'inclusive',version:f.version(),idempotencyKey:key};
    const saved=commerce.saveQuote(f.db,input);expect(commerce.saveQuote(f.db,input).id).toBe(saved.id);
    expect(()=>commerce.saveQuote(f.db,{...input,packageAmountCents:20})).toThrow();
    expect(()=>f.quote({deliverableIds:['missing']})).toThrow();
    f.db.prepare('UPDATE projects SET status=\'archived\' WHERE id=?').run(f.project.id);
    expect(()=>f.quote()).toThrow();
  });
  it('refuses stale submission approval after changing price or important conditions',()=>{
    const f=setup();const q=f.quote();f.adopt(q.id);
    const b=commerce.saveBatch(f.db,{projectId:f.project.id,items:[{cooperationId:f.id,deliverableIds:f.ds.map(d=>d.id),clientPriceCents:600000,clientTaxBasis:'inclusive'}],idempotencyKey:randomUUID()});
    commerce.lockBatch(f.db,b.id,{version:b.version,idempotencyKey:randomUUID()});commerce.markSubmitted(f.db,b.id,{version:b.version+1,idempotencyKey:randomUUID()});
    commerce.recordFeedback(f.db,b.id,{version:b.version+2,itemId:b.items[0].id,perDeliverable:Object.fromEntries(f.ds.map(d=>[d.id,{feedback:'approved'}])),idempotencyKey:randomUUID()});
    const input=f.input(q.id);input.quoteGroups[0].clientBasis=JSON.stringify({time:'2026-10-25',channel:'邮件',summary:'本批通过',batchId:b.id,itemId:b.items[0].id});
    expect(commerce.validateConfirmation(f.db,input).valid).toBe(true);
    input.quoteGroups[0].clientPriceCents=650000;expect(commerce.validateConfirmation(f.db,input).valid).toBe(false);
    input.quoteGroups[0].clientPriceCents=600000;f.db.prepare('UPDATE deliverables SET conditions=? WHERE id=?').run('增加授权',f.ds[0].id);
    expect(commerce.validateConfirmation(f.db,input).valid).toBe(false);
  });
  it('does not show mixed tax groups as one misleading total',()=>{
    const f=setup();const q1=f.quote({deliverableIds:[f.ds[0].id],packageAmountCents:260000});f.adopt(q1.id);
    const q2=f.quote({deliverableIds:[f.ds[1].id],packageAmountCents:400000,taxBasis:'exclusive'});f.adopt(q2.id);
    const input=f.input(q1.id,{quoteGroups:[{quoteId:q1.id,deliverableIds:[f.ds[0].id],clientPriceCents:320000,clientTaxBasis:'inclusive',clientBasis:f.basis,creatorBasis:f.basis},{quoteId:q2.id,deliverableIds:[f.ds[1].id],clientPriceCents:500000,clientTaxBasis:'exclusive',clientBasis:f.basis,creatorBasis:f.basis}]});
    const c=commerce.confirm(f.db,input);expect(c.snapshot.purchaseTotalCents).toBeNull();expect(c.snapshot.clientTotalCents).toBeNull();
  });
  it('writes numeric money and explicit text identifiers to a real XLSX workbook',async()=>{
    const f=setup();const q=f.quote();f.adopt(q.id);commerce.confirm(f.db,f.input(q.id));
    const data=commerce.exportData(f.db,{projectId:f.project.id,kind:'final',idempotencyKey:randomUUID()});
    const buffer=await commerce.exportWorkbook(data);const wb=new ExcelJS.Workbook();await wb.xlsx.load(buffer as never);const sheet=wb.worksheets[0];
    expect(sheet.getCell('D2').value).toBe('000123 / 000123');expect(sheet.getCell('D2').numFmt).toBe('@');expect(sheet.getCell('F2').value).toBe(6000);expect(sheet.getCell('A2').value).toBe("'=测试达人");
  });
  it('rejects unversioned cooperation mutations and rolls back a bad batch completely',()=>{
    const f=setup();expect(()=>f.quote({version:undefined as unknown as number})).toThrow();
    expect(()=>commerce.saveBatch(f.db,{projectId:f.project.id,items:[{cooperationId:f.id,deliverableIds:[f.ds[0].id],clientPriceCents:100,clientTaxBasis:'inclusive'},{cooperationId:f.id,deliverableIds:['missing'],clientPriceCents:100,clientTaxBasis:'inclusive'}],idempotencyKey:randomUUID()})).toThrow();
    expect(commerce.listBatches(f.db,f.project.id)).toHaveLength(0);
  });
  it('prevents stale batch drafts from overwriting another edit',()=>{
    const f=setup();const input={projectId:f.project.id,name:'第一稿',items:[{cooperationId:f.id,deliverableIds:[f.ds[0].id],clientPriceCents:100,clientTaxBasis:'inclusive' as const}],idempotencyKey:randomUUID()};
    const first=commerce.saveBatch(f.db,input);
    commerce.saveBatch(f.db,{...input,batchId:first.id,version:first.version,name:'更新稿',idempotencyKey:randomUUID()});
    expect(()=>commerce.saveBatch(f.db,{...input,batchId:first.id,version:first.version,name:'过期修改',idempotencyKey:randomUUID()})).toThrow();
    expect(commerce.listBatches(f.db,f.project.id)[0].name).toBe('更新稿');
  });
  it('keeps legacy confirmation snapshots visible in final exports without inventing account data',()=>{
    const f=setup();const opportunityId=f.id.slice(3);const q=saveRevision(f.db,{opportunityId,providerName:'旧报价方',pricingMode:'package',deliverableIds:f.ds.map(d=>d.id),packageAmountCents:480000,taxBasis:'inclusive'});
    legacyConfirm(f.db,{opportunityId,deliverableIds:f.ds.map(d=>d.id),selectedQuoteId:q.id,clientPriceCents:600000,clientBasis:'历史客户依据',creatorBasis:'历史商务依据'});
    const data=commerce.exportData(f.db,{projectId:f.project.id,kind:'final',idempotencyKey:randomUUID()});expect(data.rows).toHaveLength(1);expect(data.rows[0][5]).toBe(6000);expect(data.rows[0][0]).toBe("'=测试达人");
  });
  it('invalidates old quote after changing intended schedule',()=>{
    const f=setup();const q=f.quote();f.adopt(q.id);f.db.prepare('UPDATE deliverables SET intended_schedule=? WHERE id=?').run('双方改期至明年',f.ds[0].id);
    expect(commerce.validateConfirmation(f.db,f.input(q.id)).valid).toBe(false);
  });
  it.each(['', '   ', null])('accepts a late quote with blank purchase conditions (%j) for the original approval', (stored) => {
    const f = setup();
    let batch = commerce.saveBatch(f.db, {projectId:f.project.id, items:[{cooperationId:f.id, deliverableIds:f.ds.map(d=>d.id), clientPriceCents:600000, clientTaxBasis:'inclusive'}], idempotencyKey:randomUUID()});
    batch = commerce.lockBatch(f.db, batch.id, {version:batch.version, idempotencyKey:randomUUID()});
    batch = commerce.markSubmitted(f.db, batch.id, {version:batch.version, idempotencyKey:randomUUID()});
    const item = batch.items[0];
    commerce.recordFeedback(f.db, batch.id, {itemId:item.id, perDeliverable:Object.fromEntries(f.ds.map(d=>[d.id,{feedback:'approved'}])), version:batch.version, idempotencyKey:randomUUID()});
    const q = f.quote({conditions:' '});
    f.db.prepare('UPDATE quote_revisions SET conditions=? WHERE id=?').run(stored, q.id);
    f.adopt(q.id);
    const input = f.input(q.id);
    input.quoteGroups[0].clientBasis = JSON.stringify({...JSON.parse(f.basis), batchId:batch.id, itemId:item.id});
    expect(commerce.validateConfirmation(f.db, input).valid).toBe(true);
    expect(commerce.confirm(f.db, input).snapshot.quoteGroups[0].clientBasis.batchId).toBe(batch.id);
  });

  it('requires new client consent when a replacement quote adds important conditions',()=>{
    const f=setup();const q=f.quote();f.adopt(q.id);
    let b=commerce.saveBatch(f.db,{projectId:f.project.id,items:[{cooperationId:f.id,deliverableIds:f.ds.map(d=>d.id),clientPriceCents:600000,clientTaxBasis:'inclusive'}],idempotencyKey:randomUUID()});
    b=commerce.lockBatch(f.db,b.id,{version:b.version,idempotencyKey:randomUUID()});b=commerce.markSubmitted(f.db,b.id,{version:b.version,idempotencyKey:randomUUID()});
    b=commerce.recordFeedback(f.db,b.id,{version:b.version,itemId:b.items[0].id,perDeliverable:Object.fromEntries(f.ds.map(d=>[d.id,{feedback:'approved'}])),idempotencyKey:randomUUID()});
    const newQuote=f.quote({conditions:'增加三个月广告授权'});f.adopt(newQuote.id);const input=f.input(newQuote.id);input.quoteGroups[0].clientBasis=JSON.stringify({time:'2026-10-25',channel:'邮件',summary:'采用旧提报反馈',batchId:b.id,itemId:b.items[0].id});
    input.quoteGroups[0].clientPriceCents=610000;
    input.quoteGroups[0].clientTaxBasis='exclusive';
    input.terms='延长置顶期限';
    const result=commerce.validateConfirmation(f.db,input);
    expect(result.valid).toBe(false);
    const message=result.issues[0].message;
    expect(message).toContain('对客价格：提报时「6000.00 元」，当前「6100.00 元」');
    expect(message).toContain('对客税口径：提报时「含税」，当前「未税」');
    expect(message).toContain('报价条件：提报时「无」，当前「增加三个月广告授权」');
    expect(message).toContain('本次补充限制：提报时「无」，当前「延长置顶期限」');
    expect(()=>commerce.confirm(f.db,input)).toThrow('请记录新的客户同意依据');

    input.quoteGroups[0].clientBasis=JSON.stringify({...JSON.parse(f.basis),batchId:b.id,itemId:'other-item'});
    const mismatch=commerce.validateConfirmation(f.db,input).issues[0].message;
    expect(mismatch).toContain('与本次合作、范围或客户反馈不一致');
    expect(mismatch).not.toContain('6000');
    expect(mismatch).not.toContain('广告授权');
  });
  it('returns all missing confirmation evidence together with locatable fields',()=>{
    const f=setup();const q=f.quote();f.adopt(q.id);const input=f.input(q.id,{schedule:''});input.quoteGroups[0].clientBasis='';input.quoteGroups[0].creatorBasis='';input.quoteGroups[0].clientTaxBasis='unknown';
    const validation=commerce.validateConfirmation(f.db,input);expect(validation.valid).toBe(false);expect(validation.issues.length).toBeGreaterThanOrEqual(4);expect(validation.issues.some(i=>i.field==='schedule')).toBe(true);
  });
  it('includes private contacts only on explicitly selected internal exports and freezes the old provider',()=>{
    const f=setup();const at='2026-10-25T00:00:00Z';f.db.prepare('INSERT INTO organizations(id,name,created_at,updated_at) VALUES(?,?,?,?)').run('test-org','旧机构',at,at);f.db.prepare('INSERT INTO contacts(id,name,wechat,organization_id,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('test-contact','旧商务','private-test-channel','test-org',at,at);
    const q=f.quote({providerOrgId:'test-org',providerContactId:'test-contact'});f.adopt(q.id);commerce.confirm(f.db,f.input(q.id));
    f.db.prepare('UPDATE contacts SET name=?,wechat=? WHERE id=?').run('新商务','new-channel','test-contact');
    const regular=commerce.exportData(f.db,{projectId:f.project.id,kind:'internal',idempotencyKey:randomUUID()});expect(regular.csv).not.toContain('private-test-channel');
    const internal=commerce.exportData(f.db,{projectId:f.project.id,kind:'internal',privateColumns:['contacts','purchase'],idempotencyKey:randomUUID()});expect(internal.csv).toContain('private-test-channel');expect(internal.csv).not.toContain('new-channel');
    const client=commerce.exportData(f.db,{projectId:f.project.id,kind:'final',privateColumns:['contacts','purchase'],idempotencyKey:randomUUID()});expect(client.csv).not.toContain('private-test-channel');expect(client.columns).not.toContain('采购价（元）');
  });
  it('exports the frozen profile links, schedule and public scope conditions',()=>{
    const f=setup();f.db.prepare('UPDATE platform_accounts SET profile_url=? WHERE id=?').run('https://example.test/original',f.creator.accounts[0].id);f.db.prepare('UPDATE deliverables SET conditions=?,intended_schedule=? WHERE id=?').run('授权一个月','11月下旬',f.ds[0].id);
    const q=f.quote({conditions:'作品仅限品牌自有账号使用'});f.adopt(q.id);commerce.confirm(f.db,f.input(q.id));f.db.prepare('UPDATE platform_accounts SET profile_url=? WHERE id=?').run('https://example.test/changed',f.creator.accounts[0].id);
    const e=commerce.exportData(f.db,{projectId:f.project.id,kind:'final',idempotencyKey:randomUUID()});expect(e.csv).toContain('https://example.test/original');expect(e.csv).not.toContain('https://example.test/changed');expect(e.csv).toContain('授权一个月');expect(e.csv).toContain('作品仅限品牌自有账号使用');
  });
});
