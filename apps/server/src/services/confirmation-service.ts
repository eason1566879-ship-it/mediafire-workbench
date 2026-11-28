/*
 * 合作确认服务（Q-04/S-01/T-25）。
 * - 确认即锁定快照；更正保留原记录、写撤销原因、另建新确认；
 * - 包价只计一次，禁止把包价复制到每个交付项后累加；
 * - 包价不可拆成单项确认；客户只过一项时须另记单项新报价再确认；
 * - 过期/已撤回/草稿报价不能被选用；新条件不能偷用旧批准；
 * - 撤销后当前有效合计归零，历史记录保留。
 */

import type { Db } from "../db/connection.js";
import { err } from "../domain/errors.js";
import { newId, nowIso } from "../domain/ids.js";
import { assertNonNegativeCents } from "../domain/money.js";
import { getOpportunity } from "./opportunity-service.js";
import { getQuote } from "./quote-service.js";
import { getCreator } from "./creator-service.js";
import { withIdempotency } from "./idempotency.js";
import type {
  ConfirmationDTO,
  ConfirmationSummary,
  ConfirmationSnapshot,
  TaxBasis,
} from "../domain/types.js";

export interface ConfirmInput {
  opportunityId: string;
  deliverableIds: string[];
  selectedQuoteId: string;
  /** 对客价（整数分）；null = 待询价，不得显示 0 */
  clientPriceCents?: number | null;
  clientBasis: string;
  creatorBasis: string;
  schedule?: string | null;
  terms?: string | null;
  idempotencyKey?: string;
}

interface ConfirmationRow {
  id: string;
  opportunity_id: string;
  selected_quote_id: string;
  client_price_cents: number | null;
  client_basis: string | null;
  creator_basis: string | null;
  schedule: string | null;
  terms: string | null;
  status: "confirmed" | "revoked";
  snapshot: string | null;
  created_at: string;
  revoked_at: string | null;
  revoke_reason: string | null;
}

export function getConfirmation(db: Db, id: string): ConfirmationDTO | undefined {
  const row = db.prepare("SELECT * FROM confirmations WHERE id = ?").get(id) as
    | ConfirmationRow
    | undefined;
  if (!row) return undefined;
  const scope = db
    .prepare("SELECT deliverable_id FROM confirmation_deliverables WHERE confirmation_id = ? ORDER BY rowid")
    .all(id) as { deliverable_id: string }[];
  let snapshot: ConfirmationSnapshot | null = null;
  if (row.snapshot) snapshot = JSON.parse(row.snapshot) as ConfirmationSnapshot;
  return {
    id: row.id,
    opportunityId: row.opportunity_id,
    deliverableIds: scope.map((s) => s.deliverable_id),
    selectedQuoteId: row.selected_quote_id,
    clientPriceCents: row.client_price_cents,
    clientBasis: row.client_basis,
    creatorBasis: row.creator_basis,
    schedule: row.schedule,
    terms: row.terms,
    status: row.status,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
    revokeReason: row.revoke_reason,
    snapshot,
  };
}

export function listConfirmations(db: Db, opportunityId: string): ConfirmationDTO[] {
  const rows = db
    .prepare("SELECT * FROM confirmations WHERE opportunity_id = ? ORDER BY created_at, rowid")
    .all(opportunityId) as ConfirmationRow[];
  return rows.map((r) => getConfirmation(db, r.id)!);
}

/** 计算一次确认的采购合计：包价只计一次；单项按行金额求和。 */
export function computePurchaseTotal(
  quote: NonNullable<ReturnType<typeof getQuote>>,
  confirmedDeliverableIds: string[],
): number {
  if (quote.pricingMode === "package") {
    // 包价只计一次，绝不按交付项复制累加
    return quote.packageAmountCents ?? 0;
  }
  const set = new Set(confirmedDeliverableIds);
  let total = 0;
  for (const line of quote.lines) {
    if (set.has(line.deliverableId)) total += line.lineAmountCents;
  }
  return total;
}

