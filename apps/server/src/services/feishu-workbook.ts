import { err } from '../domain/errors.js';
import type { FeishuSnapshot } from './feishu-client.js';

export type FeishuWorkbookSource = { wikiToken?: string; spreadsheetToken?: string; sheetId?: string };
export type FeishuWorkbookSheet = FeishuSnapshot & { sheetId: string; index: number; hidden: boolean; rowCount: number; columnCount: number };
export type FeishuWorkbookSnapshot = { spreadsheetToken: string; title: string; revision: string; sheets: FeishuWorkbookSheet[] };
export type FeishuRequest = (path: string) => Promise<Record<string, unknown>>;
type Entry = Pick<FeishuWorkbookSheet, 'sheetId'|'index'|'hidden'|'title'|'rowCount'|'columnCount'>;
type ReadGrid = (source: { spreadsheetToken: string; sheetId: string }, request: FeishuRequest, expected: Entry) => Promise<FeishuSnapshot>;
const token = /^[A-Za-z0-9_-]{1,160}$/;
const incomplete = () => err.state('飞书未返回完整的工作簿目录或版本，已保留原数据。');
const changed = () => err.state('读取期间飞书工作簿或页签发生变化，请重新更新。');

function object(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw incomplete();
  return input as Record<string, unknown>;
}
function validToken(value: unknown): value is string { return typeof value === 'string' && token.test(value); }
function positive(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value > 0; }

export function validateWorkbookSource(source: FeishuWorkbookSource) {
  if (!source || Boolean(source.wikiToken) === Boolean(source.spreadsheetToken)
      || !validToken(source.wikiToken ?? source.spreadsheetToken) || (source.sheetId !== undefined && !validToken(source.sheetId)))
    throw err.validation('飞书来源缺少有效的文档或工作表标识。');
}

export async function resolveFeishuDocumentToken(source: FeishuWorkbookSource, request: FeishuRequest): Promise<string> {
  if (!source.wikiToken) return source.spreadsheetToken!;
  const result = await request('/wiki/v2/spaces/get_node?token=' + source.wikiToken);
  const node = object(object(result.data).node);
  if (node.obj_type !== 'sheet') throw err.validation('该知识库节点不是电子表格，请选择含有工作表的飞书电子表格。');
  if (!validToken(node.obj_token)) throw incomplete();
  return node.obj_token;
}

/** Read the whole spreadsheet at a single Sheets v2 spreadsheet revision. */
export async function readFeishuWorkbookGrid(source: FeishuWorkbookSource, request: FeishuRequest, readGrid: ReadGrid): Promise<FeishuWorkbookSnapshot> {
  validateWorkbookSource(source);
  const spreadsheetToken = await resolveFeishuDocumentToken(source, request);
  const base = '/sheets/v3/spreadsheets/' + spreadsheetToken;
  async function workbookTitle() {
    const book = object(object((await request(base)).data).spreadsheet);
    if (book.token !== spreadsheetToken || typeof book.title !== 'string' || !book.title.trim()) throw incomplete();
    return book.title;
  }
  async function directory() {
    const data = object((await request(base + '/sheets/query')).data);
    if (!Array.isArray(data.sheets) || !data.sheets.length || data.has_more || data.page_token
        || (data.total !== undefined && data.total !== data.sheets.length)) throw incomplete();
    if (data.sheets.length > 100) throw err.state('飞书工作簿超过 100 个页签的读取上限。');
    let cells = 0;
    const ids = new Set<string>(), positions = new Set<number>();
    const entries: Entry[] = data.sheets.map(raw => {
      const sheet = object(raw);
      if (!validToken(sheet.sheet_id) || ids.has(sheet.sheet_id) || typeof sheet.title !== 'string' || !sheet.title.trim()
          || typeof sheet.index !== 'number' || !Number.isSafeInteger(sheet.index) || sheet.index < 0 || positions.has(sheet.index)
          || typeof sheet.hidden !== 'boolean') throw incomplete();
      if (sheet.resource_type !== undefined && sheet.resource_type !== 'sheet')
        throw err.validation('飞书工作簿包含无法完整读取的非普通数据页签，已保留原数据。');
      const { row_count: rowCount, column_count: columnCount } = object(sheet.grid_properties);
      if (!positive(rowCount) || !positive(columnCount)) throw incomplete();
      cells += rowCount * columnCount;
      if (rowCount > 50_000 || columnCount > 256 || cells > 2_000_000)
        throw err.state('飞书工作簿超过单表 50000 行、256 列或整本 200 万个单元格的读取上限。');
      ids.add(sheet.sheet_id); positions.add(sheet.index);
      return { sheetId: sheet.sheet_id, index: sheet.index, hidden: sheet.hidden, title: sheet.title, rowCount, columnCount };
    });
    entries.sort((a, b) => a.index - b.index);
    if (entries.some((entry, position) => entry.index !== position)) throw incomplete();
    return entries;
  }
  const title = await workbookTitle(), catalog = await directory();
  if (source.sheetId && !catalog.some(s => s.sheetId === source.sheetId)) throw err.validation('来源链接指定的页签已不存在，请核对工作簿链接。');
  const sheets: FeishuWorkbookSheet[] = [];
  for (const entry of catalog) {
    const snapshot = await readGrid({ spreadsheetToken, sheetId: entry.sheetId }, request, entry);
    if (snapshot.title !== entry.title || snapshot.rows.length !== entry.rowCount
        || (sheets.length && snapshot.revision !== sheets[0].revision)) throw changed();
    sheets.push({ ...entry, ...snapshot });
  }
  if (await workbookTitle() !== title || JSON.stringify(await directory()) !== JSON.stringify(catalog)) throw changed();
  // Directory v3 does not expose a revision. Re-read a v2 value after the last
  // directory comparison to catch an earlier tab being edited while later tabs were read.
  const first = sheets[0];
  const anchor = object((await request('/sheets/v2/spreadsheets/' + spreadsheetToken + '/values/' + first.sheetId + '!A1%3AA1'
    + '?valueRenderOption=UnformattedValue&dateTimeRenderOption=FormattedString')).data);
  const page = object(anchor.valueRange);
  const revision = anchor.revision === undefined ? page.revision : anchor.revision;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0
      || (anchor.spreadsheetToken !== undefined && anchor.spreadsheetToken !== spreadsheetToken)
      || (page.revision !== undefined && revision !== page.revision)
      || !['', first.sheetId+'!A1',first.sheetId+'!A1:A1'].includes(String(page.range))
      || (page.majorDimension !== undefined && page.majorDimension !== 'ROWS')) throw incomplete();
  if (page.range === '') {
    if (page.values != null && (!Array.isArray(page.values) || page.values.length)) throw incomplete();
  } else if (!Array.isArray(page.values) || page.values.length !== 1 || !Array.isArray(page.values[0]) || page.values[0].length !== 1) {
    throw incomplete();
  }
  if (String(revision) !== first.revision || await resolveFeishuDocumentToken(source, request) !== spreadsheetToken) throw changed();
  return { spreadsheetToken, title, revision: first.revision, sheets };
}
