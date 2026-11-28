/*
 * 导出服务（B-03 / Q-03 / L-02 / T-14 / T-20）。
 * - 客户提报名单：字段白名单，默认排除手机/微信/采购价/议价/私人评价/内部备注；
 * - 最终合作名单：仅含有效确认（已撤销不混入）；客户版/内部交接版，
 *   内部版由调用方显式勾选联系方式与采购价；
 * - 包价用独立“报价组/包总价”呈现且只计一次，绝不复制到每个交付行重复累加；
 * - 公式注入保护：以 = + - @ Tab 回车开头的用户文本加前缀并按文本格式写入；
 *   金额等真正数值列仍按数值写出（程序侧校验；真实办公软件打开属 M8）；
 * - Excel(.xlsx) 优先，CSV 为简表补充（UTF-8 BOM，兼容 Excel 中文）。
 * 本文件为 M5（W3）新增；只读引用既有服务，不改公共计价/快照契约。
 */

import ExcelJS from "exceljs";
import type { Db } from "../db/connection.js";
import { err } from "../domain/errors.js";
import { getBatch } from "./submission-service.js";
import { getQuote } from "./quote-service.js";
import { listConfirmations } from "./confirmation-service.js";
import { getProject } from "./project-service.js";
import { getOpportunity, listDeliverables } from "./opportunity-service.js";
import { getCreator } from "./creator-service.js";
import type {
  ContentType,
  Platform,
  PricingMode,
  TaxBasis,
} from "../domain/types.js";

/* ---------- 本地展示映射（导出文本用，不新增公共类型） ---------- */

const platformLabels: Record<Platform, string> = {
  xiaohongshu: "小红书",
  douyin: "抖音",
  weibo: "微博",
  bilibili: "B站",
  wechat: "微信",
};

const contentTypeLabels: Record<ContentType, string> = {
  image_text: "图文",
  video: "视频",
  live: "直播",
  other: "其他",
};

const pricingModeLabels: Record<PricingMode, string> = {
  itemized: "单项明细",
  package: "打包报价",
};

const taxBasisLabels: Record<TaxBasis, string> = {
  inclusive: "含税",
  exclusive: "不含税",
  unknown: "税口径未知",
};

/* ---------- 公式注入保护（L-02） ---------- */

/** 以 = + - @ Tab CR 开头的文本视为潜在公式注入；加前缀并按文本格式写入。 */
const DANGEROUS_LEAD = /^[=+\-@\t\r\n]/;

export function sanitizeExportText(raw: unknown): string {
  const s = raw === null || raw === undefined ? "" : String(raw);
  return DANGEROUS_LEAD.test(s) ? `'${s}` : s;
}

/** 分 → 元（数值，保留两位）；null/undefined → null（未知，不凑 0）。 */
export function centsToYuanValue(cents: number | null | undefined): number | null {
  if (cents === null || cents === undefined) return null;
  return Math.round(cents) / 100;
}

/* ---------- 预览契约 ---------- */

export interface ExportPreviewInput {
  kind: "client" | "final";
  batchId?: string;
  projectId?: string;
  /** 内部交接版：显式包含联系方式/采购价（客户版恒为 false） */
  internal?: boolean;
  format?: "xlsx" | "csv";
}

export interface ExportPreview {
  kind: "client" | "final";
  format: "xlsx" | "csv";
  internal: boolean;
  columns: string[];
  rowCount: number;
  notes: string[];
}

/* ---------- 行模型 ---------- */

interface CellValue {
  text?: string;
  numeric?: number | null;
}

interface ExportRow {
  cells: CellValue[];
  /** 包价组：标记本行是一个打包报价组（包价只计一次） */
  packageGroup?: boolean;
}

interface ClientListInput {
  batchId: string;
}

interface FinalListInput {
  projectId: string;
  internal: boolean;
}

/* ---------- 客户提报名单（字段白名单） ---------- */

const CLIENT_COLUMNS = ["达人", "账号", "交付范围（形式×数量）", "对客价 / 待询价"];

