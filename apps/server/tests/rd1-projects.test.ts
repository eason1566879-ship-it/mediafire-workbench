import { describe, it, expect } from 'vitest';
import { freshTestDb } from './helpers.js';
import { createCreator } from '../src/services/creator-service.js';
import * as projects from '../src/services/rd1-projects.js';
import { saveQuote } from '../src/services/rd1-commerce.js';
import { saveFact } from '../src/services/rd1-resources.js';
import { mergeResources, previewResourceMerge } from '../src/services/rd1-merge.js';

function fixture() {
  const ctx = freshTestDb();
  const creator = createCreator(ctx.db, { displayName: '测试达人' });
  const p = projects.createProject(ctx.db, { name: '测试项目', idempotencyKey: 'project' });
  const added = projects.addCandidates(ctx.db, p.id, { creatorIds: [creator.id], idempotencyKey: 'add' });
  return { ...ctx, creator, p, c: added[0] };
}
describe('RD1 projects / atomic followup', () => {
  it('uses live linked source rows and never assigns ambiguous history to an occurrence',()=>{
    const {db,c,creator,cleanup}=fixture();
    try {
      db.prepare("INSERT INTO platform_accounts(id,creator_id,platform,nickname,created_at,updated_at) VALUES('acct',?,'xiaohongshu','合成账号','now','now')").run(creator.id);
      db.prepare("UPDATE feishu_source SET workbook_key='fixture' WHERE id=1").run();
      db.prepare("INSERT INTO feishu_sheets VALUES('sheet','合作记录',1,0,'cooperation',?)").run(JSON.stringify(['合作价格（裸价）']));
      const row=(key:string,name:string,priceCents:number)=>{
        const fact=saveFact(db,{idempotencyKey:key,kind:'cooperation',creatorId:creator.id,accountId:'acct',
          projectName:name,title:name,priceCents,payload:{contentType:'图文'},sources:[{note:'合成数据'}]});
        db.prepare("INSERT INTO feishu_rows(row_key,row_no,values_json,creator_id,sheet_id) VALUES(?,2,?,?,'sheet')").run(key,JSON.stringify([String(priceCents/100)]),creator.id);
        db.prepare("INSERT INTO feishu_business_links VALUES('fixture','sheet',?,'cooperation',?,?,'hash')").run(key,fact.id,fact.version);
        return fact.id;
      };
      const past=row('past','测试项目去年',30000), exact=row('exact','测试项目',0);
      const detail=()=>projects.getCooperationDetail(db,c.id);
      expect(detail().sourceContext).toMatchObject({suggestedId:exact,matches:[{id:exact,priceCents:0}],recent:[{id:past,priceCents:30000}]});
      db.prepare("UPDATE feishu_sheets SET headers_json=? WHERE sheet_id='sheet'").run(JSON.stringify(['提报价格（裸价）']));
      expect(detail().sourceContext.matches[0].priceCents).toBeNull();
      db.prepare("UPDATE feishu_sheets SET headers_json=? WHERE sheet_id='sheet'").run(JSON.stringify(['合作价格（裸价）','提报价格（裸价）']));
      db.prepare("UPDATE feishu_rows SET values_json=? WHERE row_key='past'").run(JSON.stringify(['300','200']));
      db.prepare("UPDATE resource_facts SET kind='submission' WHERE id=?").run(past);
      db.prepare("UPDATE feishu_business_links SET slot='submission' WHERE entity_id=?").run(past);
      expect(detail().sourceContext.recent[0]).toMatchObject({kind:'submission',priceCents:20000});
      expect(detail().deliverables).toEqual([]);
      expect(detail().progressLabel).toBe('已加入项目');
      projects.recordFollowup(db,c.id,{idempotencyKey:'follow',version:c.version,summary:'确认需求',actionDecision:'keep'});
      expect(detail().progressLabel).toBe('已记录跟进');
      expect(db.prepare('SELECT communication_status FROM cooperations WHERE id=?').pluck().get(c.id)).toBe('in_progress');
      db.prepare("UPDATE cooperations SET communication_status='to_contact' WHERE id=?").run(c.id);
      expect(detail().communicationStatus).toBe('in_progress');
      expect(projects.listCooperations(db,c.projectId)[0].communicationStatus).toBe('in_progress');
      projects.updateCooperation(db,c.id,{idempotencyKey:'correct',version:detail().version,communicationStatus:'to_contact'});
      expect(detail().communicationStatus).toBe('to_contact');
      projects.recordFollowup(db,c.id,{idempotencyKey:'add-note',version:detail().version,summary:'追加摘要',actionDecision:'keep'});
      expect(detail().communicationStatus).toBe('to_contact');
      const target=createCreator(db,{displayName:'合成主档案'});
      const pair={sourceId:creator.id,targetId:target.id};
      const preview=previewResourceMerge(db,pair);
      mergeResources(db,{...pair,sourceVersion:preview.sourceVersion,targetVersion:preview.targetVersion,
        previewHash:preview.previewHash,fieldChoices:Object.fromEntries(preview.fields.map(f=>[f.field,'target' as const])),
        idempotencyKey:'merge-sources'},()=>({id:'isolated-test-backup'}));
      expect(detail()).toMatchObject({creatorId:target.id,sourceContext:{suggestedId:exact,matches:[{id:exact,accountId:'acct',priceCents:0}]}});
      projects.createCooperation(db,c.opportunityId,{idempotencyKey:'repeat'});
      expect(detail().sourceContext.suggestedId).toBeNull();
      db.prepare("DELETE FROM feishu_rows WHERE row_key='exact'").run();
      expect(detail().sourceContext.matches).toEqual([]);
    } finally {cleanup();}
  });
  it('returns and replays the original new/existing counts and rolls back invalid selections', () => {
    const {db, cleanup, p, creator} = fixture();
    try {
      const second = createCreator(db, {displayName: '另一位测试达人'});
      const input = {creatorIds: [creator.id, second.id, second.id], idempotencyKey: 'receipt'};
      expect(() => projects.addCandidateReceipt(db, p.id, {creatorIds: [second.id, 'missing'], idempotencyKey: 'invalid'})).toThrow();
      expect(projects.getProject(db, p.id).candidateCount).toBe(1);
      const receipt = projects.addCandidateReceipt(db, p.id, input);
      expect(receipt).toEqual({creatorIds: [creator.id, second.id], addedCount: 1, existingCount: 1});
      expect(projects.addCandidateReceipt(db, p.id, input)).toEqual(receipt);
      expect(projects.getProject(db, p.id).candidateCount).toBe(2);
      expect(projects.addCandidateReceipt(db, p.id, {...input, idempotencyKey: 'again-receipt'}).addedCount).toBe(0);
    } finally { cleanup(); }
  });
  it('uses the project confirmation existence rule for drilldown, deduplicates people and excludes revoked facts',()=>{
    const {db,cleanup,p,c}=fixture();try{
      const second=projects.createCooperation(db,c.opportunityId,{title:'第二次',idempotencyKey:'second'});
      const insert=db.prepare("INSERT INTO confirmations(id,opportunity_id,cooperation_id,selected_quote_id,status,created_at) VALUES(?,?,?,NULL,'confirmed','2026-10-29T00:00:00Z')");
      insert.run('cf-one',c.opportunityId,c.id);insert.run('cf-two',c.opportunityId,second.id);
      expect(projects.getProject(db,p.id).confirmedCreatorCount).toBe(1);
      expect(projects.listCooperations(db,p.id).map(c=>c.workSummary.hasConfirmation)).toEqual([true,true]);
      db.prepare("UPDATE confirmations SET status='revoked' WHERE id='cf-one'").run();
      expect(projects.listCooperations(db,p.id).map(c=>c.workSummary.hasConfirmation)).toEqual([false,true]);
      db.prepare("UPDATE confirmations SET status='revoked'").run();
      expect(projects.getProject(db,p.id).confirmedCreatorCount).toBe(0);
      expect(projects.listCooperations(db,p.id).every(c=>!c.workSummary.hasConfirmation)).toBe(true);
    }finally{cleanup();}
  });
  it('paginates a workbench bucket in SQL while retaining complete independent counts',()=>{
    const {db,cleanup,c}=fixture();try{
      const insert=db.prepare("INSERT INTO cooperations(id,opportunity_id,sequence,title,communication_status,version,created_at,updated_at) VALUES(?,?,?,'额外合作','to_contact',1,datetime('now'),datetime('now'))");
      db.transaction(()=>{for(let i=2;i<=125;i++)insert.run(`page-${String(i).padStart(3,'0')}`,c.opportunityId,i);})();
      const first=projects.getWorkbench(db,'2026-10-25',{bucket:'unscheduled',page:1,pageSize:30});
      const second=projects.getWorkbench(db,'2026-10-25',{bucket:'unscheduled',page:2,pageSize:30});
      expect(first.counts).toEqual({overdue:0,today:0,upcoming:0,unscheduled:125});
      expect(first.unscheduled).toHaveLength(30);expect(second.unscheduled).toHaveLength(30);
      expect(second.unscheduled.some(row=>first.unscheduled.some(other=>other.id===row.id))).toBe(false);
      expect(projects.getWorkbench(db,'2026-10-25',{bucket:'unscheduled',page:5,pageSize:30}).unscheduled).toHaveLength(5);
      expect(first.overdue).toEqual([]);expect(()=>projects.getWorkbench(db,'2026-10-25',{bucket:'invalid'})).toThrow();
    }finally{cleanup();}
  });
  it('keeps parallel cooperation targets, sequence and independent actions', () => {
    const { db, cleanup, p, c, creator } = fixture();
    try {
      const second = projects.createCooperation(db, c.opportunityId, { title: '第二轮独立合作', idempotencyKey: 'second' });
      expect(second.sequence).toBe(2);
      expect(projects.addCandidates(db, p.id, { creatorIds: [creator.id], idempotencyKey: 'again' })).toHaveLength(2);
      projects.recordFollowup(db, c.id, { summary: '第一轮沟通', actionDecision: 'replace', nextAction: { text: '问图文档期', dueAt: '2026-10-24' }, version: c.version, idempotencyKey: 'f1' });
      projects.recordFollowup(db, second.id, { summary: '第二轮沟通', actionDecision: 'replace', nextAction: { text: '问视频报价', dueAt: '2026-10-25' }, version: second.version, idempotencyKey: 'f2' });
      expect(projects.getCooperation(db, c.id).nextAction?.text).toBe('问图文档期');
      expect(projects.getCooperation(db, second.id).nextAction?.text).toBe('问视频报价');
      const w = projects.getWorkbench(db, '2026-10-25');
      expect(w.overdue.map(r => r.id)).toEqual([c.id]);
      expect(w.today.map(r => r.id)).toEqual([second.id]);
    } finally { cleanup(); }
  });
  it('keeps, replaces, completes and cancels exactly one action; retries do not duplicate', () => {
    const { db, cleanup, c } = fixture();
    try {
      const input = { summary: '已联系', actionDecision: 'replace' as const, nextAction: { text: '待回复' }, version: c.version, idempotencyKey: 'follow' };
      const first = projects.recordFollowup(db, c.id, input);
      expect(projects.recordFollowup(db, c.id, input)).toEqual(first);
      expect(() => projects.recordFollowup(db, c.id, { ...input, summary: '不同内容' })).toThrow();
      expect(projects.listFollowups(db, c.id)).toHaveLength(1);
      expect(() => projects.recordFollowup(db, c.id, { ...input, idempotencyKey: 'stale' })).toThrow(/版本|更新/);
      let current = projects.getCooperation(db, c.id);
      const actionId = current.nextAction!.id;
      projects.recordFollowup(db, c.id, { summary: '补充记录', actionDecision: 'keep', version: current.version, idempotencyKey: 'keep' });
      current = projects.getCooperation(db, c.id);
      expect(current.nextAction!.id).toBe(actionId);
      projects.recordFollowup(db, c.id, { summary: '改到明天', actionDecision: 'replace', nextAction: { text: '再次确认', dueAt: '2026-10-26' }, version: current.version, idempotencyKey: 'replace' });
      current = projects.getCooperation(db, c.id);
      expect(current.nextAction!.id).toBe(actionId);
      projects.recordFollowup(db, c.id, { summary: '已完成询价', actionDecision: 'complete', nextAction: { text: '整理提报' }, version: current.version, idempotencyKey: 'complete' });
      current = projects.getCooperation(db, c.id);
      expect(current.nextAction!.id).not.toBe(actionId);
      expect(db.prepare('SELECT status FROM next_actions WHERE id=?').get(actionId)).toEqual({ status: 'done' });
      projects.recordFollowup(db, c.id, { summary: '本轮暂停', actionDecision: 'cancel', version: current.version, idempotencyKey: 'cancel' });
      expect(projects.getCooperation(db, c.id).nextAction).toBeNull();
      expect(projects.getWorkbench(db).unscheduled.map(r => r.id)).toContain(c.id);
    } finally { cleanup(); }
  });
  it('rolls back communication and actions when a transaction write fails', () => {
    const { db, cleanup, c } = fixture();
    try {
      db.exec("CREATE TEMP TRIGGER fail_action BEFORE INSERT ON next_actions BEGIN SELECT RAISE(ABORT,'injected failure'); END");
      expect(() => projects.recordFollowup(db, c.id, { summary: '不能半写', actionDecision: 'replace', nextAction: { text: '下一步' }, version: c.version, idempotencyKey: 'fail' })).toThrow();
      expect(projects.listFollowups(db, c.id)).toHaveLength(0);
      expect(projects.getCooperation(db, c.id).version).toBe(c.version);
    } finally { cleanup(); }
  });
  it('requires explicit pending-action handling before archive and restores without resurrecting cancelled tasks', () => {
    const { db, cleanup, p, c } = fixture();
    try {
      projects.recordFollowup(db, c.id, { summary: '有待办', actionDecision: 'replace', nextAction: { text: '跟进' }, version: c.version, idempotencyKey: 'follow' });
      const version=projects.getProject(db,p.id).version;
      expect(() => projects.archiveProject(db, p.id, { cancelPending: false, version, idempotencyKey: 'archive-fail' })).toThrow(/待办/);
      projects.archiveProject(db, p.id, { cancelPending: true, version, idempotencyKey: 'archive' });
      const current = projects.getCooperation(db, c.id);
      expect(current.archived).toBe(true);
      expect(() => projects.recordFollowup(db, c.id, { summary: '不能写', actionDecision: 'keep', version: current.version, idempotencyKey: 'archived-write' })).toThrow(/归档/);
      expect(projects.getWorkbench(db).unscheduled).toHaveLength(0);
      projects.restoreProject(db, p.id, { version:projects.getProject(db,p.id).version,idempotencyKey: 'restore' });
      expect(projects.getCooperation(db, c.id).nextAction).toBeNull();
      expect(projects.listFollowups(db, c.id)).toHaveLength(1);
    } finally { cleanup(); }
  });
  it('rejects cross-creator accounts, invalid dates and blank summaries without writes', () => {
    const { db, cleanup, c } = fixture();
    try {
      expect(() => projects.recordFollowup(db, c.id, { summary: ' ', actionDecision: 'keep', version: 1, idempotencyKey: 'bad' })).toThrow();
      expect(() => projects.recordFollowup(db, c.id, { summary: 'bad date', actionDecision: 'replace', nextAction: { text: 'x', dueAt: '2026-02-30' }, version: 1, idempotencyKey: 'bad-date' })).toThrow();
      expect(() => projects.addDeliverable(db, c.id, { contentType: 'video', quantity: 1, accountId: 'other-account', version: 1, idempotencyKey: 'bad-account' })).toThrow();
      expect(projects.listFollowups(db, c.id)).toHaveLength(0);
    } finally { cleanup(); }
  });
  it('requires a version and saves quote draft, communication and action in one transaction', () => {
    const { db, cleanup, c } = fixture();
    try {
      expect(() => projects.recordFollowup(db,c.id,{summary:'绕过版本',actionDecision:'keep',idempotencyKey:'no-version'} as any)).toThrow(/版本/);
      const d=projects.addDeliverable(db,c.id,{contentType:'image_text',quantity:1,version:c.version,idempotencyKey:'delivery'});
      const current=projects.getCooperation(db,c.id);
      const input={summary:'商务报了包价',actionDecision:'replace' as const,nextAction:{text:'待核对税口径'},version:current.version,idempotencyKey:'with-quote',quoteDraft:{providerName:'测试商务',pricingMode:'package' as const,deliverableIds:[d.id],packageAmountCents:260000,taxBasis:'unknown' as const,status:'draft' as const}};
      projects.recordFollowup(db,c.id,input);
      expect(db.prepare('SELECT COUNT(*) n FROM quote_revisions WHERE cooperation_id=?').get(c.id)).toEqual({n:1});
      expect(projects.listFollowups(db,c.id)).toHaveLength(1);
      expect(projects.getCooperation(db,c.id).nextAction?.text).toBe('待核对税口径');
      expect(()=>projects.recordFollowup(db,c.id,{...input,version:projects.getCooperation(db,c.id).version,idempotencyKey:'bad-quote',quoteDraft:{...input.quoteDraft,packageAmountCents:-1}})).toThrow();
      expect(projects.listFollowups(db,c.id)).toHaveLength(1);
    } finally { cleanup(); }
  });
  it('derives awaiting-price from valid scope coverage rather than communication status',()=>{
    const {db,cleanup,c,p}=fixture();try{
      const d=projects.addDeliverable(db,c.id,{contentType:'video',quantity:1,version:c.version,idempotencyKey:'scope'});
      expect((projects.listCooperations(db,p.id)[0] as any).workSummary.unquotedCount).toBe(1);
      const quote={cooperationId:c.id,providerName:'测试提供方',pricingMode:'package' as const,deliverableIds:[d.id],packageAmountCents:500000,taxBasis:'inclusive' as const,version:projects.getCooperation(db,c.id).version,idempotencyKey:'priced'};
      saveQuote(db,quote);
      expect((projects.listCooperations(db,p.id)[0] as any).workSummary.unquotedCount).toBe(0);
      projects.updateDeliverable(db,d.id,{contentType:'video',quantity:2,version:projects.getCooperation(db,c.id).version,idempotencyKey:'changed-scope'});
      expect((projects.listCooperations(db,p.id)[0] as any).workSummary.unquotedCount).toBe(1);
    }finally{cleanup();}
  });
  it('uses shared identity validation for temporary creators and rolls back the entire candidate batch',()=>{
    const {db,cleanup,p}=fixture();try{
      expect(()=>projects.addCandidates(db,p.id,{temporaryNames:['先创建的临时人','测试达人'],idempotencyKey:'temp-conflict'})).toThrow(/同名/);
      expect(db.prepare('SELECT id FROM creators WHERE display_name=?').get('先创建的临时人')).toBeUndefined();
      const rows=projects.addCandidates(db,p.id,{temporaryNames:['测试达人'],confirmDistinctTemporary:true,idempotencyKey:'distinct'} as any);
      expect(rows).toHaveLength(1);
      expect(db.prepare('SELECT asset_status FROM creators WHERE id=?').get(rows[0].creatorId)).toEqual({asset_status:'temporary'});
    }finally{cleanup();}
  });
  it('requires the current project version for archive and update',()=>{
    const {db,cleanup,p}=fixture();try{
      expect(()=>projects.archiveProject(db,p.id,{cancelPending:true,idempotencyKey:'missing-version'})).toThrow(/版本/);
      expect(()=>projects.updateProject(db,p.id,{name:'过期覆盖',version:p.version,idempotencyKey:'stale-project'})).toThrow(/更新/);
    }finally{cleanup();}
  });
});
