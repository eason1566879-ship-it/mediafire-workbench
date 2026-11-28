import { AppError, err } from '../domain/errors.js';
import { readFeishuWorkbookGrid, resolveFeishuDocumentToken, validateWorkbookSource, type FeishuRequest, type FeishuWorkbookSource, type FeishuWorkbookSheet } from './feishu-workbook.js';

type Source = { wikiToken?: string; spreadsheetToken?: string; sheetId: string };
type Credentials = { appId: string; appSecret: string };
// Feishu sheets v3 returns zero-based, inclusive endpoints for existing merges.
export type FeishuMerge = { startRow: number; endRow: number; startColumn: number; endColumn: number };
export type FeishuSnapshot = { title: string; revision: string; rows: string[][]; merges?: FeishuMerge[] };
type Fields = Record<string, unknown>;
type Rect = { top: number; bottom: number; left: number; right: number };

const api = 'https://open.feishu.cn/open-apis';
const tokenPattern = /^[A-Za-z0-9_-]{1,160}$/;
const maxRows = 50_000;
const maxColumns = 256;
const maxCells = 2_000_000;
const maxResponseBytes = 10 * 1024 * 1024;
const maxTotalBytes = 64 * 1024 * 1024;
const incomplete = () => err.state('飞书未返回完整的工作表数据，请重新更新。');
const changed = () => err.state('读取期间飞书工作表已变化，请重新更新。');
const tooLarge = () => err.state('飞书工作表超过单次读取大小限制，请拆分工作表后重试。');

function fields(value: unknown): Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw incomplete();
  return value as Fields;
}

function checkApiError(status: number, code: unknown, authenticating: boolean) {
  if (status === 429 || code === 99991400)
    throw err.state('飞书请求过于频繁，请稍后重新更新。');
  if (status >= 500) throw err.state('飞书服务暂时不可用，请稍后重试。');
  if (authenticating)
    throw err.state('飞书应用认证失败，请检查自建应用的 App ID 和 App Secret。');
  if (status === 403 || status === 401 || [91403, 131006, 1310213, 99991672, 99991679].includes(Number(code)))
    throw err.state('飞书应用无权读取此工作表，请检查应用的只读权限以及目标文档或知识库的访问权限。');
  if (status === 404 || [91402, 131005, 1310214, 1310249].includes(Number(code)))
    throw err.state('飞书工作表不存在或已删除，请核对来源链接。');
  throw err.state('飞书读取失败，请核对工作表链接与应用读取权限后重试。');
}

export function feishuColumnName(column: number): string {
  let label = '';
  while (column > 0) {
    column -= 1;
    label = String.fromCharCode(65 + column % 26) + label;
    column = Math.floor(column / 26);
  }
  return label;
}

function rectAddress(r: Rect) {
  return feishuColumnName(r.left) + r.top + ':' + feishuColumnName(r.right) + r.bottom;
}

function returnedRect(range: unknown, sheetId: string, requested: Rect): Rect {
  if (typeof range !== 'string' || !range.startsWith(sheetId + '!')) throw incomplete();
  const match = /^([A-Z]{1,3})([1-9]\d{0,7})(?::([A-Z]{1,3})([1-9]\d{0,7}))?$/.exec(range.slice(sheetId.length + 1));
  if (!match) throw incomplete();
  const column = (label: string) => Array.from(label).reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
  const r = { left: column(match[1]), top: Number(match[2]), right: column(match[3] ?? match[1]), bottom: Number(match[4] ?? match[2]) };
  if (r.top < requested.top || r.bottom > requested.bottom || r.left < requested.left || r.right > requested.right
      || r.top > r.bottom || r.left > r.right) throw incomplete();
  return r;
}

function scalar(value: unknown): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'boolean'
    || (typeof value === 'number' && Number.isFinite(value));
}

