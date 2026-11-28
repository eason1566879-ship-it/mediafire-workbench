export const MIGRATION_008_NAME='library_views';
export const MIGRATION_008_SQL=`CREATE TABLE library_views (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, config_json TEXT NOT NULL,
 version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL
);`;
