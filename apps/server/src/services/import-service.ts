/*
 * 导入服务（I-02/I-04/I-05/T-04~T-07，M3 W1 所有）。
 * - 预览不落正式数据：逐行分类 new/match/suspected_duplicate/unchanged/error；
 * - 匹配口径：同平台稳定ID=确定匹配；规范化主页=高可信；同名/同微信手机=仅疑似，不自动合并；
 *   两个强身份字段冲突=阻止该行；
 * - 提交：选中有效行一次事务；默认仅补空，空单元格不清空，旧日期指标不覆盖较新指标；
 *   幂等键防重复提交；记录 import_batches / import_source_rows（文件名/工作表/行号/原值/时间）。
 * 说明：参考报价在冻结 schema 的 creators/accounts 上无独立列，暂存于导入原始行追溯，
 *       不臆造字段、不并入备注（已作为契约缺口报主控）。
 */

import type { Db } from "../db/connection.js";
import { err } from "../domain/errors.js";
import { newId, nowIso } from "../domain/ids.js";
import { withIdempotency } from "./idempotency.js";
import { createCreator, getCreator, addAccount, assertAccountIdentityFree } from "./creator-service.js";
import {
  createContact,
  getContact,
  createOrganization,
  getOrganization,
  linkRelationship,
  findContactByChannel,
} from "./contact-service.js";
import { setFieldValue, getDefinition } from "./custom-field-service.js";
import { insertReferenceQuotes } from "./reference-quote-service.js";
import { yuanToCents } from "../domain/money.js";
import {
  convertRowByMapping,
  type ParsedSheet,
} from "./import-parser.js";
import type { CreatorDTO, Platform } from "../domain/types.js";

/* ---------- 预览缓存（本地单用户；重启后需重新上传，不写正式数据） ---------- */

export type RowClassification =
  | "new"
  | "match"
  | "suspected_duplicate"
  | "unchanged"
  | "error";

export interface PreviewRowDTO {
  rowNo: number;
  classification: RowClassification;
  fields: Record<string, unknown>;
  rawValues: Record<string, string>;
  errors?: string[];
  matchedCreatorId?: string;
  matchSignal?: "puid" | "profile_url" | "name" | "contact";
}

export interface PreviewDTO {
  previewId: string;
  fileName: string | null;
  sheetName: string | null;
  rows: PreviewRowDTO[];
}

interface PreviewContext {
  previewId: string;
  fileName: string | null;
  sheetName: string | null;
  headerRow: number;
  mapping: Record<string, string>;
  rows: PreviewRowDTO[];
  createdAt: string;
}

const previewCache = new Map<string, PreviewContext>();

export function dropPreview(previewId: string): void {
  previewCache.delete(previewId);
}

/* ---------- 归一化 ---------- */

function normName(s: string | undefined | null): string {
  return (s ?? "")
    .toLowerCase()
    .replace(/[\s　·・.\-_/\\()（）\[\]【】,，。!！?？]/g, "");
}

function normUrl(s: string | undefined | null): string {
  if (!s) return "";
  return s
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("?")[0]
    .replace(/\/+$/, "");
}

interface MatchHit {
  creatorId: string;
  accountId?: string;
  signal: "puid" | "profile_url";
}

function findPuidMatch(db: Db, platform: Platform, puid: string): MatchHit | undefined {
  const row = db
    .prepare(
      "SELECT creator_id, id FROM platform_accounts WHERE platform = ? AND platform_user_id = ?",
    )
    .get(platform, puid) as { creator_id: string; id: string } | undefined;
  return row ? { creatorId: row.creator_id, accountId: row.id, signal: "puid" } : undefined;
}

function findProfileMatch(db: Db, platform: Platform, url: string): MatchHit | undefined {
  const target = normUrl(url);
  if (!target) return undefined;
  const rows = db
    .prepare("SELECT creator_id, id, profile_url FROM platform_accounts WHERE platform = ?")
    .all(platform) as { creator_id: string; id: string; profile_url: string | null }[];
  for (const r of rows) {
    if (r.profile_url && normUrl(r.profile_url) === target) {
      return { creatorId: r.creator_id, accountId: r.id, signal: "profile_url" };
    }
  }
  return undefined;
}

function findByName(db: Db, name: string): string | undefined {
  const target = normName(name);
  if (!target) return undefined;
  const rows = db.prepare("SELECT id, display_name FROM creators WHERE archived = 0").all() as {
    id: string;
    display_name: string;
  }[];
  const hit = rows.find((r) => normName(r.display_name) === target);
  return hit?.id;
}

