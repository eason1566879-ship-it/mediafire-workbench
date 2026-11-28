import type {Db} from '../db/connection.js';

type SourceRow = {
  rowKey: string;
  rowNo: number;
  valuesJson: string;
};
type Sheet = { id: string; title: string; headers: string };

export function creatorBusinessSource(db: Db, creatorId: string) {
  const sheets = db.prepare('SELECT sheet_id AS id, title, headers_json AS headers FROM feishu_sheets ORDER BY position, sheet_id').all() as Sheet[];
  const records = db.prepare(`
    WITH RECURSIVE family(id) AS (
      SELECT ? UNION SELECT m.old_id FROM merge_redirects m JOIN family f ON m.new_id=f.id WHERE m.entity_type='creator'
    )
    SELECT r.row_key AS rowKey, r.row_no AS rowNo, r.values_json AS valuesJson
    FROM feishu_rows r JOIN family ON r.creator_id=family.id
    WHERE r.sheet_id=? ORDER BY r.row_no
  `);
  return sheets.flatMap(sheet => {
    const headers = JSON.parse(sheet.headers) as string[];
    const names = headers.map(header => header.normalize('NFKC').replace(/\s+/g, ''));
    const positions = names.flatMap((name, index) =>
      /微信|供应商|联系人|对接商务|合作价|提报价|报价|裸价/.test(name) ? [index] : []);
    if (!positions.length) return [];
    const project = names.findIndex(name => /^(合作项目|提报项目|项目)(名称)?(\(|$)/.test(name));
    const period = names.findIndex(name => /^(合作|提报)(年月|日期|时间)$/.test(name));
    const preview = [];
    for (const row of records.iterate(creatorId, sheet.id) as Iterable<SourceRow>) {
      const cells = JSON.parse(row.valuesJson) as string[];
      const fields = positions.filter(index => cells[index]?.trim()).map(index => ({
        name: headers[index], value: cells[index],
      }));
      if (!fields.length) continue;
      preview.push({sheetId: sheet.id, sheetTitle: sheet.title, rowKey: row.rowKey, rowNo: row.rowNo,
        project: cells[project] || '', period: cells[period] || '', fields});
      if (preview.length === 3) break;
    }
    return preview;
  });
}