function readCell(value: unknown, row: number, column: number, projectCells: boolean): string {
  if (value === null) return '';
  if (scalar(value)) return String(value);
  const segments = Array.isArray(value) ? value : [value];
  const unsupported = () => err.state(`飞书单元格 ${feishuColumnName(column)}${row} 的内容格式无法完整读取，请改为文本或链接后重试。`);
  return segments.map((segment: unknown) => {
    if (typeof segment === 'string') return segment;
    if (!segment || typeof segment !== 'object' || Array.isArray(segment)) throw unsupported();
    const part = segment as Fields;
    if (projectCells && part.type === '#UNSUPPORT VALUE') return '飞书未返回此值';
    if (projectCells && part.type === 'embed-image') return '图片（见飞书原行）';
    if (projectCells && part.type === 'mention' && typeof part.link === 'string' && /^https?:\/\//.test(part.link))
      return part.text && part.text !== part.link ? `${part.text}（${part.link}）` : part.link;
    if (part.type === 'url' && typeof part.link === 'string' && part.link.trim()) {
      let label = part.text;
      if (part.texts != null) {
        if (!Array.isArray(part.texts)) throw unsupported();
        const formatted = part.texts.map(span => {
          const text = fields(span).text;
          if (typeof text !== 'string') throw unsupported();
          return text;
        }).join('');
        if (label && formatted !== label) throw unsupported();
        label = label || formatted;
      }
      if (label == null || (typeof label === 'string' && (!label.trim() || label === part.link))) return part.link;
      if (typeof label === 'string') return `${label}（${part.link}）`;
    }
    if ((part.type === 'text' || part.type === 'mention') && typeof part.text === 'string') return part.text;
    if (part.type === 'multipleValue' && Array.isArray(part.values) && part.values.every(scalar))
      return part.values.map(String).join('、');
    throw unsupported();
  }).join('');
}

export async function readFeishuSheet(source: Source, credentials: Credentials, fetcher: typeof fetch = fetch): Promise<FeishuSnapshot> {
  validateSource(source);
  return withFeishuApi(credentials, fetcher, 90_000, request => readFeishuGrid(source, request));
}

export async function readFeishuWorkbook(source: FeishuWorkbookSource, credentials: Credentials, fetcher: typeof fetch = fetch, projectCells = false) {
  validateWorkbookSource(source);
  return withFeishuApi(credentials, fetcher, 240_000, request => readFeishuWorkbookGrid(source, request, (grid, send, expected) => readFeishuGrid(grid, send, expected, projectCells)));
}

async function withFeishuApi<T>(credentials: Credentials, fetcher: typeof fetch, timeout: number, operation: (request: FeishuRequest) => Promise<T>): Promise<T> {
  if (!credentials?.appId?.trim() || !credentials?.appSecret?.trim())
    throw err.state('尚未配置完整的飞书自建应用 App ID 和 App Secret。');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  let received = 0;
  let requests = 0;
  let accessToken = '';
  async function request(path: string, authenticate = false): Promise<Fields> {
    if (++requests > 512) throw err.state('飞书工作表的稀疏区域超过单次读取请求上限，请拆分后重试。');
    const response = await fetcher(api + path, {
      method: authenticate ? 'POST' : 'GET',
      headers: authenticate ? { 'Content-Type': 'application/json' } : { Authorization: 'Bearer ' + accessToken },
      body: authenticate ? JSON.stringify({ app_id: credentials.appId, app_secret: credentials.appSecret }) : undefined,
      signal: controller.signal, redirect: 'error',
    });
    if (response.redirected || (response.status >= 300 && response.status < 400))
      throw err.state('飞书接口发生重定向，已停止读取。');
    if (response.status === 401 || response.status === 403 || response.status === 429 || response.status >= 500)
      checkApiError(response.status, undefined, authenticate);
    const declaredBytes = Number(response.headers.get('content-length'));
    if (declaredBytes > maxResponseBytes || declaredBytes + received > maxTotalBytes) throw tooLarge();
    if (!response.body) throw incomplete();
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        received += chunk.value.byteLength;
        if (size > maxResponseBytes || received > maxTotalBytes) throw tooLarge();
        chunks.push(chunk.value);
      }
    } finally {
      reader.releaseLock();
    }
    let body: Fields;
    try {
      body = fields(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size))));
    } catch {
      if (!response.ok) checkApiError(response.status, undefined, authenticate);
      throw incomplete();
    }
    if (!response.ok || body.code !== 0) checkApiError(response.status, body.code, authenticate);
    return body;
  }

  try {
    const auth = await request('/auth/v3/tenant_access_token/internal', true);
    if (typeof auth.tenant_access_token !== 'string' || !auth.tenant_access_token.trim() || /\s/.test(auth.tenant_access_token))
      throw err.state('飞书未返回有效的应用访问凭据，请检查应用设置。');
    accessToken = auth.tenant_access_token;
    return await operation(path => request(path));
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (controller.signal.aborted) throw err.state('读取飞书工作表超时，请稍后重试。');
    throw err.state('无法连接飞书开放平台或读取响应，请检查网络后重试。');
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

function validateSource(source: Source) {
  if (!source || !tokenPattern.test(source.sheetId ?? '') || Boolean(source.wikiToken) === Boolean(source.spreadsheetToken)
      || !tokenPattern.test(source.wikiToken ?? source.spreadsheetToken ?? ''))
    throw err.validation('飞书来源缺少有效的文档或工作表标识。');
}

/** Both transports read the same selected grid and verify its revision before returning. */
export async function readFeishuGrid(source: Source, request: FeishuRequest, expected?: Pick<FeishuWorkbookSheet,'index'|'title'|'hidden'|'rowCount'|'columnCount'>, projectCells = false): Promise<FeishuSnapshot> {
  validateSource(source);
  const token = await resolveFeishuDocumentToken(source, request);
  const sheetId = source.sheetId;
  async function metadata() {
    const result = await request(`/sheets/v3/spreadsheets/${token}/sheets/${sheetId}`);
    const sheet = fields(fields(result.data).sheet);
    if ((sheet.sheet_id !== undefined && sheet.sheet_id !== sheetId) || typeof sheet.title !== 'string') throw incomplete();
    // Feishu only returns grid_properties for a sheet. The official SDK marks resource_type optional.
    if (sheet.resource_type !== undefined && sheet.resource_type !== 'sheet')
      throw err.validation('仅支持飞书电子表格的普通工作表，请选择数据工作表。');
    const { row_count: rows, column_count: columns } = fields(sheet.grid_properties);
    if (expected && (sheet.sheet_id !== sheetId || sheet.title !== expected.title || sheet.hidden !== expected.hidden
        || sheet.index !== expected.index || rows !== expected.rowCount || columns !== expected.columnCount)) throw changed();
    if (typeof rows !== 'number' || typeof columns !== 'number' || !Number.isSafeInteger(rows)
        || !Number.isSafeInteger(columns) || rows < 1 || columns < 1) throw incomplete();
    if (rows > maxRows || columns > maxColumns || rows * columns > maxCells)
      throw err.state('飞书工作表超过 50000 行、256 列或 200 万个单元格的读取上限，请拆分后重试。');
    const merges: FeishuMerge[] = [];
    if (sheet.merges != null) {
      if (!Array.isArray(sheet.merges)) throw incomplete();
      for (const entry of sheet.merges) {
        const { start_row_index: startRow, end_row_index: endRow, start_column_index: startColumn, end_column_index: endColumn } = fields(entry);
        const inGrid = (index: unknown, limit: number): index is number => typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 && index < limit;
        if (!inGrid(startRow, rows) || !inGrid(endRow, rows) || !inGrid(startColumn, columns) || !inGrid(endColumn, columns)
            || endRow < startRow || endColumn < startColumn || (startRow === endRow && startColumn === endColumn)) throw incomplete();
        merges.push({ startRow, endRow, startColumn, endColumn });
      }
      merges.sort((a, b) => a.startRow - b.startRow || a.startColumn - b.startColumn || a.endRow - b.endRow || a.endColumn - b.endColumn);
    }
    return { title: sheet.title, rows, columns, merges };
  }

  let revision: number | undefined;
  function unpack(requested: Rect, into: string[][], data: Fields, page: Fields): Rect[] {
    const version = data.revision === undefined ? page.revision : data.revision;
    if ((data.spreadsheetToken !== undefined && data.spreadsheetToken !== token) || typeof version !== 'number'
        || !Number.isSafeInteger(version) || version < 0 || (page.revision !== undefined && page.revision !== version)) throw incomplete();
    if (revision !== undefined && revision !== version) throw changed();
    revision = version;
    // Feishu explicitly reports an empty range when the whole request contains no data.
    if (page.range === '' && (page.values == null || (Array.isArray(page.values) && !page.values.length)))
      return [];
    if ((page.majorDimension !== undefined && page.majorDimension !== 'ROWS') || !Array.isArray(page.values)) throw incomplete();
    const actual = returnedRect(page.range, sheetId, requested);
    const height = actual.bottom - actual.top + 1, width = actual.right - actual.left + 1;
    if (page.values.length > height) throw incomplete();
    const lengths = Array<number>(height).fill(0);
    let longest = 0;
    for (const [i, row] of page.values.entries()) {
      if (row === null) continue;
      if (!Array.isArray(row) || row.length > width) throw incomplete();
      lengths[i] = row.length;
      longest = Math.max(longest, row.length);
      for (const [j, cell] of row.entries()) {
        const value = readCell(cell, actual.top + i, actual.left + j, projectCells);
        if (!value) continue;
        const target = into[actual.top + i - 1];
        while (target.length < actual.left + j) target.push('');
        target[actual.left + j - 1] = value;
      }
    }
    if (!longest) throw incomplete();

    // The response range is the returned area. Only an explicitly empty range proves an uncovered area empty.
    // Verify whole edge bands, including the common unused columns of a ragged table, in one read each.
    const gaps: Rect[] = [];
    function gap(top: number, bottom: number, left: number, right: number) {
      if (top <= bottom && left <= right) gaps.push({ top, bottom, left, right });
    }
    gap(requested.top, actual.top - 1, requested.left, requested.right);
    gap(actual.bottom + 1, requested.bottom, requested.left, requested.right);
    gap(actual.top, actual.bottom, requested.left, actual.left - 1);
    gap(actual.top, actual.bottom, actual.left + longest, requested.right);
    for (let i = 0; i < height;) {
      const from = i, length = lengths[i++];
      while (i < height && lengths[i] === length) i++;
      gap(actual.top + from, actual.top + i - 1, actual.left + length, actual.left + longest - 1);
    }
    return gaps;
  }

  async function readRange(requested: Rect, into: string[][]) {
    const pending = [requested];
    const base = `/sheets/v2/spreadsheets/${token}/`;
    const options = 'valueRenderOption=UnformattedValue&dateTimeRenderOption=FormattedString';
    while (pending.length) {
      // Batch fragmented trailing cells so an uneven sheet does not require one HTTP request per row.
      const batch = pending.splice(0, 16);
      const ranges = batch.map(r => sheetId + '!' + rectAddress(r));
      const path = batch.length === 1 ? 'values/' + encodeURIComponent(ranges[0]) + '?' + options
        : 'values_batch_get?ranges=' + encodeURIComponent(ranges.join(',')) + '&' + options;
      const data = fields((await request(base + path)).data);
      const pages = batch.length === 1 ? [data.valueRange] : data.valueRanges;
      if (!Array.isArray(pages) || pages.length !== batch.length) throw incomplete();
      batch.forEach((r, i) => pending.push(...unpack(r, into, data, fields(pages[i]))));
    }
  }

  const before = await metadata();
  const rows: string[][] = Array.from({ length: before.rows }, () => []);
  const pageSize = Math.min(500, Math.floor(20_000 / before.columns));
  for (let start = 1; start <= before.rows; start += pageSize)
    await readRange({ top: start, bottom: Math.min(start + pageSize - 1, before.rows), left: 1, right: before.columns }, rows);
  const after = await metadata();
  if (after.title !== before.title || after.rows !== before.rows || after.columns !== before.columns
      || JSON.stringify(after.merges) !== JSON.stringify(before.merges)) throw changed();
  const anchor: string[][] = [[]];
  await readRange({ top: 1, bottom: 1, left: 1, right: 1 }, anchor);
  if ((anchor[0][0] ?? '') !== (rows[0][0] ?? '') || await resolveFeishuDocumentToken(source, request) !== token) throw changed();
  return { title: before.title, revision: String(revision), rows, ...(before.merges.length ? { merges: before.merges } : {}) };
}
