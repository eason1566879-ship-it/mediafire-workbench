/*
 * 迁移 002_extended：M3 所需的自定义字段、导入模板、原始行追溯、合并重定向/审计。
 * 约定沿用 001：金额/数值列可空、CHECK 约束；不改写 001 任何对象。
 * 母文档：I-02/I-03/I-06、L-03。
 */

export const MIGRATION_002_NAME = "002_extended";

export const MIGRATION_002_SQL = `
/* ---------- 自定义字段定义（I-03，限达人主体/账号/机会） ---------- */
CREATE TABLE custom_field_definitions (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL CHECK(entity_type IN ('creator','account','opportunity')),
  display_name TEXT NOT NULL,
  field_type TEXT NOT NULL CHECK(field_type IN ('text','number','date','single_select','multi_select','boolean')),
  /* 单选/多选项（JSON 数组）；其它类型为 [] */
  options TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(entity_type, display_name)
);

/* ---------- 自定义字段值（按字段类型使用对应列；entity_id 多态） ---------- */
CREATE TABLE custom_field_values (
  id TEXT PRIMARY KEY,
  field_id TEXT NOT NULL REFERENCES custom_field_definitions(id) ON DELETE CASCADE,
  entity_id TEXT NOT NULL,
  value_text TEXT,
  value_number REAL,
  value_date TEXT,
  value_boolean INTEGER CHECK(value_boolean IS NULL OR value_boolean IN (0,1)),
  value_json TEXT,            /* 多选数组等复合值 */
  updated_at TEXT NOT NULL,
  UNIQUE(field_id, entity_id)
);

/* ---------- 导入映射个人模板（I-02，按表头签名复用，仍需预览） ---------- */
CREATE TABLE import_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  header_signature TEXT,
  mapping TEXT NOT NULL,      /* JSON：源列 -> 语义字段 */
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

/* ---------- 导入原始行值与来源（I-02/L-03，备份须保留） ---------- */
CREATE TABLE import_source_rows (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
  source_row_no INTEGER NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  raw_values TEXT NOT NULL,   /* JSON：原始行键值，文本保留 */
  created_at TEXT NOT NULL
);

/* ---------- 人工合并：旧 ID 重定向与合并审计（I-06） ---------- */
CREATE TABLE merge_redirects (
  old_id TEXT PRIMARY KEY,
  new_id TEXT NOT NULL,
  entity_type TEXT NOT NULL DEFAULT 'creator',
  merge_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE merge_audit (
  id TEXT PRIMARY KEY,
  source_creator_id TEXT NOT NULL,
  target_creator_id TEXT NOT NULL,
  conflict_choices TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);
`;
