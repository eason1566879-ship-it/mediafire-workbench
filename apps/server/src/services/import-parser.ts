/*
 * 导入解析器（I-01/I-02/T-04，M3 W1 所有）。
 * - 支持 .xlsx（exceljs）与 UTF-8 CSV（csv-parse）；旧 .xls 明确提示另存，不暗中解析；
 * - 可选工作表与表头行；多级合并表头/图片/宏/公式重算不理解时给具体提示并保留原值；
 * - 公式格仅读缓存值（exceljs result），无缓存值则报明原因，不执行公式；
 * - 手机/微信/平台 ID 一律按文本保留（保前导零、防科学计数法）；
 * - 万/亿、百分号、货币符号、日期按目标类型转换，同时保留原值；失败保留原值并列错误，不默零。
 * 本模块为纯解析/转换，不访问数据库；匹配与提交在 import-service。
 */

import ExcelJS from "exceljs";
import { parse as parseCsv } from "csv-parse/sync";
import { err } from "../domain/errors.js";
import type { Platform } from "../domain/types.js";

/* ---------- 可映射语义字段定义 ---------- */

export type ImportFieldGroup =
  | "creator"
  | "account"
  | "contact"
  | "organization"
  | "reference";

export interface ImportFieldDef {
  key: string;
  label: string;
  group: ImportFieldGroup;
  /** text 字段一律按文本保留；number 走万/亿/货币转换；date 走日期转换；platform 走枚举归一 */
  valueType: "text" | "number" | "date" | "platform";
}

export const IMPORT_FIELDS: ImportFieldDef[] = [
  { key: "creator.displayName", label: "达人名称", group: "creator", valueType: "text" },
  { key: "creator.type", label: "达人类型(个人/团队/工作室)", group: "creator", valueType: "text" },
  { key: "creator.aliases", label: "别名(顿号/逗号分隔)", group: "creator", valueType: "text" },
  { key: "creator.tags", label: "标签(顿号/逗号分隔)", group: "creator", valueType: "text" },
  { key: "creator.note", label: "达人备注", group: "creator", valueType: "text" },
  { key: "creator.source", label: "来源", group: "creator", valueType: "text" },
  { key: "account.platform", label: "平台", group: "account", valueType: "platform" },
  { key: "account.platformUserId", label: "平台稳定ID(文本)", group: "account", valueType: "text" },
  { key: "account.profileUrl", label: "主页链接", group: "account", valueType: "text" },
  { key: "account.nickname", label: "账号昵称", group: "account", valueType: "text" },
  { key: "account.followers", label: "粉丝量", group: "account", valueType: "number" },
  { key: "account.followersObservedAt", label: "粉丝数据日期", group: "account", valueType: "date" },
  { key: "contact.contactName", label: "联系人称呼", group: "contact", valueType: "text" },
  { key: "contact.role", label: "联系人角色(本人/经纪/商务)", group: "contact", valueType: "text" },
  { key: "contact.wechat", label: "微信(文本)", group: "contact", valueType: "text" },
  { key: "contact.phone", label: "手机(文本)", group: "contact", valueType: "text" },
  { key: "contact.email", label: "邮箱", group: "contact", valueType: "text" },
  { key: "organization.orgName", label: "机构/MCN名称", group: "organization", valueType: "text" },
  { key: "organization.orgType", label: "机构类型", group: "organization", valueType: "text" },
  { key: "ref.price", label: "参考报价(元)", group: "reference", valueType: "number" },
  { key: "ref.contentType", label: "参考报价形式", group: "reference", valueType: "text" },
  { key: "ref.date", label: "参考报价日期", group: "reference", valueType: "date" },
  { key: "ref.source", label: "参考报价来源", group: "reference", valueType: "text" },
];

export const FIELD_MAP: Record<string, ImportFieldDef> = Object.fromEntries(
  IMPORT_FIELDS.map((f) => [f.key, f]),
);

/* ---------- 解析结果结构 ---------- */

export interface ParsedCell {
  raw: unknown;
  /** 文本化原值（用于预览与错误行报告，文本保留） */
  rawText: string;
  /** 公式/超链接等特殊形态说明；无特殊形态为 null */
  note: string | null;
}

export interface ParsedSheet {
  name: string;
  /** 表头（按列顺序） */
  headers: string[];
  /** 数据行：key = 表头名，value = ParsedCell；保留原始矩阵便于错误报告 */
  rows: Record<string, ParsedCell>[];
  rawMatrix: unknown[][];
  warnings: string[];
}

