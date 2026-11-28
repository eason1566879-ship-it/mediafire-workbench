export const MIGRATION_012_NAME='creator_tagging';
export const MIGRATION_012_SQL=`
CREATE TABLE tagging_runs (
 id TEXT PRIMARY KEY,
 run_json TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('queued','running','completed','cancelled','interrupted')),
 created_at TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE TABLE creator_tag_versions (
 id TEXT PRIMARY KEY,
 creator_id TEXT NOT NULL REFERENCES creators(id),
 account_id TEXT NOT NULL REFERENCES platform_accounts(id),
 run_id TEXT NOT NULL REFERENCES tagging_runs(id),
 tags_json TEXT NOT NULL,
 detail_json TEXT NOT NULL,
 created_at TEXT NOT NULL,
 UNIQUE(run_id,creator_id)
);
CREATE INDEX creator_tag_versions_creator ON creator_tag_versions(creator_id,created_at DESC);
CREATE TABLE import_creator_memberships (
 batch_id TEXT NOT NULL REFERENCES rd1_import_receipts(id) DEFERRABLE INITIALLY DEFERRED,
 creator_id TEXT NOT NULL REFERENCES creators(id),
 project_id TEXT NOT NULL DEFAULT '',
 is_new INTEGER NOT NULL CHECK(is_new IN (0,1)),
 created_at TEXT NOT NULL,
 PRIMARY KEY(batch_id,creator_id,project_id)
);
CREATE INDEX import_creator_memberships_project ON import_creator_memberships(project_id,batch_id);
`;