function buildClientRows(db: Db, batchId: string): ExportRow[] {
  const batch = getBatch(db, batchId);
  if (!batch) throw err.notFound("提报批次不存在", { batchId });
  if (batch.status === "draft") {
    throw err.validation("草稿批次尚未锁定快照，不能导出；请先锁定批次", { status: batch.status });
  }

  const rows: ExportRow[] = [];
  for (const item of batch.items) {
    const snap = item.snapshot;
    const creatorName = snap?.creatorDisplayName ?? "";
    const accounts = (snap?.accountNicknames ?? []).join("、");
    const scope = (snap?.scope ?? [])
      .map((s) => `${contentTypeLabels[s.contentType]}×${s.quantity}`)
      .join("；");
    const price =
      item.clientPriceCents === null || item.clientPriceCents === undefined
        ? "待询价"
        : `¥${centsToYuanValue(item.clientPriceCents)!.toFixed(2)}`;
    rows.push({
      cells: [
        { text: sanitizeExportText(creatorName) },
        { text: sanitizeExportText(accounts) },
        { text: sanitizeExportText(scope) },
        { text: price },
      ],
    });
  }
  return rows;
}

/* ---------- 最终合作名单（仅有效确认；客户版/内部版） ---------- */

const FINAL_COLUMNS_CLIENT = [
  "达人",
  "账号（平台·昵称）",
  "主页",
  "交付范围（形式×数量）",
  "最终条件",
  "对客价",
  "税口径",
  "档期",
  "确认日期",
];

const FINAL_COLUMNS_INTERNAL_EXTRA = [
  "采购价（包价只计一次）",
  "报价轮次/方式",
  "客户确认依据",
  "达人侧依据",
  "对接联系人",
  "报价方",
];

interface AccountRef {
  nickname: string;
  platform: Platform | null;
  profileUrl: string | null;
}

function accountForDeliverable(db: Db, deliverableId: string): AccountRef | null {
  const row = db
    .prepare(
      `SELECT pa.nickname, pa.platform, pa.profile_url
       FROM deliverables d LEFT JOIN platform_accounts pa ON pa.id = d.account_id
       WHERE d.id = ?`,
    )
    .get(deliverableId) as
    | { nickname: string | null; platform: Platform | null; profile_url: string | null }
    | undefined;
  if (!row || !row.nickname) return null;
  return { nickname: row.nickname, platform: row.platform, profileUrl: row.profile_url };
}

function contactName(db: Db, contactId: string | null): string {
  if (!contactId) return "";
  const row = db.prepare("SELECT name, wechat, phone FROM contacts WHERE id = ?").get(contactId) as
    | { name: string; wechat: string | null; phone: string | null }
    | undefined;
  if (!row) return "";
  // 内部版才拼联系方式；调用方决定是否使用本返回
  return row.wechat ? `${row.name}（微信 ${row.wechat}）` : row.phone ? `${row.name}（${row.phone}）` : row.name;
}

