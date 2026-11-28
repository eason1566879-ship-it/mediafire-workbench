export const MIGRATION_009_NAME='009_ai_workspace';
export const MIGRATION_009_SQL=`
CREATE TABLE ai_conversations(id TEXT PRIMARY KEY,title TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE ai_chat_messages(id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL REFERENCES ai_conversations(id),role TEXT NOT NULL CHECK(role IN ('user','assistant')),text TEXT NOT NULL,payload_json TEXT NOT NULL DEFAULT '{}',created_at TEXT NOT NULL);
CREATE INDEX ix_ai_messages_conversation ON ai_chat_messages(conversation_id,created_at);
CREATE TABLE ai_content_items(id TEXT PRIMARY KEY,creator_id TEXT NOT NULL REFERENCES creators(id),url TEXT NOT NULL,title TEXT NOT NULL,text TEXT NOT NULL,published_at TEXT,captured_at TEXT NOT NULL,source TEXT NOT NULL CHECK(source IN ('manual','public_page')));
CREATE INDEX ix_ai_content_creator ON ai_content_items(creator_id,captured_at);
CREATE TABLE ai_analysis_runs(id TEXT PRIMARY KEY,name TEXT NOT NULL,project_id TEXT REFERENCES projects(id),criteria_json TEXT NOT NULL,creator_ids_json TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE ai_creator_analyses(id TEXT PRIMARY KEY,run_id TEXT NOT NULL REFERENCES ai_analysis_runs(id),creator_id TEXT NOT NULL REFERENCES creators(id),status TEXT NOT NULL DEFAULT 'queued',error TEXT,results_json TEXT NOT NULL DEFAULT '[]',suggested_tags_json TEXT NOT NULL DEFAULT '[]',accepted_tags_json TEXT NOT NULL DEFAULT '[]',evidence_json TEXT NOT NULL DEFAULT '[]',coverage TEXT NOT NULL DEFAULT '',version INTEGER NOT NULL DEFAULT 1,updated_at TEXT NOT NULL,UNIQUE(run_id,creator_id));
CREATE INDEX ix_ai_analysis_creator ON ai_creator_analyses(creator_id,updated_at);
`;