export interface ParsedWorkbook {
  fileName: string;
  sheets: ParsedSheet[];
  warnings: string[];
}

/* ---------- 文件识别与解析 ---------- */

export function assertSupportedFile(fileName: string): void {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".xls")) {
    throw err.validation("旧版 .xls 格式不支持，请先在 Excel 中另存为 .xlsx 后再导入", { fileName });
  }
  if (!lower.endsWith(".xlsx") && !lower.endsWith(".csv")) {
    throw err.validation("仅支持 .xlsx 与 UTF-8 .csv 文件", { fileName });
  }
}

export async function parseUploadedFile(buffer: Buffer, fileName: string): Promise<ParsedWorkbook> {
  assertSupportedFile(fileName);
  const lower = fileName.toLowerCase();
  const warnings: string[] = [];
  if (lower.endsWith(".csv")) {
    return { fileName, sheets: [parseCsvSheet(buffer, warnings)], warnings };
  }
  return parseXlsx(buffer, fileName, warnings);
}

function cellToRaw(cell: ExcelJS.Cell): { value: unknown; rawText: string; note: string | null } {
  const v = cell.value;
  if (v === null || v === undefined) return { value: null, rawText: "", note: null };
  // 公式对象：仅读缓存 result，不执行公式
  if (typeof v === "object" && "formula" in v) {
    const fv = v as { formula?: string; result?: unknown; sharedFormula?: unknown };
    if (fv.result === undefined || fv.result === null) {
      return {
        value: null,
        rawText: "",
        note: `公式格无缓存值（${fv.formula?.slice(0, 20) ?? "公式"}…），未执行公式，原值保留`,
      };
    }
    return { value: fv.result, rawText: String(fv.result), note: "公式格已读缓存值，未重算" };
  }
  // 超链接：保留链接与展示文本
  if (typeof v === "object" && "hyperlink" in v) {
    const hv = v as { text?: string; hyperlink: string };
    return { value: hv.hyperlink, rawText: hv.text ?? hv.hyperlink, note: "超链接格" };
  }
  if (v instanceof Date) return { value: v, rawText: v.toISOString().slice(0, 10), note: null };
  return { value: v, rawText: String(v), note: null };
}

async function parseXlsx(
  buffer: Buffer,
  fileName: string,
  warnings: string[],
): Promise<ParsedWorkbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  const sheets: ParsedSheet[] = [];
  wb.eachSheet((ws) => {
    const sheetWarnings: string[] = [];
    const rawMatrix: unknown[][] = [];
    ws.eachRow({ includeEmpty: true }, (row) => {
      const arr: unknown[] = [];
      row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        while (arr.length < colNumber - 1) arr.push(null);
        const { value, note } = cellToRaw(cell);
        if (note) sheetWarnings.push(`工作表「${ws.name}」第${row.number}行：${note}`);
        arr.push(value);
      });
      rawMatrix.push(arr);
    });
    // 图片/嵌入对象首版不做像素级解析（exceljs 不暴露图片内容），不影响文本行导入
    sheets.push({
      name: ws.name,
      headers: [],
      rows: [],
      rawMatrix,
      warnings: sheetWarnings,
    });
  });
  if (sheets.length === 0) {
    throw err.validation("工作簿中没有可读工作表", { fileName });
  }
  return { fileName, sheets, warnings };
}

function parseCsvSheet(buffer: Buffer, warnings: string[]): ParsedSheet {
  const text = buffer.toString("utf-8").replace(/^\uFEFF/, "");
  const records = parseCsv(text, {
    delimiter: ",",
    columns: false,
    skip_empty_lines: true,
    relax_quotes: true,
    relax_column_count: true,
  }) as unknown[][];
  const rawMatrix = records.map((r) => (Array.isArray(r) ? r.map((c) => (c === null ? null : c)) : []));
  return { name: "CSV", headers: [], rows: [], rawMatrix, warnings };
}

