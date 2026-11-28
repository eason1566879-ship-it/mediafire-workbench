/*
 * 全站统一格式化（CREATORDESK_SPEC v1.1 · Q-02 / UX-05）
 * 金额：人民币、两位小数、千分位；未知与明确 0 分开；粉丝用 w；日期统一。
 */

/** 金额：null/undefined → "未知"；明确 0 → ¥0.00 */
export function formatMoney(
  amount?: number | null,
  opts: { withSymbol?: boolean } = {},
): string {
  const { withSymbol = true } = opts;
  if (amount === null || amount === undefined) return "未知";
  const formatted = new Intl.NumberFormat("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
  return withSymbol ? `¥${formatted}` : formatted;
}

/** 粉丝数：1w 起用 w；null/undefined → "未知"（绝不转 0） */
export function formatFollowers(n?: number | null): string {
  if (n === null || n === undefined) return "未知";
  if (n >= 10000) {
    const w = n / 10000;
    return `${w % 1 === 0 ? w.toFixed(0) : w.toFixed(1)}w`;
  }
  return String(n);
}

/** 日期：已是 YYYY-MM-DD 原样；带时间则取日期部分 */
export function formatDate(d?: string | null): string {
  if (!d) return "未知";
  return d.slice(0, 10);
}

/** 判断下一步是否逾期（仅比较日期，依据当前本地日期） */
export function isOverdue(dueAt?: string | null, today?: string): boolean {
  if (!dueAt) return false;
  const ref = today ?? new Date().toISOString().slice(0, 10);
  return dueAt.slice(0, 10) < ref;
}

/** 判断是否今天到期 */
export function isDueToday(dueAt?: string | null, today?: string): boolean {
  if (!dueAt) return false;
  const ref = today ?? new Date().toISOString().slice(0, 10);
  return dueAt.slice(0, 10) === ref;
}
