export const MIGRATION_011_NAME='content_review';
export const MIGRATION_011_SQL=`
CREATE TABLE content_review_tasks (
 id TEXT PRIMARY KEY,
 task_json TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('collecting','analyzing','reviewed','cancelled','interrupted')),
 version INTEGER NOT NULL CHECK(version > 0),
 updated_at TEXT NOT NULL
);
CREATE INDEX content_review_tasks_updated ON content_review_tasks(updated_at DESC);
`;
