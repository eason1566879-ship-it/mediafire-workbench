/*
 * 参考报价服务（Q-01，M3 W1 所有）。
 * reference_quotes：从 Excel/历史导入的达人参考价，不是永远有效的单一价；
 * 必须带平台/形式/日期/来源/已知税口径，与本项目报价 quote_revisions 分离，不参与自动成交。
 * - 金额一律整数分，缺值(null)与明确 0 严格区分，缺值不自动转零；
 * - 税口径仅 inclusive/exclusive/unknown；未知/缺失存 unknown 或 NULL，不臆造；
 * - 本服务只做校验与写入，不自动转为本次成交价。
 */

import type { Db } from "../db/connection.js";
import { err } from "../domain/errors.js";
import { newId, nowIso } from "../domain/ids.js";
import { assertNonNegativeCents } from "../domain/money.js";

export type TaxBasis = "inclusive" | "exclusive" | "unknown";

const TAX_BASIS_VALUES: readonly TaxBasis[] = ["inclusive", "exclusive", "unknown"];

export interface ReferenceQuoteInput {
  creatorId: string;
  platform?: string | null;
  contentType?: string | null;
  /** 整数分；null/undefined = 未知（不得自动转 0） */
  amountCents?: number | null;
  observedAt?: string | null;
  source?: string | null;
  /** inclusive 含税 / exclusive 不含税 / unknown 未知；null = 未知（存 NULL） */
  taxBasis?: TaxBasis | null;
}

export interface ReferenceQuoteDTO {
  id: string;
  creatorId: string;
  platform: string | null;
  contentType: string | null;
  amountCents: number | null;
  observedAt: string | null;
  source: string | null;
  taxBasis: TaxBasis | null;
  createdAt: string;
}

interface ReferenceQuoteRow {
  id: string;
  creator_id: string;
  platform: string | null;
  content_type: string | null;
  amount_cents: number | null;
  observed_at: string | null;
  source: string | null;
  tax_basis: string | null;
  created_at: string;
}

function cleanText(s: string | null | undefined): string | null {
  const t = (s ?? "").trim();
  return t === "" ? null : t;
}

function normalizeTaxBasis(t: string | null | undefined): TaxBasis | null {
  if (t === null || t === undefined) return null;
  const v = t.trim().toLowerCase() as TaxBasis;
  if ((TAX_BASIS_VALUES as readonly string[]).includes(v)) return v;
  // 无法识别的税口径不臆造，落 unknown
  return "unknown";
}

function mapRow(r: ReferenceQuoteRow): ReferenceQuoteDTO {
  return {
    id: r.id,
    creatorId: r.creator_id,
    platform: r.platform,
    contentType: r.content_type,
    amountCents: r.amount_cents,
    observedAt: r.observed_at,
    source: r.source,
    taxBasis: (r.tax_basis as TaxBasis | null) ?? null,
    createdAt: r.created_at,
  };
}

/** 批量写入参考价；与调用方事务同生共死（导入提交在同一事务内调用）。 */
export function insertReferenceQuotes(db: Db, items: ReferenceQuoteInput[]): ReferenceQuoteDTO[] {
  const inserted: ReferenceQuoteDTO[] = [];
  for (const item of items) {
    const creatorId = (item.creatorId ?? "").trim();
    if (!creatorId) throw err.validation("参考价缺少达人 ID");

    // 金额：必须非负整数分；null/undefined 视为未知放行，绝不转 0
    assertNonNegativeCents(item.amountCents ?? null, "参考报价金额");

    const platform = cleanText(item.platform);
    const contentType = cleanText(item.contentType);
    const observedAt = cleanText(item.observedAt);
    const source = cleanText(item.source);
    const taxBasis = normalizeTaxBasis(item.taxBasis);

    const id = newId("rq");
    const createdAt = nowIso();
    db.prepare(
      `INSERT INTO reference_quotes
         (id, creator_id, platform, content_type, amount_cents, observed_at, source, tax_basis, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      creatorId,
      platform,
      contentType,
      item.amountCents ?? null,
      observedAt,
      source,
      taxBasis,
      createdAt,
    );
    inserted.push({
      id,
      creatorId,
      platform,
      contentType,
      amountCents: item.amountCents ?? null,
      observedAt,
      source,
      taxBasis,
      createdAt,
    });
  }
  return inserted;
}

/** 读取某达人的全部参考价：按观察日期新→旧，同日按创建时间。 */
export function listReferenceQuotes(db: Db, creatorId: string): ReferenceQuoteDTO[] {
  const rows = db
    .prepare(
      `SELECT * FROM reference_quotes
       WHERE creator_id = ?
       ORDER BY COALESCE(observed_at, '') DESC, created_at DESC`,
    )
    .all(creatorId) as ReferenceQuoteRow[];
  return rows.map(mapRow);
}
