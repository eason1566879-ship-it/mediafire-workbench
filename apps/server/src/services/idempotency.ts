/*
 * 通用幂等支持（I-05/Q-04）：同一幂等键重复提交只产生一次结果。
 * 结果以 JSON 存于 idempotency 表；命中则原样回放，不再写库。
 */

import type { Db } from "../db/connection.js";
import { nowIso } from "../domain/ids.js";

export function replay<T>(db: Db, key: string): T | undefined {
  const row = db
    .prepare("SELECT result_json FROM idempotency WHERE key = ?")
    .get(key) as { result_json: string } | undefined;
  return row ? (JSON.parse(row.result_json) as T) : undefined;
}

export function remember(db: Db, key: string, result: unknown): void {
  db.prepare(
    "INSERT INTO idempotency (key, result_json, created_at) VALUES (?, ?, ?)",
  ).run(key, JSON.stringify(result), nowIso());
}

/** 有键且命中 → 回放；否则执行 fn 并记录。 */
export function withIdempotency<T>(
  db: Db,
  key: string | undefined,
  fn: () => T,
): T {
  if (key) {
    const hit = replay<T>(db, key);
    if (hit !== undefined) return hit;
  }
  const result = fn();
  if (key) remember(db, key, result);
  return result;
}
