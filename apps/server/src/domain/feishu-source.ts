import {err} from './errors.js';
import {createHash} from 'node:crypto';

export function feishuSortSourceKey(workbookKey:string|null,syncedUrl:string|null):string|null{
  const identity=workbookKey||syncedUrl?.split('?')[0];
  return identity?createHash('sha256').update(identity).digest('hex'):null;
}

export function feishuSheetKind(title:string) {
  if (/供应商|机构库/.test(title)) return 'suppliers';
  if (/红黑榜|评价记录/.test(title)) return 'review';
  if (/优质达人|优质案例|笔记案例/.test(title)) return 'case';
  if (/提报/.test(title)) return 'submission';
  if (/合作/.test(title)) return 'cooperation';
  if (/达人|博主/.test(title)) return 'creators';
  return 'other';
}

/** A tab parameter only selects the initial view of the workbook. */
export function parseFeishuSource(input:unknown) {
  let link:URL;
  try {
    if (typeof input !== 'string' || input.length > 2048) throw Error();
    link = new URL(input.trim());
    if (link.protocol !== 'https:' || !/^(?:[a-z0-9-]+\.)+feishu\.cn$/.test(link.hostname)
      || link.port || link.username || link.password) throw Error();
  } catch { throw err.validation('请填写飞书电子表格或知识库工作表的 HTTPS 链接'); }
  const match = /^\/(wiki|sheets)\/([a-zA-Z0-9_-]{3,160})\/?$/.exec(link.pathname);
  const sheet = link.searchParams.getAll('sheet');
  if (!match || sheet.length > 1 || (sheet.length && !/^[a-zA-Z0-9_-]{1,100}$/.test(sheet[0])))
    throw err.validation('请复制飞书电子表格的完整链接');
  const sheetId = sheet[0];
  return {url:link.origin+'/'+match[1]+'/'+match[2]+(sheetId?'?sheet='+sheetId:''), sheetId,
    ...(match[1] === 'wiki' ? {wikiToken:match[2]} : {spreadsheetToken:match[2]})};
}
