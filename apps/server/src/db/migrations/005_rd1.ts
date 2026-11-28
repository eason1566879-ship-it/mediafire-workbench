/** Additive RD1 migration. Published migrations and existing snapshots are never rewritten. */
export const MIGRATION_005_NAME = '005_rd1';
const children = ['deliverables','interactions','next_actions','submission_items','confirmations'];
export const MIGRATION_005_SQL = `
CREATE TABLE cooperations (
 id TEXT PRIMARY KEY, opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE RESTRICT,
 sequence INTEGER NOT NULL CHECK(sequence>0), title TEXT NOT NULL,
 communication_status TEXT NOT NULL DEFAULT 'to_contact' CHECK(communication_status IN ('to_contact','awaiting_reply','in_progress','paused','closed')),
 primary_contact_id TEXT REFERENCES contacts(id), archived INTEGER NOT NULL DEFAULT 0,
 version INTEGER NOT NULL DEFAULT 1, migration_note TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 UNIQUE(opportunity_id,sequence)
);
INSERT INTO cooperations(id,opportunity_id,sequence,title,communication_status,primary_contact_id,migration_note,created_at,updated_at)
 SELECT 'co_'||id,id,1,'历史迁移合作',communication_status,primary_contact_id,'由旧机会迁入；独立合作归属需人工核对',created_at,updated_at FROM opportunities;
ALTER TABLE creators ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE organizations ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE platform_accounts ADD COLUMN namespace TEXT NOT NULL DEFAULT 'legacy_unknown';
DROP INDEX ux_account_platform_puid;
CREATE UNIQUE INDEX ux_account_namespace ON platform_accounts(platform,namespace,platform_user_id) WHERE platform_user_id IS NOT NULL;
ALTER TABLE relationships ADD COLUMN valid_from TEXT;
ALTER TABLE relationships ADD COLUMN valid_to TEXT;
ALTER TABLE relationships ADD COLUMN source_ref TEXT;
${children.map(t=>`ALTER TABLE ${t} ADD COLUMN cooperation_id TEXT REFERENCES cooperations(id); UPDATE ${t} SET cooperation_id='co_'||opportunity_id WHERE opportunity_id IS NOT NULL;`).join('\n')}
ALTER TABLE deliverables ADD COLUMN cancelled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE submission_items ADD COLUMN client_tax_basis TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE submission_items ADD COLUMN zero_price_reason TEXT;
ALTER TABLE submission_batches ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
DROP INDEX ux_one_todo_action;
CREATE UNIQUE INDEX ux_one_cooperation_todo ON next_actions(cooperation_id) WHERE status='todo';

CREATE TABLE quote_revisions_new (
 id TEXT PRIMARY KEY, opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
 cooperation_id TEXT REFERENCES cooperations(id), revision_no INTEGER NOT NULL,
 provider_name TEXT NOT NULL, provider_contact_id TEXT REFERENCES contacts(id) ON DELETE SET NULL,
 provider_org_id TEXT REFERENCES organizations(id), provider_snapshot TEXT, zero_price_reason TEXT,
 pricing_mode TEXT NOT NULL CHECK(pricing_mode IN ('itemized','package')),
 package_amount_cents INTEGER CHECK(package_amount_cents IS NULL OR package_amount_cents>=0),
 currency TEXT NOT NULL DEFAULT 'CNY', tax_basis TEXT NOT NULL DEFAULT 'unknown' CHECK(tax_basis IN ('inclusive','exclusive','unknown')),
 valid_until TEXT, status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','valid','expired','withdrawn')),
 conditions TEXT, created_at TEXT NOT NULL, UNIQUE(cooperation_id,revision_no)
);
INSERT INTO quote_revisions_new(id,opportunity_id,cooperation_id,revision_no,provider_name,provider_contact_id,pricing_mode,package_amount_cents,currency,tax_basis,valid_until,status,conditions,created_at,provider_snapshot)
 SELECT id,opportunity_id,'co_'||opportunity_id,revision_no,provider_name,provider_contact_id,pricing_mode,package_amount_cents,currency,tax_basis,valid_until,status,conditions,created_at,
 json_object('name',provider_name,'contactId',provider_contact_id,'organizationId',NULL,'source','legacy') FROM quote_revisions;
DROP TABLE quote_revisions;
ALTER TABLE quote_revisions_new RENAME TO quote_revisions;

CREATE TABLE confirmations_new (
 id TEXT PRIMARY KEY, opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
 cooperation_id TEXT REFERENCES cooperations(id), selected_quote_id TEXT REFERENCES quote_revisions(id) ON DELETE RESTRICT,
 client_price_cents INTEGER CHECK(client_price_cents IS NULL OR client_price_cents>=0),
 client_tax_basis TEXT DEFAULT 'unknown', client_basis TEXT, creator_basis TEXT, schedule TEXT, terms TEXT,
 status TEXT NOT NULL DEFAULT 'confirmed' CHECK(status IN ('confirmed','revoked')),
 snapshot TEXT, created_at TEXT NOT NULL, revoked_at TEXT, revoke_reason TEXT, idempotency_key TEXT UNIQUE
);
INSERT INTO confirmations_new(id,opportunity_id,cooperation_id,selected_quote_id,client_price_cents,client_basis,creator_basis,schedule,terms,status,snapshot,created_at,revoked_at,revoke_reason,idempotency_key)
 SELECT id,opportunity_id,cooperation_id,selected_quote_id,client_price_cents,client_basis,creator_basis,schedule,terms,status,snapshot,created_at,revoked_at,revoke_reason,idempotency_key FROM confirmations;
DROP TABLE confirmations;
ALTER TABLE confirmations_new RENAME TO confirmations;
CREATE TABLE confirmation_quote_groups (
 id TEXT PRIMARY KEY, confirmation_id TEXT NOT NULL REFERENCES confirmations(id), quote_id TEXT NOT NULL REFERENCES quote_revisions(id),
 deliverable_ids TEXT NOT NULL, client_price_cents INTEGER CHECK(client_price_cents IS NULL OR client_price_cents>=0),
 client_tax_basis TEXT NOT NULL DEFAULT 'unknown', client_basis TEXT, creator_basis TEXT, snapshot TEXT NOT NULL
);
INSERT INTO confirmation_quote_groups(id,confirmation_id,quote_id,deliverable_ids,client_price_cents,client_tax_basis,client_basis,creator_basis,snapshot)
 SELECT 'cqg_'||c.id,c.id,c.selected_quote_id,COALESCE((SELECT json_group_array(deliverable_id) FROM confirmation_deliverables WHERE confirmation_id=c.id),'[]'),c.client_price_cents,'unknown',c.client_basis,c.creator_basis,COALESCE(c.snapshot,'{}') FROM confirmations c;
CREATE TABLE quote_selections (cooperation_id TEXT NOT NULL REFERENCES cooperations(id),quote_id TEXT NOT NULL REFERENCES quote_revisions(id),deliverable_id TEXT NOT NULL REFERENCES deliverables(id),PRIMARY KEY(cooperation_id,deliverable_id));
CREATE TABLE contact_affiliations (id TEXT PRIMARY KEY,contact_id TEXT NOT NULL REFERENCES contacts(id),organization_id TEXT NOT NULL REFERENCES organizations(id),valid_from TEXT,valid_to TEXT,source_ref TEXT);
INSERT INTO contact_affiliations(id,contact_id,organization_id,source_ref) SELECT 'ca_'||id,id,organization_id,'旧资料，关系日期未知' FROM contacts WHERE organization_id IS NOT NULL;
CREATE TABLE supplier_profiles (organization_id TEXT PRIMARY KEY REFERENCES organizations(id),profile_json TEXT NOT NULL DEFAULT '{}');
CREATE TABLE resource_facts (
 id TEXT PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('cooperation','submission','case','review')),
 creator_id TEXT REFERENCES creators(id),account_id TEXT REFERENCES platform_accounts(id),organization_id TEXT REFERENCES organizations(id),
 title TEXT NOT NULL,project_name TEXT,date_value TEXT,date_precision TEXT NOT NULL DEFAULT 'unknown' CHECK(date_precision IN ('date','month','unknown')),
 price_cents INTEGER CHECK(price_cents IS NULL OR price_cents>=0),rebate REAL CHECK(rebate IS NULL OR (rebate>=0 AND rebate<=1)),
 work_url TEXT,reason TEXT,tags TEXT NOT NULL DEFAULT '[]',payload TEXT NOT NULL DEFAULT '{}',version INTEGER NOT NULL DEFAULT 1,
 retracted_at TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL
);
CREATE TABLE fact_sources(id TEXT PRIMARY KEY,fact_id TEXT NOT NULL REFERENCES resource_facts(id),source_json TEXT NOT NULL,source_key TEXT UNIQUE);
CREATE TABLE fact_revisions(id TEXT PRIMARY KEY,fact_id TEXT NOT NULL REFERENCES resource_facts(id),snapshot TEXT NOT NULL,reason TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE case_assets(id TEXT PRIMARY KEY,fact_id TEXT NOT NULL REFERENCES resource_facts(id),path TEXT NOT NULL UNIQUE,mime TEXT NOT NULL,size INTEGER NOT NULL,hash TEXT NOT NULL);
CREATE TABLE rd1_receipts(key TEXT PRIMARY KEY,request_hash TEXT NOT NULL,result_json TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE rd1_import_jobs(id TEXT PRIMARY KEY,file_name TEXT NOT NULL,file_hash TEXT NOT NULL,workbook_json TEXT NOT NULL,configs_json TEXT NOT NULL DEFAULT '[]',decisions_json TEXT NOT NULL DEFAULT '[]',config_version INTEGER NOT NULL DEFAULT 1,preview_version INTEGER NOT NULL DEFAULT 0,preview_json TEXT,expires_at TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'staging',created_at TEXT NOT NULL);
CREATE TABLE rd1_import_receipts(id TEXT PRIMARY KEY,job_id TEXT NOT NULL,file_hash TEXT NOT NULL,result_json TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE rd1_source_rows(id TEXT PRIMARY KEY,batch_id TEXT NOT NULL,sheet TEXT NOT NULL,row_no INTEGER NOT NULL,raw_values TEXT NOT NULL,entity_refs TEXT NOT NULL,source_key TEXT NOT NULL UNIQUE);
CREATE TABLE rd1_audit(id TEXT PRIMARY KEY,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,action TEXT NOT NULL,snapshot TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE INDEX ix_cooperation_opp ON cooperations(opportunity_id);
CREATE INDEX ix_resource_facts_creator ON resource_facts(creator_id,kind);
CREATE INDEX ix_resource_facts_org ON resource_facts(organization_id,kind);
CREATE INDEX ix_quotes_cooperation ON quote_revisions(cooperation_id);
CREATE INDEX ix_confirmations_cooperation ON confirmations(cooperation_id);
CREATE INDEX ix_deliverables_cooperation ON deliverables(cooperation_id);
CREATE INDEX ix_interactions_cooperation ON interactions(cooperation_id);
CREATE INDEX ix_submission_items_cooperation ON submission_items(cooperation_id);
CREATE TRIGGER rd1_default_cooperation AFTER INSERT ON opportunities BEGIN
 INSERT INTO cooperations(id,opportunity_id,sequence,title,communication_status,primary_contact_id,created_at,updated_at)
 VALUES('co_'||NEW.id,NEW.id,1,'第1次合作',NEW.communication_status,NEW.primary_contact_id,NEW.created_at,NEW.updated_at);
END;
${[...children,'quote_revisions'].map(t=>`
CREATE TRIGGER rd1_${t}_guard BEFORE INSERT ON ${t}
 WHEN NEW.opportunity_id IS NOT NULL AND NEW.cooperation_id IS NULL AND (SELECT COUNT(*) FROM cooperations WHERE opportunity_id=NEW.opportunity_id)<>1
 BEGIN SELECT RAISE(ABORT,'必须明确选择本次合作，不能写入最新一次'); END;
CREATE TRIGGER rd1_${t}_fill AFTER INSERT ON ${t}
 WHEN NEW.opportunity_id IS NOT NULL AND NEW.cooperation_id IS NULL
 BEGIN UPDATE ${t} SET cooperation_id=(SELECT id FROM cooperations WHERE opportunity_id=NEW.opportunity_id) WHERE id=NEW.id; END;
CREATE TRIGGER rd1_${t}_scope BEFORE INSERT ON ${t}
 WHEN NEW.cooperation_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM cooperations WHERE id=NEW.cooperation_id AND opportunity_id=NEW.opportunity_id)
 BEGIN SELECT RAISE(ABORT,'合作不属于指定机会'); END;
`).join('\n')}
`;
