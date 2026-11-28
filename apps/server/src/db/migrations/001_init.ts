/*
 * 迁移 001_init：M-01 全部实体表（母文档第 4 节）。
 * 约定：金额列 *_cents 整数分、可空（null=未知）、CHECK>=0；
 * 外键非空 + 引用完整性；被引用记录删除默认归档不级联（H-03），
 * 仅纯从属草稿子表（deliverables/quote_lines 等）随父级清理。
 */

export const MIGRATION_001_NAME = "001_init";

export const MIGRATION_001_SQL = `
/* schema_migrations 由迁移运行器统一创建，本迁移不重复建表。 */

/* ---------- 达人主体 ---------- */
CREATE TABLE creators (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  type TEXT CHECK(type IN ('individual','team','studio')),
  aliases TEXT NOT NULL DEFAULT '[]',
  tags TEXT NOT NULL DEFAULT '[]',
  note TEXT,
  source TEXT,
  asset_status TEXT NOT NULL DEFAULT 'library' CHECK(asset_status IN ('library','temporary')),
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

/* ---------- 平台账号 ---------- */
CREATE TABLE platform_accounts (
  id TEXT PRIMARY KEY,
  creator_id TEXT NOT NULL REFERENCES creators(id) ON DELETE RESTRICT,
  platform TEXT NOT NULL,
  platform_user_id TEXT,
  profile_url TEXT,
  nickname TEXT NOT NULL,
  followers INTEGER CHECK(followers IS NULL OR followers >= 0),
  followers_observed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
/* 同平台稳定用户 ID 唯一（稳定 ID 为空不参与唯一） */
CREATE UNIQUE INDEX ux_account_platform_puid
  ON platform_accounts(platform, platform_user_id)
  WHERE platform_user_id IS NOT NULL;

/* ---------- 机构 ---------- */
CREATE TABLE organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT,
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

/* ---------- 联系人 ---------- */
CREATE TABLE contacts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT,
  wechat TEXT,
  phone TEXT,
  email TEXT,
  note TEXT,
  organization_id TEXT REFERENCES organizations(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

/* ---------- 关系记录（联系人/机构 ↔ 达人，A-01/M-03） ---------- */
CREATE TABLE relationships (
  id TEXT PRIMARY KEY,
  contact_id TEXT REFERENCES contacts(id) ON DELETE CASCADE,
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  creator_id TEXT NOT NULL REFERENCES creators(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  channel TEXT,
  account_id TEXT REFERENCES platform_accounts(id) ON DELETE SET NULL,
  active INTEGER NOT NULL DEFAULT 1,
  CHECK(contact_id IS NOT NULL OR organization_id IS NOT NULL)
);
CREATE UNIQUE INDEX ux_relationship_unique
  ON relationships(COALESCE(contact_id,''), COALESCE(organization_id,''), creator_id, role);

/* ---------- 项目 ---------- */
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  client TEXT,
  platforms TEXT NOT NULL DEFAULT '[]',
  brief TEXT,
  total_budget_cents INTEGER CHECK(total_budget_cents IS NULL OR total_budget_cents >= 0),
  per_creator_budget_min_cents INTEGER CHECK(per_creator_budget_min_cents IS NULL OR per_creator_budget_min_cents >= 0),
  per_creator_budget_max_cents INTEGER CHECK(per_creator_budget_max_cents IS NULL OR per_creator_budget_max_cents >= 0),
  target_creator_count INTEGER CHECK(target_creator_count IS NULL OR target_creator_count >= 0),
  deadline TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','closed','archived')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

/* ---------- 合作机会：project_id + creator_id 唯一（A-02/M-04） ---------- */
CREATE TABLE opportunities (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  creator_id TEXT NOT NULL REFERENCES creators(id) ON DELETE RESTRICT,
  primary_contact_id TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  communication_status TEXT NOT NULL DEFAULT 'to_contact'
    CHECK(communication_status IN ('to_contact','awaiting_reply','in_progress','paused','closed')),
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, creator_id)
);

/* ---------- 交付项 ---------- */
CREATE TABLE deliverables (
  id TEXT PRIMARY KEY,
  opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
  account_id TEXT REFERENCES platform_accounts(id) ON DELETE SET NULL,
  content_type TEXT NOT NULL CHECK(content_type IN ('image_text','video','live','other')),
  quantity INTEGER NOT NULL CHECK(quantity >= 1),
  intended_schedule TEXT,
  conditions TEXT,
  locked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

/* ---------- 报价轮次（非覆盖更新，Q-01） ---------- */
CREATE TABLE quote_revisions (
  id TEXT PRIMARY KEY,
  opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
  revision_no INTEGER NOT NULL,
  provider_name TEXT NOT NULL,
  provider_contact_id TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  pricing_mode TEXT NOT NULL CHECK(pricing_mode IN ('itemized','package')),
  package_amount_cents INTEGER CHECK(package_amount_cents IS NULL OR package_amount_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'CNY',
  tax_basis TEXT NOT NULL DEFAULT 'unknown' CHECK(tax_basis IN ('inclusive','exclusive','unknown')),
  valid_until TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','valid','expired','withdrawn')),
  conditions TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(opportunity_id, revision_no)
);

CREATE TABLE quote_lines (
  id TEXT PRIMARY KEY,
  quote_id TEXT NOT NULL REFERENCES quote_revisions(id) ON DELETE CASCADE,
  deliverable_id TEXT NOT NULL REFERENCES deliverables(id) ON DELETE CASCADE,
  quantity INTEGER NOT NULL CHECK(quantity >= 1),
  unit_price_cents INTEGER NOT NULL CHECK(unit_price_cents >= 0),
  line_amount_cents INTEGER NOT NULL CHECK(line_amount_cents >= 0)
);

CREATE TABLE quote_deliverables (
  quote_id TEXT NOT NULL REFERENCES quote_revisions(id) ON DELETE CASCADE,
  deliverable_id TEXT NOT NULL REFERENCES deliverables(id) ON DELETE CASCADE,
  PRIMARY KEY(quote_id, deliverable_id)
);

/* ---------- 沟通记录 ---------- */
CREATE TABLE interactions (
  id TEXT PRIMARY KEY,
  creator_id TEXT NOT NULL REFERENCES creators(id) ON DELETE CASCADE,
  opportunity_id TEXT REFERENCES opportunities(id) ON DELETE SET NULL,
  contact_id TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  time TEXT NOT NULL,
  channel TEXT,
  summary TEXT NOT NULL,
  excerpt TEXT,
  created_at TEXT NOT NULL
);

/* ---------- 下一步动作：一机会最多一条未完成主动作（S-03） ---------- */
CREATE TABLE next_actions (
  id TEXT PRIMARY KEY,
  opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  due_at TEXT,
  status TEXT NOT NULL DEFAULT 'todo' CHECK(status IN ('todo','done','cancelled')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX ux_one_todo_action
  ON next_actions(opportunity_id) WHERE status = 'todo';

/* ---------- 提报批次（B-01，锁定快照不可改写） ---------- */
CREATE TABLE submission_batches (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','locked','submitted')),
  created_at TEXT NOT NULL,
  submitted_at TEXT,
  idempotency_key TEXT UNIQUE
);

CREATE TABLE submission_items (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES submission_batches(id) ON DELETE CASCADE,
  opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE RESTRICT,
  client_price_cents INTEGER CHECK(client_price_cents IS NULL OR client_price_cents >= 0),
  feedback TEXT NOT NULL DEFAULT 'pending' CHECK(feedback IN ('pending','approved','rejected','adjustment')),
  feedback_note TEXT,
  snapshot TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE submission_item_deliverables (
  batch_id TEXT NOT NULL REFERENCES submission_batches(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL REFERENCES submission_items(id) ON DELETE CASCADE,
  deliverable_id TEXT NOT NULL REFERENCES deliverables(id) ON DELETE CASCADE,
  PRIMARY KEY(item_id, deliverable_id)
);
/* 同批次同一交付范围不重复（B-01） */
CREATE UNIQUE INDEX ux_batch_scope_no_repeat
  ON submission_item_deliverables(batch_id, deliverable_id);

CREATE TABLE submission_item_feedback (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES submission_items(id) ON DELETE CASCADE,
  deliverable_id TEXT NOT NULL REFERENCES deliverables(id) ON DELETE CASCADE,
  feedback TEXT NOT NULL CHECK(feedback IN ('pending','approved','rejected','adjustment')),
  note TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE(item_id, deliverable_id)
);

/* ---------- 合作确认（Q-04，锁定快照；可撤销重建，不改历史） ---------- */
CREATE TABLE confirmations (
  id TEXT PRIMARY KEY,
  opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
  selected_quote_id TEXT NOT NULL REFERENCES quote_revisions(id) ON DELETE RESTRICT,
  client_price_cents INTEGER CHECK(client_price_cents IS NULL OR client_price_cents >= 0),
  client_basis TEXT,
  creator_basis TEXT,
  schedule TEXT,
  terms TEXT,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK(status IN ('confirmed','revoked')),
  snapshot TEXT,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  revoke_reason TEXT,
  idempotency_key TEXT UNIQUE
);

CREATE TABLE confirmation_deliverables (
  confirmation_id TEXT NOT NULL REFERENCES confirmations(id) ON DELETE CASCADE,
  deliverable_id TEXT NOT NULL REFERENCES deliverables(id) ON DELETE CASCADE,
  PRIMARY KEY(confirmation_id, deliverable_id)
);

/* ---------- 导入批次（I-05，M3 填充；M2 建表与幂等位） ---------- */
CREATE TABLE import_batches (
  id TEXT PRIMARY KEY,
  file_name TEXT,
  sheet_name TEXT,
  header_row INTEGER,
  mapping TEXT,
  result TEXT,
  status TEXT NOT NULL DEFAULT 'preview' CHECK(status IN ('preview','committed','cancelled')),
  idempotency_key TEXT UNIQUE,
  created_at TEXT NOT NULL,
  committed_at TEXT
);

/* ---------- 通用幂等键（重复提交只产生一次结果，I-05/Q-04） ---------- */
CREATE TABLE idempotency (
  key TEXT PRIMARY KEY,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

/* ---------- 种子标记（一次性 seed 可重复运行不重复） ---------- */
CREATE TABLE seed_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  applied_at TEXT NOT NULL
);
`;
