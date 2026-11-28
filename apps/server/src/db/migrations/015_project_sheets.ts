export const MIGRATION_015_NAME = "project_sheet_sources";
export const MIGRATION_015_SQL = `
CREATE TABLE project_sheet_sources (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  sheet_id TEXT NOT NULL,
  sheet_title TEXT NOT NULL,
  workbook_title TEXT,
  workbook_key TEXT,
  headers_json TEXT NOT NULL,
  mapping_json TEXT NOT NULL,
  scope_json TEXT,
  rows_json TEXT NOT NULL,
  changes_json TEXT NOT NULL DEFAULT '[]',
  synced_at TEXT NOT NULL,
  last_attempt_at TEXT,
  last_error TEXT,
  version INTEGER NOT NULL,
  UNIQUE(project_id, workbook_key, sheet_id),
  UNIQUE(project_id, url, sheet_id)
);`;
