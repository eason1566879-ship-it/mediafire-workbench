/*
 * 迁移 003_reference_quotes：从 Excel/历史导入的达人参考价（Q-01）。
 * 参考价不是永远有效的单一价格，必须带平台/形式/日期/来源/已知税口径；
 * 与本项目报价（quote_revisions）分离，不参与自动成交。
 */

export const MIGRATION_003_NAME = "003_reference_quotes";

export const MIGRATION_003_SQL = `
CREATE TABLE reference_quotes (
  id TEXT PRIMARY KEY,
  creator_id TEXT NOT NULL REFERENCES creators(id) ON DELETE CASCADE,
  platform TEXT,
  content_type TEXT,
  amount_cents INTEGER CHECK(amount_cents IS NULL OR amount_cents >= 0),
  observed_at TEXT,
  source TEXT,
  tax_basis TEXT CHECK(tax_basis IS NULL OR tax_basis IN ('inclusive','exclusive','unknown')),
  created_at TEXT NOT NULL
);
`;
