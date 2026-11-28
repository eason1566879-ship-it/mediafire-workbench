export const MIGRATION_014_NAME = 'feishu_workbook';
export const MIGRATION_014_SQL = `
ALTER TABLE feishu_source ADD COLUMN workbook_key TEXT;
ALTER TABLE feishu_source ADD COLUMN default_sheet_id TEXT;
ALTER TABLE feishu_rows ADD COLUMN sheet_id TEXT NOT NULL DEFAULT '';
UPDATE feishu_source SET default_sheet_id=substr(synced_url,instr(synced_url,'?sheet=')+7)
 WHERE instr(synced_url,'?sheet=')>0;
UPDATE feishu_rows SET sheet_id=coalesce((SELECT default_sheet_id FROM feishu_source WHERE id=1),'');
CREATE INDEX feishu_sheet_position ON feishu_rows(sheet_id,row_no);
CREATE TABLE feishu_sheets (
 sheet_id TEXT PRIMARY KEY, title TEXT NOT NULL, position INTEGER NOT NULL, hidden INTEGER NOT NULL,
 kind TEXT NOT NULL, headers_json TEXT NOT NULL
);
INSERT INTO feishu_sheets SELECT default_sheet_id,coalesce(title,''),0,0,'other',headers_json
 FROM feishu_source WHERE default_sheet_id IS NOT NULL;
CREATE TABLE feishu_business_links (
 workbook_key TEXT NOT NULL, sheet_id TEXT NOT NULL, row_key TEXT NOT NULL, slot TEXT NOT NULL,
 entity_id TEXT NOT NULL, entity_version INTEGER NOT NULL, content_hash TEXT NOT NULL,
 PRIMARY KEY(workbook_key,sheet_id,row_key,slot)
);
CREATE INDEX feishu_links_entity ON feishu_business_links(entity_id);
`;