function buildFinalRows(db: Db, projectId: string, internal: boolean): ExportRow[] {
  const project = getProject(db, projectId);
  if (!project) throw err.notFound("项目不存在", { projectId });

  // 收集项目下所有机会的有效确认（已撤销不混入）
  const oppRows = db
    .prepare("SELECT id FROM opportunities WHERE project_id = ? ORDER BY rowid")
    .all(projectId) as { id: string }[];

  const rows: ExportRow[] = [];
  for (const { id: oppId } of oppRows) {
    const opp = getOpportunity(db, oppId)!;
    const valid = listConfirmations(db, oppId).filter((c) => c.status === "confirmed");
    for (const cf of valid) {
      const quote = getQuote(db, cf.selectedQuoteId);
      if (!quote) continue;
      const creator = getCreator(db, opp.creatorId);
      const creatorName = cf.snapshot?.creatorDisplayName || creator?.displayName || "";

      // 账号与范围（按确认锁定的交付项）
      const accounts: AccountRef[] = [];
      const scopeParts: string[] = [];
      const delivs = listDeliverables(db, oppId);
      for (const did of cf.deliverableIds) {
        const d = delivs.find((x) => x.id === did);
        if (!d) continue;
        scopeParts.push(`${contentTypeLabels[d.contentType]}×${d.quantity}`);
        const acc = accountForDeliverable(db, did);
        if (acc && !accounts.some((a) => a.nickname === acc.nickname)) accounts.push(acc);
      }
      const accountText = accounts
        .map((a) => (a.platform ? `${platformLabels[a.platform]}·${a.nickname}` : a.nickname))
        .join("；");
      const profileUrls = accounts.map((a) => a.profileUrl).filter((u): u is string => Boolean(u));

      const clientPrice = centsToYuanValue(cf.clientPriceCents);
      const purchase = centsToYuanValue(
        quote.pricingMode === "package"
          ? quote.packageAmountCents
          : quote.lines
              .filter((l) => cf.deliverableIds.includes(l.deliverableId))
              .reduce((sum, l) => sum + l.lineAmountCents, 0),
      );

      const base: CellValue[] = [
        { text: sanitizeExportText(creatorName) },
        { text: sanitizeExportText(accountText) },
        { text: sanitizeExportText(profileUrls.join("；")) },
        { text: sanitizeExportText(scopeParts.join("；")) },
        { text: sanitizeExportText(cf.terms ?? "") },
        clientPrice === null ? { text: "待询价" } : { numeric: clientPrice },
        { text: taxBasisLabels[quote.taxBasis] },
        { text: sanitizeExportText(cf.schedule ?? "双方同意待定") },
        { text: cf.createdAt.slice(0, 10) },
      ];

      if (internal) {
        base.push(
          purchase === null ? { text: "待询价" } : { numeric: purchase },
          {
            text: `第${quote.revisionNo}轮 · ${pricingModeLabels[quote.pricingMode]}`,
          },
          { text: sanitizeExportText(cf.clientBasis ?? "") },
          { text: sanitizeExportText(cf.creatorBasis ?? "") },
          { text: sanitizeExportText(contactName(db, opp.primaryContactId)) },
          { text: sanitizeExportText(quote.providerName) },
        );
      }

      rows.push({ cells: base, packageGroup: quote.pricingMode === "package" });
    }
  }
  return rows;
}

/* ---------- 预览 ---------- */

export function previewExport(db: Db, input: ExportPreviewInput): ExportPreview {
  if (input.kind === "client") {
    if (!input.batchId) throw err.validation("客户提报导出需要 batchId");
    const rows = buildClientRows(db, input.batchId);
    return {
      kind: "client",
      format: input.format ?? "xlsx",
      internal: false,
      columns: CLIENT_COLUMNS,
      rowCount: rows.length,
      notes: [
        "客户版默认不含：手机、微信、采购价、议价记录、私人评价、内部备注。",
        "导出文件不等于已发送；外部发送后请在系统手动标记已提报。",
      ],
    };
  }

  if (!input.projectId) throw err.validation("最终名单导出需要 projectId");
  const internal = Boolean(input.internal);
  const rows = buildFinalRows(db, input.projectId, internal);
  return {
    kind: "final",
    format: input.format ?? "xlsx",
    internal,
    columns: internal ? [...FINAL_COLUMNS_CLIENT, ...FINAL_COLUMNS_INTERNAL_EXTRA] : FINAL_COLUMNS_CLIENT,
    rowCount: rows.length,
    notes: internal
      ? ["内部交接版显式包含采购价与联系方式，请勿外发客户。", "打包报价的包价只计一次，不按交付项拆分累加。"]
      : ["客户版不含采购价与联系方式；已撤销确认不进入名单。", "打包报价的包价只计一次，不按交付项拆分累加。"],
  };
}

/* ---------- 文件构建 ---------- */

