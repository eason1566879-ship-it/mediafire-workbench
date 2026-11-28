export const MIGRATION_010_NAME = 'ui_drafts';
export const MIGRATION_010_SQL = `
CREATE TABLE ui_drafts (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version > 0),
  updated_at TEXT NOT NULL
);
`;
