/*
 * 提报批次复制（B-01.6 / T-16）：变更名单或价格时，从旧批复制一份新草稿，
 * 绝不原地改写已锁定/已提报的旧批。
 * - 复制：机会、交付范围、对客展示价（可在新草稿上改价）；
 * - 不复制：反馈、逐项反馈、锁定快照、已提报状态；
 * - 新批默认命名“第 N 次提报”，N = 项目内现有批次数 + 1；
 * - 旧批的客户决定不被新草稿沿用，新条件须重新反馈/确认（B-02）。
 */

import type { Db } from "../db/connection.js";
import { err } from "../domain/errors.js";
import { newId, nowIso } from "../domain/ids.js";
import { assertProjectWritable } from "./project-service.js";
import { getBatch } from "./submission-service.js";
import { withIdempotency } from "./idempotency.js";
import type { SubmissionBatchDTO } from "../domain/types.js";

/** 只读：按创建顺序列出项目下全部批次（含草稿/锁定/已提报/已反馈）。 */
export function listBatchesByProject(db: Db, projectId: string): SubmissionBatchDTO[] {
  const rows = db
    .prepare("SELECT id FROM submission_batches WHERE project_id = ? ORDER BY created_at, rowid")
    .all(projectId) as { id: string }[];
  return rows.map((r) => getBatch(db, r.id)!);
}

export interface CloneBatchInput {
  /** 可选新批名称；缺省“第 N 次提报” */
  name?: string;
  idempotencyKey?: string;
}

function nextBatchName(db: Db, projectId: string): string {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM submission_batches WHERE project_id = ?")
    .get(projectId) as { n: number };
  return `第 ${row.n + 1} 次提报`;
}

/** 从任意旧批（draft/locked/submitted）复制出一份新草稿。 */
export function cloneDraftBatch(
  db: Db,
  sourceBatchId: string,
  input: CloneBatchInput = {},
): SubmissionBatchDTO {
  const source = getBatch(db, sourceBatchId);
  if (!source) throw err.notFound("源提报批次不存在", { sourceBatchId });
  assertProjectWritable(db, source.projectId);
  if (!source.items.length) throw err.validation("源批次没有可复制的条目");

  return withIdempotency(db, input.idempotencyKey, () => {
    const newBatchId = newId("sub");
    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO submission_batches (id, project_id, name, status, created_at, idempotency_key)
         VALUES (?, ?, ?, 'draft', ?, ?)`,
      ).run(
        newBatchId,
        source.projectId,
        input.name?.trim() || nextBatchName(db, source.projectId),
        nowIso(),
        input.idempotencyKey ?? null,
      );

      for (const item of source.items) {
        const newItemId = newId("si");
        db.prepare(
          `INSERT INTO submission_items
            (id, batch_id, opportunity_id, client_price_cents, feedback, feedback_note, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'pending', NULL, ?, ?)`,
        ).run(
          newItemId,
          newBatchId,
          item.opportunityId,
          item.clientPriceCents ?? null,
          nowIso(),
          nowIso(),
        );
        for (const did of item.deliverableIds) {
          db.prepare(
            "INSERT INTO submission_item_deliverables (batch_id, item_id, deliverable_id) VALUES (?, ?, ?)",
          ).run(newBatchId, newItemId, did);
        }
      }
    });
    tx();

    return getBatch(db, newBatchId)!;
  });
}
