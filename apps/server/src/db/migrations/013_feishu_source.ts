export const MIGRATION_013_NAME = 'feishu_source';
export const MIGRATION_013_SQL = `
CREATE TABLE feishu_source (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  url TEXT NOT NULL DEFAULT '',
  header_row INTEGER NOT NULL DEFAULT 1,
  name_column TEXT NOT NULL DEFAULT '',
  profile_column TEXT NOT NULL DEFAULT '',
  generation INTEGER NOT NULL DEFAULT 0,
  credential_ref TEXT,
  synced_url TEXT,
  synced_at TEXT,
  revision TEXT,
  title TEXT,
  headers_json TEXT NOT NULL DEFAULT '[]',
  receipt_json TEXT
);
INSERT INTO feishu_source (id) VALUES (1);
CREATE TABLE feishu_rows (
  row_key TEXT PRIMARY KEY,
  row_no INTEGER NOT NULL,
  values_json TEXT NOT NULL,
  creator_id TEXT REFERENCES creators(id)
);
CREATE INDEX feishu_row_position ON feishu_rows(row_no);
`;