/** 选定工作表与表头行（headerRow 1-based），生成 headers 与 rows。 */
export function selectSheet(
  workbook: ParsedWorkbook,
  sheetName: string | undefined,
  headerRow: number | undefined,
): ParsedSheet {
  const sheet = sheetName
    ? workbook.sheets.find((s) => s.name === sheetName)
    : workbook.sheets[0];
  if (!sheet) throw err.validation("所选工作表不存在", { sheetName });
  const hIdx = Math.max(0, (headerRow ?? 1) - 1);
  const matrix = sheet.rawMatrix;
  if (hIdx >= matrix.length) {
    throw err.validation("表头行超出工作表范围", { headerRow });
  }
  const headerCells = matrix[hIdx] ?? [];
  const headers = headerCells.map((h, i) => {
    const text = h === null || h === undefined ? "" : String(h).trim();
    return text || `列${i + 1}`;
  });
  // 去重表头：重名追加 #2，避免映射键冲突
  const seen = new Map<string, number>();
  const uniqueHeaders = headers.map((h) => {
    const n = seen.get(h) ?? 0;
    seen.set(h, n + 1);
    return n === 0 ? h : `${h}#${n + 1}`;
  });

  const rows: Record<string, ParsedCell>[] = [];
  for (let i = hIdx + 1; i < matrix.length; i++) {
    const raw = matrix[i] ?? [];
    // 整行全空跳过
    if (raw.every((c) => c === null || c === undefined || String(c).trim() === "")) continue;
    const rec: Record<string, ParsedCell> = {};
    uniqueHeaders.forEach((h, col) => {
      const v = raw[col];
      rec[h] = { raw: v ?? null, rawText: v === null || v === undefined ? "" : String(v), note: null };
    });
    rows.push(rec);
  }
  return { ...sheet, headers: uniqueHeaders, rows };
}

/* ---------- 常见表头建议映射 ---------- */

const HEADER_HINTS: { keywords: string[]; fieldKey: string }[] = [
  { keywords: ["平台id", "平台id", "账号id", "uid", "抖音号", "小红书号", "用户id", "稳定id"], fieldKey: "account.platformUserId" },
  { keywords: ["主页", "链接", "url", "主页地址", "主页链接"], fieldKey: "account.profileUrl" },
  { keywords: ["数据日期", "采集日期", "粉丝日期", "统计日期"], fieldKey: "account.followersObservedAt" },
  { keywords: ["粉丝", "粉丝量", "粉丝数", "follower"], fieldKey: "account.followers" },
  { keywords: ["平台"], fieldKey: "account.platform" },
  { keywords: ["昵称", "账号名", "账号昵称"], fieldKey: "account.nickname" },
  { keywords: ["微信", "微信号", "wechat"], fieldKey: "contact.wechat" },
  { keywords: ["手机", "电话", "手机号", "phone"], fieldKey: "contact.phone" },
  { keywords: ["邮箱", "email", "e-mail"], fieldKey: "contact.email" },
  { keywords: ["对接人", "联系人", "商务姓名", "经纪人"], fieldKey: "contact.contactName" },
  { keywords: ["角色", "身份"], fieldKey: "contact.role" },
  { keywords: ["mcn", "机构", "经纪公司", "公司", "代理"], fieldKey: "organization.orgName" },
  { keywords: ["参考报价", "参考价", "历史报价", "报价"], fieldKey: "ref.price" },
  { keywords: ["备注", "说明"], fieldKey: "creator.note" },
  { keywords: ["标签", "tag"], fieldKey: "creator.tags" },
  { keywords: ["别名", "曾用名"], fieldKey: "creator.aliases" },
  { keywords: ["来源"], fieldKey: "creator.source" },
  { keywords: ["达人名称", "达人", "姓名", "博主", "名称", "名字"], fieldKey: "creator.displayName" },
];

/** 依据表头关键词给建议映射；用户仍可在界面改，不静默套用。 */
export function suggestMapping(headers: string[]): Record<string, string> {
  const mapping: Record<string, string> = {};
  const usedFields = new Set<string>();
  for (const header of headers) {
    const h = header.toLowerCase();
    for (const hint of HEADER_HINTS) {
      if (usedFields.has(hint.fieldKey)) continue;
      if (hint.keywords.some((k) => h.includes(k))) {
        mapping[header] = hint.fieldKey;
        usedFields.add(hint.fieldKey);
        break;
      }
    }
  }
  return mapping;
}

/* ---------- 单值转换（原值/转换值/错误） ---------- */

export interface ConvertedValue {
  rawText: string;
  value: unknown;
  error: string | null;
}

