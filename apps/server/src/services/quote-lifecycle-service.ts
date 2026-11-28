/*
 * 报价轮次生命周期（Q-01/S-01）：撤回、人工标记过期。
 * - 只改状态，不覆盖金额/范围/条件，旧轮次始终保留；
 * - 已被当前有效确认引用的报价禁止撤回（保护已锁定成交，避免偷改/偷走旧批准）；
 * - 草稿不能标“过期”；已撤回不可再变更；
 * - 有效期到了的“过期”主要由展示层按 validUntil 判断，本服务仅提供人工/计算辅助。
 * 本文件为 M5（W3）新增；不改 quote-service 既有计价与保存逻辑。
 */

import type { Db } from "../db/connection.js";
import { err } from "../domain/errors.js";
import { nowIso } from "../domain/ids.js";
import { getQuote } from "./quote-service.js";
import type { QuoteRevisionDTO, QuoteStatus } from "../domain/types.js";

/** 展示用：有效报价且有效期已过 → 视为过期（不改库，供前端标注）。 */
export function isQuoteExpired(quote: QuoteRevisionDTO, nowIsoStr: string = nowIso()): boolean {
  if (quote.status !== "valid" || !quote.validUntil) return false;
  return quote.validUntil.slice(0, 10) < nowIsoStr.slice(0, 10);
}

/** 是否存在未撤销确认引用该报价（撤回前保护）。 */
function hasActiveConfirmation(db: Db, quoteId: string): boolean {
  const row = db
    .prepare(
      "SELECT 1 FROM confirmations WHERE selected_quote_id = ? AND status = 'confirmed' LIMIT 1",
    )
    .get(quoteId) as { 1: number } | undefined;
  return Boolean(row);
}

export interface SetQuoteStatusInput {
  status: Extract<QuoteStatus, "withdrawn" | "expired">;
}

/**
 * 撤回 / 人工标记过期。
 * - withdrawn：草稿/有效/已过期均可撤回；已被有效确认引用时拒绝（STATE_CONFLICT）。
 * - expired：仅有效→过期；草稿标过期无意义，拒绝。
 */
export function setQuoteStatus(db: Db, quoteId: string, input: SetQuoteStatusInput): QuoteRevisionDTO {
  const quote = getQuote(db, quoteId);
  if (!quote) throw err.notFound("报价轮次不存在", { quoteId });

  if (quote.status === "withdrawn") {
    throw err.state("该报价已撤回，不可再变更状态", { quoteId, status: "withdrawn" });
  }

  if (input.status === "withdrawn") {
    if (hasActiveConfirmation(db, quoteId)) {
      throw err.state(
        "该报价已被当前有效确认引用，不能撤回；如需更正请先撤销对应确认并另记新报价",
        { quoteId },
      );
    }
    db.prepare("UPDATE quote_revisions SET status = 'withdrawn' WHERE id = ?").run(quoteId);
  } else if (input.status === "expired") {
    if (quote.status === "draft") {
      throw err.validation("草稿报价不能标记为过期；可直接撤回或补全后保存为有效", { quoteId });
    }
    db.prepare("UPDATE quote_revisions SET status = 'expired' WHERE id = ?").run(quoteId);
  } else {
    throw err.validation("仅支持撤回( withdrawn )或标记过期( expired )", { status: input.status });
  }

  return getQuote(db, quoteId)!;
}