/* ---------- 预览 ---------- */

export interface PreviewInput {
  fileName?: string;
  sheetName?: string;
  headerRow?: number;
  mapping: Record<string, string>;
  /** 已由解析器选好的工作表（含 rows/headers），服务端只做转换与匹配 */
  sheet: ParsedSheet;
}

export function previewImport(db: Db, input: PreviewInput): PreviewDTO {
  if (!input.mapping || Object.keys(input.mapping).length === 0) {
    throw err.validation("请至少完成一个字段映射");
  }
  const rows: PreviewRowDTO[] = [];

  for (let i = 0; i < input.sheet.rows.length; i++) {
    const rowNo = i + 1;
    const { values, rawValues, errors } = convertRowByMapping(input.sheet, i, input.mapping);
    const get = (k: string) => (values[k] === undefined ? null : (values[k] as string | null));

    const displayName = (get("creator.displayName") ?? "").trim();
    const nickname = (get("account.nickname") ?? "").trim();
    const puid = (get("account.platformUserId") ?? "").trim();
    const profileUrl = (get("account.profileUrl") ?? "").trim();
    const platform = values["account.platform"] as Platform | null;
    const wechat = (get("contact.wechat") ?? "").trim();
    const phone = (get("contact.phone") ?? "").trim();

    // 行级基础校验
    if (!displayName && !nickname && !puid) {
      errors.push("缺少达人名称或账号昵称/平台ID，无法识别一行");
    }

    let matchHit: MatchHit | undefined;
    let classification: RowClassification = "new";
    let matchedCreatorId: string | undefined;
    let matchSignal: PreviewRowDTO["matchSignal"];

    // 强身份冲突：puid 命中一个主体，规范化主页命中另一个主体 → 阻止该行
    if (platform && puid) matchHit = findPuidMatch(db, platform, puid);
    const profileHit = platform && profileUrl ? findProfileMatch(db, platform, profileUrl) : undefined;
    if (matchHit && profileHit && matchHit.creatorId !== profileHit.creatorId) {
      errors.push(
        "平台稳定ID与主页链接指向不同达人，强身份字段冲突，需人工选择，不自动覆盖",
      );
    } else if (matchHit) {
      matchedCreatorId = matchHit.creatorId;
      matchSignal = matchHit.signal;
      classification = "match";
    } else if (profileHit) {
      matchedCreatorId = profileHit.creatorId;
      matchSignal = "profile_url";
      classification = "match";
    } else {
      // 同名 / 同微信手机 → 仅疑似，不自动合并
      const nameHit = displayName ? findByName(db, displayName) : undefined;
      const contactHit = findContactByChannel(db, { wechat, phone });
      if (nameHit || contactHit) {
        classification = "suspected_duplicate";
        matchedCreatorId = nameHit;
        matchSignal = nameHit ? "name" : "contact";
      }
    }

    rows.push({
      rowNo,
      classification: errors.length > 0 ? "error" : classification,
      fields: values,
      rawValues,
      errors: errors.length > 0 ? errors : undefined,
      matchedCreatorId,
      matchSignal,
    });
  }

  const previewId = newId("pv");
  const ctx: PreviewContext = {
    previewId,
    fileName: input.fileName ?? null,
    sheetName: input.sheetName ?? null,
    headerRow: input.headerRow ?? 1,
    mapping: input.mapping,
    rows,
    createdAt: nowIso(),
  };
  previewCache.set(previewId, ctx);
  return { previewId, fileName: ctx.fileName, sheetName: ctx.sheetName, rows };
}

/* ---------- 提交 ---------- */

export interface ImportCommitResult {
  created: number;
  updated: number;
  skipped: number;
  errors: { rowNo: number; reason: string }[];
  batchId: string;
}

export interface CommitInput {
  previewId: string;
  selectedRowNos: number[];
  idempotencyKey?: string;
}

