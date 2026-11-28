/*
 * 正式确认前预检（Q-04 / T-17）。
 * 不改写 confirmation-service；本服务只做“缺关键依据拒绝”的只读校验，
 * 返回错误清单供界面阻断提交；最终落库仍以 confirmation-service.confirm 为准。
 * 校验项：机会存在、选定报价有效且税口径明确、范围非空且在报价内、
 * 包价不可拆单项、交付项账号齐备、双方依据必填、对客价非负。
 */

import type { Db } from "../db/connection.js";
import { getOpportunity, listDeliverables } from "./opportunity-service.js";
import { getQuote } from "./quote-service.js";
import { assertNonNegativeCents } from "../domain/money.js";

export interface ConfirmationReadyInput {
  opportunityId: string;
  deliverableIds: string[];
  selectedQuoteId: string;
  clientPriceCents?: number | null;
  clientBasis?: string | null;
  creatorBasis?: string | null;
}

export interface ConfirmationReadyResult {
  ok: boolean;
  errors: string[];
}

export function validateConfirmationReady(
  db: Db,
  input: ConfirmationReadyInput,
): ConfirmationReadyResult {
  const errors: string[] = [];
  const opp = getOpportunity(db, input.opportunityId);
  if (!opp) {
    return { ok: false, errors: ["机会不存在"] };
  }

  const quote = getQuote(db, input.selectedQuoteId);
  if (!quote) {
    errors.push("选定报价不存在");
    return { ok: false, errors };
  }
  if (quote.opportunityId !== opp.id) errors.push("选定报价不属于本机会");
  if (quote.status !== "valid") errors.push("只能选用状态有效的报价（草稿/过期/已撤回不可用于确认）");
  if (quote.taxBasis === "unknown") errors.push("税口径未知的报价不能用于正式确认");

  const scope = input.deliverableIds ?? [];
  if (!scope.length) {
    errors.push("确认范围至少包含一个交付项");
  }
  const quoteScope = new Set(quote.deliverableIds);
  for (const did of scope) {
    if (!quoteScope.has(did)) errors.push(`交付项 ${did} 不在选定报价范围内`);
  }

  // 包价不可拆单项：客户只过包内一项时须另记单项新报价
  if (quote.pricingMode === "package" && scope.length && scope.length < quote.deliverableIds.length) {
    errors.push("打包报价不可拆成单项确认；仅通过包内一项时须另记单项新报价后重新确认");
  }

  // 账号齐备：正式确认前交付项必须绑定可识别账号（H-02/Q-04）
  const delivs = listDeliverables(db, opp.id);
  for (const did of scope) {
    const d = delivs.find((x) => x.id === did);
    if (!d) continue;
    if (!d.accountId) {
      errors.push("存在未绑定账号的交付项，正式确认前需补全账号");
      continue;
    }
    const acc = db
      .prepare("SELECT 1 FROM platform_accounts WHERE id = ?")
      .get(d.accountId) as { 1: number } | undefined;
    if (!acc) errors.push("交付项绑定的账号不存在，需补全账号");
  }

  if (!((input.clientBasis ?? "").trim())) errors.push("客户确认依据必填（时间/渠道/摘要）");
  if (!((input.creatorBasis ?? "").trim())) errors.push("达人侧确认依据必填（时间/渠道/摘要）");

  try {
    assertNonNegativeCents(input.clientPriceCents ?? null, "clientPrice");
  } catch (e) {
    errors.push((e as Error).message);
  }

  return { ok: errors.length === 0, errors };
}
