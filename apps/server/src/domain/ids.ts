/*
 * 稳定 ID 生成。种子数据沿用 fixture 固定 ID（cr_1 等），运行期新记录用随机 UUID，
 * 不依赖自增整数，保证合并/重定向后 ID 稳定（母文档 H-02/I-06）。
 */

import { randomUUID } from "node:crypto";

export function newId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

/** 日期本地 YYYY-MM-DD（fixture/种子使用）。 */
export function todayDate(): string {
  return new Date().toISOString().slice(0, 10);
}
