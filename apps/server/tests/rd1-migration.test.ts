import { describe, it, expect } from 'vitest';
import { freshTestDb } from './helpers.js';
import { createCreator } from '../src/services/creator-service.js';
import { createProject } from '../src/services/project-service.js';
import { addToProject, addDeliverable } from '../src/services/opportunity-service.js';
import { runMigrations, openDatabase, type Db } from '../src/db/connection.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MIGRATION_001_SQL, MIGRATION_001_NAME } from '../src/db/migrations/001_init.js';
import { MIGRATION_002_SQL, MIGRATION_002_NAME } from '../src/db/migrations/002_extended.js';
import { MIGRATION_003_SQL, MIGRATION_003_NAME } from '../src/db/migrations/003_reference_quotes.js';
import { MIGRATION_004_SQL, MIGRATION_004_NAME } from '../src/db/migrations/004_perf_indexes.js';

function oldWorkspace(){
 const dir=mkdtempSync(path.join(tmpdir(),'rd1-real-upgrade-')),file=path.join(dir,'legacy.sqlite');let db=openDatabase(file);
 db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,applied_at TEXT NOT NULL)');
 [[MIGRATION_001_NAME,MIGRATION_001_SQL],[MIGRATION_002_NAME,MIGRATION_002_SQL],[MIGRATION_003_NAME,MIGRATION_003_SQL],[MIGRATION_004_NAME,MIGRATION_004_SQL]].forEach(([name,sql],i)=>{db.exec(sql);db.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(i+1,name,'2026-10-19');});
 db.exec(`
 INSERT INTO creators(id,display_name,asset_status,created_at,updated_at) VALUES('creator-old','旧达人','temporary','2026-10-01','2026-10-01');
 INSERT INTO platform_accounts(id,creator_id,platform,platform_user_id,nickname,created_at,updated_at) VALUES('account-old','creator-old','xiaohongshu','00001234567890123456','旧账号','2026-10-01','2026-10-01');
 INSERT INTO organizations(id,name,created_at,updated_at) VALUES('org-old','旧机构','2026-10-01','2026-10-01');
 INSERT INTO contacts(id,name,organization_id,created_at,updated_at) VALUES('contact-old','旧商务','org-old','2026-10-01','2026-10-01');
 INSERT INTO projects(id,name,status,created_at,updated_at) VALUES('project-old','旧归档项目','archived','2026-10-01','2026-10-01');
 INSERT INTO opportunities(id,project_id,creator_id,primary_contact_id,communication_status,created_at,updated_at) VALUES('opp-old','project-old','creator-old','contact-old','paused','2026-10-01','2026-10-02');
 INSERT INTO deliverables(id,opportunity_id,account_id,content_type,quantity,locked,created_at,updated_at) VALUES('delivery-old','opp-old','account-old','image_text',2,1,'2026-10-01','2026-10-01');
 INSERT INTO quote_revisions(id,opportunity_id,revision_no,provider_name,provider_contact_id,pricing_mode,package_amount_cents,tax_basis,valid_until,status,created_at) VALUES('quote-old','opp-old',1,'旧报价提供方','contact-old','package',480000,'inclusive','2026-10-20','expired','2026-10-01');
 INSERT INTO quote_deliverables(quote_id,deliverable_id) VALUES('quote-old','delivery-old');
 INSERT INTO interactions(id,creator_id,opportunity_id,contact_id,time,summary,created_at) VALUES('interaction-old','creator-old','opp-old','contact-old','2026-10-01','旧沟通摘要','2026-10-01');
 INSERT INTO next_actions(id,opportunity_id,text,due_at,status,created_at,updated_at) VALUES('action-old','opp-old','历史未完成动作','2026-10-03','todo','2026-10-01','2026-10-01');
 INSERT INTO submission_batches(id,project_id,name,status,created_at,submitted_at) VALUES('batch-old','project-old','锁定历史批次','submitted','2026-10-01','2026-10-02');
 INSERT INTO submission_items(id,batch_id,opportunity_id,client_price_cents,feedback,created_at,updated_at) VALUES('item-old','batch-old','opp-old',600000,'approved','2026-10-01','2026-10-02');
 INSERT INTO submission_item_deliverables(batch_id,item_id,deliverable_id) VALUES('batch-old','item-old','delivery-old');
 INSERT INTO submission_item_feedback(id,item_id,deliverable_id,feedback,note,updated_at) VALUES('feedback-old','item-old','delivery-old','approved','旧反馈','2026-10-02');
 INSERT INTO confirmations(id,opportunity_id,selected_quote_id,client_price_cents,client_basis,creator_basis,status,created_at) VALUES('confirmation-old','opp-old','quote-old',600000,'旧客户同意','旧商务同意','confirmed','2026-10-02');
 INSERT INTO confirmations(id,opportunity_id,selected_quote_id,client_price_cents,status,created_at,revoked_at,revoke_reason) VALUES('revoked-old','opp-old','quote-old',600000,'revoked','2026-10-01','2026-10-02','历史撤销');
 INSERT INTO confirmation_deliverables(confirmation_id,deliverable_id) VALUES('confirmation-old','delivery-old'),('revoked-old','delivery-old');
 `);
 const snapshot=' { "creatorDisplayName" : "旧达人", "clientPriceCents":600000, "purchaseTotalCents":480000, "scope":[{"deliverableId":"delivery-old","quantity":2,"contentType":"image_text"}], "unknownLegacyField":"保留原字节" }\n';
 db.prepare('UPDATE submission_items SET snapshot=?').run(snapshot);db.prepare('UPDATE confirmations SET snapshot=?').run(snapshot);
 return {get db(){return db;},snapshot,reopen(){db.close();db=openDatabase(file);},cleanup(){if(db.open)db.close();const resolved=path.resolve(dir);if(!resolved.startsWith(path.resolve(tmpdir())+path.sep))throw new Error('Unsafe temporary cleanup');rmSync(resolved,{recursive:true,force:true});}};
}
function snapshotRows(db:Db){return {quotes:db.prepare('SELECT id,opportunity_id,revision_no,status,valid_until FROM quote_revisions ORDER BY id').all(),items:db.prepare('SELECT id,batch_id,opportunity_id,client_price_cents,snapshot FROM submission_items ORDER BY id').all(),confirmations:db.prepare('SELECT id,opportunity_id,selected_quote_id,client_price_cents,status,snapshot,revoked_at,revoke_reason FROM confirmations ORDER BY id').all(),scope:db.prepare('SELECT * FROM confirmation_deliverables ORDER BY confirmation_id').all(),feedback:db.prepare('SELECT * FROM submission_item_feedback').all()};}