function columnLabels(kind: "client" | "final", internal: boolean): string[] {
  if (kind === "client") return CLIENT_COLUMNS;
  return internal ? [...FINAL_COLUMNS_CLIENT, ...FINAL_COLUMNS_INTERNAL_EXTRA] : FINAL_COLUMNS_CLIENT;
}

function styleHeader(ws: ExcelJS.Worksheet, labels: string[]): void {
  const header = ws.getRow(1);
  labels.forEach((label, i) => {
    const cell = header.getCell(i + 1);
    cell.value = label;
    cell.font = { bold: true };
  });
  header.commit();
}

function writeRowsXlsx(ws: ExcelJS.Worksheet, rows: ExportRow[]): void {
  rows.forEach((row, rIdx) => {
    const excelRow = ws.getRow(rIdx + 2);
    row.cells.forEach((cell, cIdx) => {
      const target = excelRow.getCell(cIdx + 1);
      if (cell.numeric !== null && cell.numeric !== undefined) {
        target.value = cell.numeric;
        target.numFmt = "#,##0.00";
      } else {
        // 文本列强制文本格式，防止被 Excel 当公式执行（L-02）
        target.value = cell.text ?? "";
        target.numFmt = "@";
      }
    });
    excelRow.commit();
  });
}

async function buildXlsx(kind: "client" | "final", internal: boolean, rows: ExportRow[], sheetName: string): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName, { views: [{ state: "frozen", ySplit: 1 }] });
  const labels = columnLabels(kind, internal);
  styleHeader(ws, labels);
  ws.columns = labels.map((label) => ({ width: Math.max(12, label.length * 2 + 6) }));
  writeRowsXlsx(ws, rows);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

function csvEscape(text: string): string {
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function buildCsv(headers: string[], rows: ExportRow[]): string {
  const lines = [
    headers.map(csvEscape).join(","),
    ...rows.map((row) =>
      row.cells
        .map((cell) => {
          if (cell.numeric !== null && cell.numeric !== undefined) return cell.numeric.toFixed(2);
          return csvEscape(cell.text ?? "");
        })
        .join(","),
    ),
  ];
  return "﻿" + lines.join("\r\n"); // ﻿ = UTF-8 BOM，保证 Excel 正确识别中文
}

export interface ExportResult {
  buffer: Buffer;
  filename: string;
  contentType: string;
  rowCount: number;
}

export interface BuildExportInput extends ExportPreviewInput {}

export async function buildExport(db: Db, input: BuildExportInput): Promise<ExportResult> {
  const format = input.format ?? "xlsx";
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");

  if (input.kind === "client") {
    if (!input.batchId) throw err.validation("客户提报导出需要 batchId");
    const batch = getBatch(db, input.batchId)!;
    const rows = buildClientRows(db, input.batchId);
    const base = `${batch.name}-客户提报名单-${stamp}`;
    if (format === "csv") {
      return {
        buffer: Buffer.from(buildCsv(columnLabels("client", false), rows), "utf8"),
        filename: `${base}.csv`,
        contentType: "text/csv; charset=utf-8",
        rowCount: rows.length,
      };
    }
    const buffer = await buildXlsx("client", false, rows, "客户提报名单");
    return { buffer, filename: `${base}.xlsx`, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", rowCount: rows.length };
  }

  if (!input.projectId) throw err.validation("最终名单导出需要 projectId");
  const project = getProject(db, input.projectId)!;
  const internal = Boolean(input.internal);
  const rows = buildFinalRows(db, input.projectId, internal);
  const base = `${project.name}-${internal ? "内部交接名单" : "最终合作名单"}-${stamp}`;
  if (format === "csv") {
    return {
      buffer: Buffer.from(buildCsv(columnLabels("final", internal), rows), "utf8"),
      filename: `${base}.csv`,
      contentType: "text/csv; charset=utf-8",
      rowCount: rows.length,
    };
  }
  const buffer = await buildXlsx("final", internal, rows, internal ? "内部交接名单" : "最终合作名单");
  return { buffer, filename: `${base}.xlsx`, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", rowCount: rows.length };
}