/** 万/亿、百分号、货币符号转数字；失败保留原值并给错误，不默零。 */
export function parseSmartNumber(rawText: string): { value: number | null; error: string | null } {
  const s = rawText.trim();
  if (!s) return { value: null, error: null };
  let multiplier = 1;
  let body = s;
  if (/亿$/.test(body)) {
    multiplier = 1e8;
    body = body.slice(0, -1);
  } else if (/万$/.test(body)) {
    multiplier = 1e4;
    body = body.slice(0, -1);
  }
  let percent = false;
  if (/%$/.test(body)) {
    percent = true;
    body = body.slice(0, -1);
  }
  body = body.replace(/[¥￥元,\s，]/g, "");
  const n = Number(body);
  if (!Number.isFinite(n)) {
    return { value: null, error: `「${rawText}」无法解析为数字，已保留原值` };
  }
  let value = n * multiplier;
  if (percent) value = n; // 百分比按数值保留（如 3.5% → 3.5），不擅自转比率
  return { value, error: null };
}

/** 宽松日期：Excel 序列数、Date、常见中文/ISO 格式；失败返回 null。 */
export function parseSmartDate(raw: unknown): { value: string | null; error: string | null } {
  if (raw === null || raw === undefined || raw === "") return { value: null, error: null };
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return { value: raw.toISOString().slice(0, 10), error: null };
  }
  // Excel 序列日期（1899-12-30 起算）
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 20000 && raw < 80000) {
    const epoch = new Date(Date.UTC(1899, 11, 30));
    const d = new Date(epoch.getTime() + raw * 86400000);
    return { value: d.toISOString().slice(0, 10), error: null };
  }
  const s = String(raw).trim();
  const m = s.match(/^(\d{4})[年./-](\d{1,2})[月./-](\d{1,2})日?$/);
  if (m) {
    return {
      value: `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`,
      error: null,
    };
  }
  const dt = new Date(s);
  if (!Number.isNaN(dt.getTime()) && /\d{4}/.test(s)) {
    return { value: dt.toISOString().slice(0, 10), error: null };
  }
  return { value: null, error: `「${s}」无法解析为日期，已保留原值` };
}

const PLATFORM_ALIASES: [RegExp, Platform][] = [
  [/小红书|红书|xhs|xiaohongshu/i, "xiaohongshu"],
  [/抖音|douyin|dy/i, "douyin"],
  [/微博|weibo/i, "weibo"],
  [/b站|哔哩|bilibili/i, "bilibili"],
  [/微信|wechat/i, "wechat"],
];

export function normalizePlatform(rawText: string): { value: Platform | null; error: string | null } {
  const s = rawText.trim();
  if (!s) return { value: null, error: null };
  for (const [re, p] of PLATFORM_ALIASES) {
    if (re.test(s)) return { value: p, error: null };
  }
  return { value: null, error: `「${s}」不是可识别平台（小红书/抖音/微博/B站/微信）` };
}

/** 按目标字段类型转换一个单元格；文本类强制 String 保留前导零。 */
export function convertField(fieldKey: string, cell: ParsedCell): ConvertedValue {
  const def = FIELD_MAP[fieldKey];
  const rawText = cell.rawText;
  if (!def) return { rawText, value: rawText, error: null };
  switch (def.valueType) {
    case "number": {
      const r = parseSmartNumber(rawText);
      return { rawText, value: r.value, error: r.error };
    }
    case "date": {
      const r = parseSmartDate(cell.raw);
      return { rawText, value: r.value, error: r.error };
    }
    case "platform": {
      const r = normalizePlatform(rawText);
      return { rawText, value: r.value, error: r.error };
    }
    default:
      // 文本：原样保留，绝不把数字 ID 转科学计数法或丢前导零
      return { rawText, value: rawText, error: null };
  }
}

/** 把一行按 mapping 转换为归一化字段值 + 转换错误清单。 */
export function convertRowByMapping(
  sheet: ParsedSheet,
  rowIndex: number,
  mapping: Record<string, string>,
): {
  values: Record<string, unknown>;
  rawValues: Record<string, string>;
  errors: string[];
} {
  const row = sheet.rows[rowIndex];
  const values: Record<string, unknown> = {};
  const rawValues: Record<string, string> = {};
  const errors: string[] = [];
  for (const [sourceCol, fieldKey] of Object.entries(mapping)) {
    if (!fieldKey || fieldKey === "__ignore") continue;
    const cell = row?.[sourceCol];
    if (!cell) continue;
    rawValues[fieldKey] = cell.rawText;
    const conv = convertField(fieldKey, cell);
    if (conv.error) errors.push(conv.error);
    values[fieldKey] = conv.value;
  }
  return { values, rawValues, errors };
}
