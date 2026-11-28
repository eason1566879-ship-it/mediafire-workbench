/*
 * 报价轮次服务（Q-01/Q-02/Q-03）。
 * - 非覆盖更新：保存即新版本，旧轮次保留；
 * - 一轮只用一种计价：itemized 行金额求和 / package 包价只计一次；
 * - 范围不得与已选定有效报价重叠（SCOPE_OVERLAP 在确认侧复检）；
 * - 税口径 unknown 只允许草稿，不能标正式有效（Q-02）。
 */

import type { Db } from "../db/connection.js";
import { err } from "../domain/errors.js";
import { newId, nowIso } from "../domain/ids.js";
import { assertNonNegativeCents } from "../domain/money.js";
import { getOpportunity } from "./opportunity-service.js";
import type {
  QuoteRevisionDTO,
  QuoteLineDTO,
  PricingMode,
  TaxBasis,
  QuoteStatus,
} from "../domain/types.js";

export interface QuoteLineInput {
  deliverableId: string;
  quantity: number;
  unitPriceCents: number;
}

export interface SaveQuoteInput {
  opportunityId: string;
  providerName: string;
  providerContactId?: string | null;
  pricingMode: PricingMode;
  /** 本轮覆盖的交付项范围 */
  deliverableIds: string[];
  /** itemized 明细 */
  lines?: QuoteLineInput[];
  /** package 包总价（整数分，只计一次） */
  packageAmountCents?: number | null;
  taxBasis: TaxBasis;
  validUntil?: string | null;
  status?: QuoteStatus;
  conditions?: string | null;
}

interface QuoteRow {
  id: string;
  opportunity_id: string;
  revision_no: number;
  provider_name: string;
  provider_contact_id: string | null;
  pricing_mode: PricingMode;
  package_amount_cents: number | null;
  currency: "CNY";
  tax_basis: TaxBasis;
  valid_until: string | null;
  status: QuoteStatus;
  conditions: string | null;
  created_at: string;
}

interface QuoteLineRow {
  id: string;
  quote_id: string;
  deliverable_id: string;
  quantity: number;
  unit_price_cents: number;
  line_amount_cents: number;
}

export function getQuote(db: Db, quoteId: string): QuoteRevisionDTO | undefined {
  const row = db.prepare("SELECT * FROM quote_revisions WHERE id = ?").get(quoteId) as
    | QuoteRow
    | undefined;
  if (!row) return undefined;
  const lines = db
    .prepare("SELECT * FROM quote_lines WHERE quote_id = ? ORDER BY rowid")
    .all(quoteId) as QuoteLineRow[];
  const scope = db
    .prepare("SELECT deliverable_id FROM quote_deliverables WHERE quote_id = ? ORDER BY rowid")
    .all(quoteId) as { deliverable_id: string }[];
  return {
    id: row.id,
    opportunityId: row.opportunity_id,
    revisionNo: row.revision_no,
    providerName: row.provider_name,
    providerContactId: row.provider_contact_id,
    pricingMode: row.pricing_mode,
    lines: lines.map((l) => ({
      deliverableId: l.deliverable_id,
      quantity: l.quantity,
      unitPriceCents: l.unit_price_cents,
      lineAmountCents: l.line_amount_cents,
    })),
    packageAmountCents: row.package_amount_cents,
    deliverableIds: scope.map((s) => s.deliverable_id),
    currency: "CNY",
    taxBasis: row.tax_basis,
    validUntil: row.valid_until,
    status: row.status,
    conditions: row.conditions,
    createdAt: row.created_at,
  };
}

export function listQuotes(db: Db, opportunityId: string): QuoteRevisionDTO[] {
  const rows = db
    .prepare("SELECT * FROM quote_revisions WHERE opportunity_id = ? ORDER BY revision_no")
    .all(opportunityId) as QuoteRow[];
  return rows.map((r) => getQuote(db, r.id)!);
}

export function saveRevision(db: Db, input: SaveQuoteInput): QuoteRevisionDTO {
  const opp = getOpportunity(db, input.opportunityId);
  if (!opp) throw err.notFound("机会不存在", { opportunityId: input.opportunityId });

  const providerName = (input.providerName ?? "").trim();
  if (!providerName) throw err.validation("报价方必填");
  if (!input.deliverableIds?.length) throw err.validation("报价范围至少包含一个交付项");

  // 范围必须都属于本机会
  const own = new Set(opp.deliverables.map((d) => d.id));
  for (const did of input.deliverableIds) {
    if (!own.has(did)) throw err.validation("报价范围包含不属于本机会的交付项", { deliverableId: did });
  }

  const status: QuoteStatus = input.status ?? "valid";
  if (input.taxBasis === "unknown" && status !== "draft") {
    throw err.illegalConfirm("税口径未知的报价不能标为正式有效，可先存草稿", { taxBasis: input.taxBasis });
  }

  // 计价校验
  let packageAmountCents: number | null = null;
  const lines: QuoteLineDTO[] = [];
  if (input.pricingMode === "package") {
    packageAmountCents = input.packageAmountCents ?? null;
    assertNonNegativeCents(packageAmountCents, "packageAmount");
    if (packageAmountCents === null) throw err.validation("打包报价必须提供包总价");
  } else {
    if (!input.lines?.length) throw err.validation("单项报价至少需要一条明细");
    const scope = new Set(input.deliverableIds);
    for (const l of input.lines) {
      if (!scope.has(l.deliverableId)) {
        throw err.validation("明细交付项不在本轮报价范围内", { deliverableId: l.deliverableId });
      }
      if (!Number.isInteger(l.quantity) || l.quantity < 1) {
        throw err.validation("明细数量必须是正整数", l);
      }
      assertNonNegativeCents(l.unitPriceCents, "unitPrice");
      const lineAmount = l.quantity * l.unitPriceCents;
      lines.push({
        deliverableId: l.deliverableId,
        quantity: l.quantity,
        unitPriceCents: l.unitPriceCents,
        lineAmountCents: lineAmount,
      });
    }
  }

  const revisionNo =
    (db
      .prepare("SELECT COALESCE(MAX(revision_no), 0) AS m FROM quote_revisions WHERE opportunity_id = ?")
      .get(input.opportunityId) as { m: number }).m + 1;

  const quoteId = newId("q");
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO quote_revisions
        (id, opportunity_id, revision_no, provider_name, provider_contact_id, pricing_mode,
         package_amount_cents, currency, tax_basis, valid_until, status, conditions, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'CNY', ?, ?, ?, ?, ?)`,
    ).run(
      quoteId,
      input.opportunityId,
      revisionNo,
      providerName,
      input.providerContactId ?? null,
      input.pricingMode,
      packageAmountCents,
      input.taxBasis,
      input.validUntil ?? null,
      status,
      input.conditions ?? null,
      nowIso(),
    );
    for (const line of lines) {
      db.prepare(
        `INSERT INTO quote_lines (id, quote_id, deliverable_id, quantity, unit_price_cents, line_amount_cents)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(newId("ql"), quoteId, line.deliverableId, line.quantity, line.unitPriceCents, line.lineAmountCents);
    }
    for (const did of input.deliverableIds) {
      db.prepare(
        "INSERT INTO quote_deliverables (quote_id, deliverable_id) VALUES (?, ?)",
      ).run(quoteId, did);
    }
  });
  tx();
  return getQuote(db, quoteId)!;
}