export function commitImport(db: Db, input: CommitInput): ImportCommitResult {
  return withIdempotency(db, input.idempotencyKey, () => {
    const ctx = previewCache.get(input.previewId);
    if (!ctx) throw err.validation("预览不存在或已过期，请重新上传文件", { previewId: input.previewId });

    const created: number[] = [];
    const updated: number[] = [];
    const skipped: number[] = [];
    const errors: { rowNo: number; reason: string }[] = [];
    let batchId = "";

    const tx = db.transaction(() => {
      batchId = newId("ib");
      db.prepare(
        `INSERT INTO import_batches (id, file_name, sheet_name, header_row, mapping, result, status, created_at, committed_at)
         VALUES (?, ?, ?, ?, ?, NULL, 'committed', ?, ?)`,
      ).run(
        batchId,
        ctx.fileName,
        ctx.sheetName,
        ctx.headerRow,
        JSON.stringify(ctx.mapping),
        nowIso(),
        nowIso(),
      );

      const selected = new Set(input.selectedRowNos ?? []);
      for (const row of ctx.rows) {
        if (!selected.has(row.rowNo)) {
          skipped.push(row.rowNo);
          continue;
        }
        try {
          if (row.classification === "error") {
            errors.push({ rowNo: row.rowNo, reason: row.errors?.join("；") ?? "错误行" });
            continue;
          }
          if (row.classification === "suspected_duplicate") {
            errors.push({
              rowNo: row.rowNo,
              reason: "疑似重复，需人工合并确认，本次不自动写入",
            });
            continue;
          }
          if (row.classification === "unchanged") {
            skipped.push(row.rowNo);
            continue;
          }

          let entityId: string;
          let entityType: "creator" | "account" = "creator";

          if (row.classification === "new") {
            entityId = createImportedCreator(db, row);
            created.push(row.rowNo);
          } else if (row.classification === "match" && row.matchedCreatorId) {
            applyOnlyFillEmpty(db, row);
            entityId = row.matchedCreatorId;
            updated.push(row.rowNo);
          } else {
            skipped.push(row.rowNo);
            continue;
          }

          // 自定义字段映射（cf:<fieldId>）
          applyCustomFields(db, row, entityId);

          // 参考报价（Q-01）：与达人/账号同事务写入，失败整体回滚；缺值不转零，不臆造
          applyReferenceQuote(db, row, entityId);

          db.prepare(
            `INSERT INTO import_source_rows (id, batch_id, source_row_no, entity_type, entity_id, raw_values, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            newId("isr"),
            batchId,
            row.rowNo,
            entityType,
            entityId,
            JSON.stringify(row.rawValues),
            nowIso(),
          );
        } catch (e) {
          // 单行失败整体回滚（事务内抛出）；此处仅汇总，真正拦截靠 tx 抛出
          if (e instanceof Error) errors.push({ rowNo: row.rowNo, reason: e.message });
          throw e;
        }
      }

      db.prepare("UPDATE import_batches SET result = ? WHERE id = ?").run(
        JSON.stringify({
          created: created.length,
          updated: updated.length,
          skipped: skipped.length,
          errors,
        }),
        batchId,
      );
    });
    tx();

    previewCache.delete(input.previewId);
    return {
      created: created.length,
      updated: updated.length,
      skipped: skipped.length,
      errors,
      batchId,
    };
  });
}

function val(row: PreviewRowDTO, key: string): string {
  const v = row.fields[key];
  return v === null || v === undefined ? "" : String(v).trim();
}

function createImportedCreator(db: Db, row: PreviewRowDTO): string {
  const displayName = val(row, "creator.displayName") || val(row, "account.nickname");
  if (!displayName) throw err.validation("缺少达人名称", { rowNo: row.rowNo });

  const platform = row.fields["account.platform"] as Platform | null;
  const puid = val(row, "account.platformUserId");
  const profileUrl = val(row, "account.profileUrl");
  const nickname = val(row, "account.nickname");
  const followers = row.fields["account.followers"] as number | null;
  const followersObservedAt = val(row, "account.followersObservedAt") || null;

  const accounts =
    puid || profileUrl || nickname || platform
      ? [
          {
            platform: platform ?? "xiaohongshu",
            platformUserId: puid || null,
            profileUrl: profileUrl || null,
            nickname: nickname || displayName,
            followers: followers ?? null,
            followersObservedAt,
          },
        ]
      : [];

  const aliases = splitList(val(row, "creator.aliases"));
  const tags = splitList(val(row, "creator.tags"));

  const creator = createCreator(db, {
    displayName,
    aliases,
    tags,
    note: val(row, "creator.note") || null,
    source: val(row, "creator.source") || null,
    assetStatus: "library",
    accounts,
  });

  linkContactAndOrg(db, row, creator.id);
  return creator.id;
}

/** match 行：仅补空；不清空已有值；粉丝按采集日期比较，旧日期不覆盖较新指标。 */
function applyOnlyFillEmpty(db: Db, row: PreviewRowDTO): void {
  const creatorId = row.matchedCreatorId!;
  const creator = getCreator(db, creatorId)!;

  // 主体字段仅补空（displayName 非空不可清；备注/标签/别名补空）
  if (!creator.note && val(row, "creator.note")) {
    db.prepare("UPDATE creators SET note = ?, updated_at = ? WHERE id = ?").run(
      val(row, "creator.note"),
      nowIso(),
      creatorId,
    );
  }

  const platform = row.fields["account.platform"] as Platform | null;
  const puid = val(row, "account.platformUserId");
  const profileUrl = val(row, "account.profileUrl");
  const nickname = val(row, "account.nickname");
  const followers = row.fields["account.followers"] as number | null;
  const importedDate = val(row, "account.followersObservedAt") || null;

  // 找目标账号：puid 命中的账号；否则同平台第一个账号；否则补一个新账号
  let account = puid
    ? creator.accounts.find((a) => a.platform === platform && a.platformUserId === puid)
    : undefined;
  if (!account && platform) {
    account = creator.accounts.find((a) => a.platform === platform);
  }

  if (account) {
    if (!account.nickname && nickname) {
      db.prepare("UPDATE platform_accounts SET nickname = ?, updated_at = ? WHERE id = ?").run(
        nickname,
        nowIso(),
        account.id,
      );
    }
    if (!account.profileUrl && profileUrl) {
      db.prepare("UPDATE platform_accounts SET profile_url = ?, updated_at = ? WHERE id = ?").run(
        profileUrl,
        nowIso(),
        account.id,
      );
    }
    // 粉丝：仅当当前为空，或导入日期更新；未知日期不覆盖已有值
    if (followers !== null && followers !== undefined) {
      const newer =
        account.followers === null ||
        (importedDate && (!account.followersObservedAt || importedDate > account.followersObservedAt));
      if (newer) {
        db.prepare(
          "UPDATE platform_accounts SET followers = ?, followers_observed_at = COALESCE(?, followers_observed_at), updated_at = ? WHERE id = ?",
        ).run(followers, importedDate, nowIso(), account.id);
      }
    }
  } else if (puid || profileUrl || nickname) {
    // 身份冲突预检（复用公共服务），冲突即抛错回滚
    assertAccountIdentityFree(db, platform ?? "xiaohongshu", puid || null, creatorId);
    addAccount(db, creatorId, {
      platform: platform ?? "xiaohongshu",
      platformUserId: puid || null,
      profileUrl: profileUrl || null,
      nickname: nickname || displayFallback(creator),
      followers: followers ?? null,
      followersObservedAt: importedDate,
    });
  }

  linkContactAndOrg(db, row, creatorId);
}

function displayFallback(creator: CreatorDTO): string {
  return creator.accounts[0]?.nickname || creator.displayName;
}

function linkContactAndOrg(db: Db, row: PreviewRowDTO, creatorId: string): void {
  const contactName = val(row, "contact.contactName");
  const role = val(row, "contact.role") || "商务";
  const wechat = val(row, "contact.wechat");
  const phone = val(row, "contact.phone");
  const email = val(row, "contact.email");
  const orgName = val(row, "organization.orgName");

  let contactId: string | null = null;
  if (contactName || wechat || phone) {
    const existing = findContactByChannel(db, { wechat, phone });
    if (existing) {
      contactId = existing.id;
    } else {
      const c = createContact(db, {
        name: contactName || wechat || phone,
        role,
        wechat: wechat || null,
        phone: phone || null,
        email: email || null,
      });
      contactId = c.id;
    }
  }

  let organizationId: string | null = null;
  if (orgName) {
    const orgRow = db
      .prepare("SELECT id FROM organizations WHERE name = ? LIMIT 1")
      .get(orgName) as { id: string } | undefined;
    if (orgRow) {
      organizationId = orgRow.id;
    } else {
      organizationId = createOrganization(db, {
        name: orgName,
        type: val(row, "organization.orgType") || null,
      }).id;
    }
  }

  if (contactId) {
    linkRelationship(db, { creatorId, contactId, role, channel: wechat || phone || null });
  }
  if (organizationId) {
    linkRelationship(db, { creatorId, organizationId, role: "归属" });
  }
}

/** 参考报价（Q-01）：把映射到 ref.* 的列落 reference_quotes；取不到的维度留 NULL，不臆造。 */
function applyReferenceQuote(db: Db, row: PreviewRowDTO, creatorId: string): void {
  const priceYuan = row.fields["ref.price"];
  const contentType = val(row, "ref.contentType");
  const observedAt = val(row, "ref.date");
  const source = val(row, "ref.source");
  const hasSignal =
    priceYuan !== null && priceYuan !== undefined && priceYuan !== ""
      ? true
      : Boolean(contentType || observedAt || source);
  if (!hasSignal) return;

  let amountCents: number | null = null;
  if (typeof priceYuan === "number" && Number.isFinite(priceYuan)) {
    amountCents = yuanToCents(priceYuan);
  }

  const platform = (row.fields["account.platform"] as string | null) ?? null;
  insertReferenceQuotes(db, [
    {
      creatorId,
      platform,
      contentType: contentType || null,
      amountCents,
      observedAt: observedAt || null,
      source: source || null,
      taxBasis: null,
    },
  ]);
}

function applyCustomFields(db: Db, row: PreviewRowDTO, entityId: string): void {  for (const [sourceCol, fieldKey] of Object.entries(row.rawValues)) {
    if (!fieldKey.startsWith("cf:")) continue;
    const fieldId = fieldKey.slice(3);
    const def = getDefinition(db, fieldId);
    if (!def) continue;
    const v = row.fields[fieldKey] ?? row.fields[sourceCol];
    if (v === null || v === undefined || String(v).trim() === "") continue;
    setFieldValue(db, { fieldId, entityId, value: v });
  }
}

function splitList(s: string): string[] {
  if (!s) return [];
  return s
    .split(/[、,，;；]/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/* ---------- 错误行报告（CSV 文本，Excel 安全转义） ---------- */

export function buildErrorReportCsv(previewId: string): string | null {
  const ctx = previewCache.get(previewId);
  if (!ctx) return null;
  const lines = ["行号,分类,错误原因,原始内容"];
  for (const row of ctx.rows) {
    if (row.classification !== "error" && row.classification !== "suspected_duplicate") continue;
    const reason = (row.errors ?? [row.classification]).join("；");
    const raw = Object.entries(row.rawValues)
      .map(([k, v]) => `${k}=${v}`)
      .join(" | ");
    lines.push([row.rowNo, row.classification, csvCell(reason), csvCell(raw)].join(","));
  }
  return "﻿" + lines.join("\r\n");
}

function csvCell(s: string): string {
  const escaped = s.replace(/"/g, '""');
  // 防止 = + - @ 开头被 Excel 当公式（L-02）
  const guarded = /^[=+\-@]/.test(escaped) ? `'${escaped}` : escaped;
  return `"${guarded}"`;
}

/* ---------- 映射模板（I-02，按表头签名复用，仍需预览） ---------- */

export interface ImportTemplateDTO {
  id: string;
  name: string;
  headerSignature: string | null;
  mapping: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

interface TemplateRow {
  id: string;
  name: string;
  header_signature: string | null;
  mapping: string;
  created_at: string;
  updated_at: string;
}

function mapTemplate(r: TemplateRow): ImportTemplateDTO {
  return {
    id: r.id,
    name: r.name,
    headerSignature: r.header_signature,
    mapping: JSON.parse(r.mapping) as Record<string, string>,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function saveImportTemplate(
  db: Db,
  input: { name: string; headerSignature?: string; mapping: Record<string, string> },
): ImportTemplateDTO {
  const name = (input.name ?? "").trim();
  if (!name) throw err.validation("模板名称必填");
  const id = newId("itpl");
  db.prepare(
    `INSERT INTO import_templates (id, name, header_signature, mapping, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, name, input.headerSignature ?? null, JSON.stringify(input.mapping), nowIso(), nowIso());
  return getImportTemplate(db, id)!;
}

export function getImportTemplate(db: Db, id: string): ImportTemplateDTO | undefined {
  const row = db.prepare("SELECT * FROM import_templates WHERE id = ?").get(id) as
    | TemplateRow
    | undefined;
  return row ? mapTemplate(row) : undefined;
}

export function listImportTemplates(db: Db): ImportTemplateDTO[] {
  const rows = db.prepare("SELECT * FROM import_templates ORDER BY rowid").all() as TemplateRow[];
  return rows.map(mapTemplate);
}