export function confirm(db: Db, input: ConfirmInput): ConfirmationSummary {
  const opp = getOpportunity(db, input.opportunityId);
  if (!opp) throw err.notFound("机会不存在", { opportunityId: input.opportunityId });
  const quote = getQuote(db, input.selectedQuoteId);
  if (!quote) throw err.notFound("选定报价不存在", { selectedQuoteId: input.selectedQuoteId });
  if (quote.opportunityId !== opp.id) {
    throw err.illegalConfirm("选定报价不属于本机会", { quoteId: quote.id, opportunityId: opp.id });
  }
  // 过期/已撤回/草稿报价不能被选用（旧批准不能被新条件偷用）
  if (quote.status !== "valid") {
    throw err.illegalConfirm("只能选用状态有效的报价，过期/已撤回/草稿不可用于确认", {
      quoteId: quote.id,
      status: quote.status,
    });
  }
  if (quote.taxBasis === "unknown") {
    throw err.illegalConfirm("税口径未知的报价不能用于正式确认", { quoteId: quote.id });
  }
  if (!(input.clientBasis ?? "").trim()) throw err.validation("客户确认依据必填");
  if (!(input.creatorBasis ?? "").trim()) throw err.validation("达人侧确认依据必填");
  assertNonNegativeCents(input.clientPriceCents ?? null, "clientPrice");

  const confirmed = [...input.deliverableIds];
  if (!confirmed.length) throw err.validation("确认范围至少包含一个交付项");
  const scope = new Set(quote.deliverableIds);
  for (const did of confirmed) {
    if (!scope.has(did)) {
      throw err.illegalConfirm("确认范围不在选定报价范围内", { deliverableId: did, quoteId: quote.id });
    }
  }

  // 包价拆单项：客户只过包内一项时，禁止直接拿整包价确认，须另记单项新报价
  if (quote.pricingMode === "package" && confirmed.length < quote.deliverableIds.length) {
    throw err.illegalConfirm(
      "打包报价不可拆成单项确认；客户仅通过包内一项时，须另记单项新报价后重新确认",
      { quoteId: quote.id, packageScope: quote.deliverableIds.length, confirmed: confirmed.length },
    );
  }

  const purchaseTotalCents = computePurchaseTotal(quote, confirmed);

  return withIdempotency(db, input.idempotencyKey, () => {
    const confirmationId = newId("cf");
    const creator = getCreator(db, opp.creatorId)!;
    const snapshot: ConfirmationSnapshot = {
      creatorDisplayName: creator.displayName,
      scope: opp.deliverables
        .filter((d) => confirmed.includes(d.id))
        .map((d) => ({ deliverableId: d.id, contentType: d.contentType, quantity: d.quantity })),
      selectedQuoteId: quote.id,
      purchaseTotalCents,
      clientPriceCents: input.clientPriceCents ?? null,
      taxBasis: quote.taxBasis as TaxBasis,
    };

    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO confirmations
          (id, opportunity_id, selected_quote_id, client_price_cents, client_basis, creator_basis,
           schedule, terms, status, snapshot, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?)`,
      ).run(
        confirmationId,
        opp.id,
        quote.id,
        input.clientPriceCents ?? null,
        input.clientBasis,
        input.creatorBasis,
        input.schedule ?? null,
        input.terms ?? null,
        JSON.stringify(snapshot),
        nowIso(),
      );
      for (const did of confirmed) {
        db.prepare(
          "INSERT INTO confirmation_deliverables (confirmation_id, deliverable_id) VALUES (?, ?)",
        ).run(confirmationId, did);
      }
    });
    tx();

    return {
      confirmationId,
      creatorCount: 1,
      deliverableCount: confirmed.length,
      purchaseTotalCents,
      clientTotalCents: input.clientPriceCents ?? null,
    };
  });
}

/** 撤销确认：历史保留，当前有效合计不再计入。 */
export function revokeConfirmation(db: Db, confirmationId: string, reason: string): ConfirmationDTO {
  const existing = getConfirmation(db, confirmationId);
  if (!existing) throw err.notFound("确认记录不存在", { confirmationId });
  if (existing.status === "revoked") return existing;
  db.prepare(
    "UPDATE confirmations SET status = 'revoked', revoked_at = ?, revoke_reason = ? WHERE id = ?",
  ).run(nowIso(), reason, confirmationId);
  return getConfirmation(db, confirmationId)!;
}

/** 当前有效确认合计（排除已撤销）；无有效确认时合计归零、计数为 0。 */
export function currentValidSummary(db: Db, opportunityId: string): {
  creatorCount: number;
  deliverableCount: number;
  purchaseTotalCents: number;
  clientTotalCents: number | null;
} {
  const valid = listConfirmations(db, opportunityId).filter((c) => c.status === "confirmed");
  let deliverableCount = 0;
  let purchaseTotalCents = 0;
  let clientTotal: number | null = null;
  for (const c of valid) {
    deliverableCount += c.deliverableIds.length;
    const quote = getQuote(db, c.selectedQuoteId);
    if (quote) purchaseTotalCents += computePurchaseTotal(quote, c.deliverableIds);
    if (c.clientPriceCents !== null) {
      clientTotal = (clientTotal ?? 0) + c.clientPriceCents;
    }
  }
  return {
    creatorCount: valid.length > 0 ? 1 : 0,
    deliverableCount,
    purchaseTotalCents,
    clientTotalCents: clientTotal,
  };
}
