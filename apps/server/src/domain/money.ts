/*
 * 金额口径（母文档 Q-02 / Q-03）：
 * - 存储与服务内部一律“整数分”，禁止浮点累加；
 * - 禁止负数；未知(null)与明确 0 严格区分，缺值不得自动转 0；
 * - 采购价与对客价分开，系统不加价、不计算利润。
 */

import { AppError, ErrorCode } from "./errors.js";

/** 元 → 分；仅接受有限数、>=0、最多两位小数。null/undefined 原样返回（未知）。 */
export function yuanToCents(yuan: number | null | undefined): number | null {
  if (yuan === null || yuan === undefined) return null;
  if (typeof yuan !== "number" || !Number.isFinite(yuan)) {
    throw new AppError(ErrorCode.VALIDATION_ERROR, "金额必须是有限数字", { yuan });
  }
  if (yuan < 0) {
    throw new AppError(ErrorCode.VALIDATION_ERROR, "金额不允许为负数", { yuan });
  }
  const cents = Math.round(yuan * 100);
  if (Math.abs(cents - yuan * 100) > 1e-6) {
    throw new AppError(ErrorCode.VALIDATION_ERROR, "金额最多保留两位小数", { yuan });
  }
  return cents;
}

/** 分 → 元（HTTP/展示边界使用）。null 原样返回。 */
export function centsToYuan(cents: number | null | undefined): number | null {
  if (cents === null || cents === undefined) return null;
  return Math.round(cents) / 100;
}

/** 校验整数分：>=0；null 视为未知放行（由调用方决定是否允许未知）。 */
export function assertNonNegativeCents(
  cents: number | null,
  field: string,
): asserts cents is number | null {
  if (cents === null || cents === undefined) return;
  if (!Number.isInteger(cents) || cents < 0) {
    throw new AppError(ErrorCode.VALIDATION_ERROR, `${field} 必须为非负整数分`, { cents });
  }
}