describe('RD1 migration and legacy compatibility', () => {
  it('upgrades a populated 001–004 database without changing old IDs or snapshot bytes and is repeatable after reopening',()=>{
    const f=oldWorkspace();try{
      f.db.prepare('UPDATE platform_accounts SET profile_url=?').run('https://www.xiaohongshu.com/user/profile/legacy-profile?source=kept');
      const before=snapshotRows(f.db);expect(f.db.prepare("SELECT name FROM sqlite_master WHERE name='cooperations'").get()).toBeUndefined();
      expect(runMigrations(f.db)).toEqual([5,6,7,8,9,10,11,12,13,14,15]);expect(snapshotRows(f.db)).toEqual(before);
      const coop=f.db.prepare('SELECT id,opportunity_id,sequence,primary_contact_id,communication_status,migration_note FROM cooperations').get() as Record<string,unknown>;
      expect(coop).toMatchObject({id:'co_opp-old',opportunity_id:'opp-old',sequence:1,primary_contact_id:'contact-old',communication_status:'paused'});expect(coop.migration_note).toBeTruthy();
      for(const table of ['deliverables','quote_revisions','interactions','next_actions','submission_items','confirmations'])expect(f.db.prepare(`SELECT DISTINCT cooperation_id FROM ${table}`).all()).toEqual([{cooperation_id:'co_opp-old'}]);
      expect(f.db.prepare('SELECT id,namespace,platform_user_id FROM platform_accounts').get()).toEqual({id:'account-old',namespace:'legacy_unknown',platform_user_id:'00001234567890123456'});
      expect(f.db.prepare('SELECT profile_namespace,profile_user_id,profile_url FROM platform_accounts').get()).toEqual({profile_namespace:'user_id',profile_user_id:'legacy-profile',profile_url:'https://www.xiaohongshu.com/user/profile/legacy-profile?source=kept'});
      expect(f.db.prepare('SELECT asset_status FROM creators').get()).toEqual({asset_status:'temporary'});expect(f.db.prepare('SELECT status FROM projects').get()).toEqual({status:'archived'});
      expect(f.db.prepare('SELECT contact_id,organization_id,valid_from,valid_to FROM contact_affiliations').get()).toEqual({contact_id:'contact-old',organization_id:'org-old',valid_from:null,valid_to:null});
      expect(f.db.prepare('SELECT confirmation_id,quote_id,deliverable_ids,snapshot FROM confirmation_quote_groups ORDER BY confirmation_id').all()).toEqual(['confirmation-old','revoked-old'].map(id=>({confirmation_id:id,quote_id:'quote-old',deliverable_ids:'["delivery-old"]',snapshot:f.snapshot})));
      const frozen=f.db.prepare('SELECT snapshot FROM confirmations WHERE id=?').get('confirmation-old') as {snapshot:string};expect(Buffer.from(frozen.snapshot)).toEqual(Buffer.from(f.snapshot));expect(f.db.pragma('foreign_key_check')).toEqual([]);
      f.reopen();expect(runMigrations(f.db)).toEqual([]);expect(runMigrations(f.db)).toEqual([]);expect(snapshotRows(f.db)).toEqual(before);expect(f.db.prepare('SELECT count(*) n FROM cooperations').get()).toEqual({n:1});
    }finally{f.cleanup();}
  });
  it('rolls the entire upgrade back on final foreign-key validation failure and can retry after repair',()=>{
    const f=oldWorkspace();try{
      f.db.pragma('foreign_keys=OFF');f.db.prepare('UPDATE contacts SET organization_id=? WHERE id=?').run('missing-org','contact-old');f.db.pragma('foreign_keys=ON');const before=snapshotRows(f.db);
      expect(()=>runMigrations(f.db)).toThrow();expect(snapshotRows(f.db)).toEqual(before);expect(f.db.prepare('SELECT version FROM schema_migrations ORDER BY version').all()).toEqual([1,2,3,4].map(version=>({version})));
      expect(f.db.prepare("SELECT name FROM sqlite_master WHERE name='cooperations'").get()).toBeUndefined();expect(f.db.pragma('foreign_keys',{simple:true})).toBe(1);
      f.db.prepare('UPDATE contacts SET organization_id=? WHERE id=?').run('org-old','contact-old');expect(runMigrations(f.db)).toEqual([5,6,7,8,9,10,11,12,13,14,15]);expect(snapshotRows(f.db)).toEqual(before);expect(f.db.pragma('foreign_key_check')).toEqual([]);
    }finally{f.cleanup();}
  });
  it('assigns one stable cooperation and preserves IDs on restart', () => {
    const {db,cleanup}=freshTestDb();
    try {
      const c=createCreator(db,{displayName:'迁移测试'});
      const p=createProject(db,{name:'隔离项目'});
      const [{opportunity:o}]=addToProject(db,{projectId:p.id,creatorIds:[c.id]});
      const d=addDeliverable(db,o.id,{contentType:'video',quantity:1});
      const co=db.prepare('SELECT id FROM cooperations WHERE opportunity_id=?').get(o.id) as {id:string};
      expect(co.id).toBeTruthy();
      expect(db.prepare('SELECT cooperation_id FROM deliverables WHERE id=?').get(d.id)).toEqual({cooperation_id:co.id});
      expect(runMigrations(db)).toEqual([]);
      expect(db.prepare('SELECT COUNT(*) AS n FROM cooperations').get()).toEqual({n:1});
      expect(db.pragma('foreign_key_check')).toEqual([]);
    } finally {cleanup();}
  });
  it('rejects ambiguous legacy writes once two cooperations exist',()=>{
    const {db,cleanup}=freshTestDb();
    try {
      const c=createCreator(db,{displayName:'并行测试'}),p=createProject(db,{name:'P'});
      const [{opportunity:o}]=addToProject(db,{projectId:p.id,creatorIds:[c.id]});
      db.prepare("INSERT INTO cooperations(id,opportunity_id,sequence,title,created_at,updated_at) VALUES('second',?,2,'第二次','2026-10-25','2026-10-25')").run(o.id);
      expect(()=>addDeliverable(db,o.id,{contentType:'video',quantity:1})).toThrow();
      expect(db.prepare('SELECT COUNT(*) AS n FROM deliverables').get()).toEqual({n:0});
    } finally {cleanup();}
  });
});
