/*
 * 提报批次服务（B-01/B-02/T-15）。
 * - 草稿 → 锁定（生成不可覆盖快照）→ 手工标记已提报；导出成功不等于已发送；
 * - 锁定后批次内容不可改写；反馈归属于本批本条目不跨批修改；
 * - 旧批不被新条件推翻，新条件不能偷用旧批准。
 */

import type { Db } from "../db/connection.js";
import { err } from "../domain/errors.js";
import { newId, nowIso } from "../domain/ids.js";
import { assertNonNegativeCents } from "../domain/money.js";
import { assertProjectWritable } from "./project-service.js";
import { getOpportunity, listDeliverables } from "./opportunity-service.js";
import { withIdempotency } from "./idempotency.js";
import type {
  SubmissionBatchDTO,
  SubmissionItemDTO,
  SubmissionItemSnapshot,
  FeedbackStatus,
  BatchStatus,
} from "../domain/types.js";

export interface DraftItemInput {
  opportunityId: string;
  deliverableIds: string[];
  /** 对客展示价（整数分）；null = 待询价，不得显示 0 */
  clientPriceCents?: number | null;
}

export interface CreateDraftBatchInput {
  projectId: string;
  name?: string;
  items: DraftItemInput[];
  idempotencyKey?: string;
}

interface BatchRow {
  id: string;
  project_id: string;
  name: string;
  status: BatchStatus;
  created_at: string;
  submitted_at: string | null;
}

interface ItemRow {
  id: string;
  batch_id: string;
  opportunity_id: string;
  client_price_cents: number | null;
  feedback: FeedbackStatus;
  feedback_note: string | null;
  snapshot: string | null;
  created_at: string;
  updated_at: string;
}

function mapItem(r: ItemRow, deliverableIds: string[]): SubmissionItemDTO {
  let snapshot: SubmissionItemSnapshot | null = null;
  if (r.snapshot) snapshot = JSON.parse(r.snapshot) as SubmissionItemSnapshot;
  return {
    id: r.id,
    batchId: r.batch_id,
    opportunityId: r.opportunity_id,
    deliverableIds,
    clientPriceCents: r.client_price_cents,
    feedback: r.feedback,
    feedbackNote: r.feedback_note,
    deliverableFeedback: {},
    snapshot,
  };
}

export function getBatch(db: Db, batchId: string): SubmissionBatchDTO | undefined {
  const row = db.prepare("SELECT * FROM submission_batches WHERE id = ?").get(batchId) as
    | BatchRow
    | undefined;
  if (!row) return undefined;
  const items = listItems(db, batchId);
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    status: row.status,
    createdAt: row.created_at,
    submittedAt: row.submitted_at,
    items,
  };
}

function listItems(db: Db, batchId: string): SubmissionItemDTO[] {
  const rows = db
    .prepare("SELECT * FROM submission_items WHERE batch_id = ? ORDER BY rowid")
    .all(batchId) as ItemRow[];
  return rows.map((r) => {
    const scope = db
      .prepare(
        "SELECT deliverable_id FROM submission_item_deliverables WHERE item_id = ? ORDER BY rowid",
      )
      .all(r.id) as { deliverable_id: string }[];
    const item = mapItem(r, scope.map((s) => s.deliverable_id));
    // 逐项反馈（B-01：同达人两项可分别通过/不通过）
    const fb = db
      .prepare("SELECT deliverable_id, feedback, note FROM submission_item_feedback WHERE item_id = ?")
      .all(r.id) as { deliverable_id: string; feedback: FeedbackStatus; note: string | null }[];
    for (const f of fb) {
      item.deliverableFeedback[f.deliverable_id] = { feedback: f.feedback, note: f.note };
    }
    return item;
  });
}

/** 创建草稿批次（不落快照，可改）。 */
export function createDraftBatch(db: Db, input: CreateDraftBatchInput): SubmissionBatchDTO {
  assertProjectWritable(db, input.projectId);
  if (!input.items?.length) throw err.validation("批次至少包含一个条目");

  return withIdempotency(db, input.idempotencyKey, () => {
    const batchId = newId("sub");
    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO submission_batches (id, project_id, name, status, created_at, idempotency_key)
         VALUES (?, ?, ?, 'draft', ?, ?)`,
      ).run(batchId, input.projectId, input.name ?? "新提报批次", nowIso(), input.idempotencyKey ?? null);

      for (const item of input.items) {
        const opp = getOpportunity(db, item.opportunityId);
        if (!opp) throw err.notFound("机会不存在", { opportunityId: item.opportunityId });
        if (!item.deliverableIds.length) throw err.validation("条目至少包含一个交付项", { opportunityId: opp.id });
        const own = new Set(opp.deliverables.map((d) => d.id));
        for (const did of item.deliverableIds) {
          if (!own.has(did)) throw err.validation("条目包含不属于该机会的交付项", { deliverableId: did });
        }
        assertNonNegativeCents(item.clientPriceCents ?? null, "clientPrice");
        const itemId = newId("si");
        db.prepare(
          `INSERT INTO submission_items
            (id, batch_id, opportunity_id, client_price_cents, feedback, feedback_note, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'pending', NULL, ?, ?)`,
        ).run(itemId, batchId, item.opportunityId, item.clientPriceCents ?? null, nowIso(), nowIso());
        for (const did of item.deliverableIds) {
          db.prepare(
            `INSERT INTO submission_item_deliverables (batch_id, item_id, deliverable_id) VALUES (?, ?, ?)`,
          ).run(batchId, itemId, did);
        }
      }
    });
    tx();
    return getBatch(db, batchId)!;
  });
}

/** 锁定批次：把当前达人/账号/范围/对客价写入不可变快照；之后内容不可改写。 */
export function lockBatch(db: Db, batchId: string): SubmissionBatchDTO {
  const batch = getBatch(db, batchId);
  if (!batch) throw err.notFound("提报批次不存在", { batchId });
  if (batch.status !== "draft") throw err.locked("仅草稿批次可以锁定", { status: batch.status });

  const tx = db.transaction(() => {
    for (const item of batch.items) {
      const opp = getOpportunity(db, item.opportunityId)!;
      const creator = opp.creatorId;
      const accountNicknames: string[] = [];
      const scope: SubmissionItemSnapshot["scope"] = [];
      for (const did of item.deliverableIds) {
        const d = listDeliverables(db, opp.id).find((x) => x.id === did)!;
        scope.push({ deliverableId: d.id, contentType: d.contentType, quantity: d.quantity });
        if (d.accountId) {
          const acc = db
            .prepare("SELECT nickname FROM platform_accounts WHERE id = ?")
            .get(d.accountId) as { nickname: string } | undefined;
          if (acc) accountNicknames.push(acc.nickname);
        }
      }
      const creatorNameRow = db
        .prepare("SELECT display_name FROM creators WHERE id = ?")
        .get(creator) as { display_name: string } | undefined;
      const snapshot: SubmissionItemSnapshot = {
        creatorDisplayName: creatorNameRow?.display_name ?? "",
        accountNicknames,
        scope,
        clientPriceCents: item.clientPriceCents,
      };
      db.prepare("UPDATE submission_items SET snapshot = ?, updated_at = ? WHERE id = ?").run(
        JSON.stringify(snapshot),
        nowIso(),
        item.id,
      );
    }
    db.prepare("UPDATE submission_batches SET status = 'locked' WHERE id = ?").run(batchId);
  });
  tx();
  return getBatch(db, batchId)!;
}

/** 手工标记已提报（外部发送由用户在外部完成，系统不代发）。 */
export function markSubmitted(db: Db, batchId: string): SubmissionBatchDTO {
  const batch = getBatch(db, batchId);
  if (!batch) throw err.notFound("提报批次不存在", { batchId });
  if (batch.status === "submitted") return batch;
  db.prepare(
    "UPDATE submission_batches SET status = 'submitted', submitted_at = ? WHERE id = ?",
  ).run(nowIso(), batchId);
  return getBatch(db, batchId)!;
}

export interface FeedbackInput {
  itemId: string;
  feedback?: FeedbackStatus;
  feedbackNote?: string | null;
  perDeliverable?: Record<string, { feedback: FeedbackStatus; note?: string | null }>;
}

/** 记录反馈：条目整体反馈 + 逐项反馈；只写本批本条目，不跨批修改。 */
export function recordFeedback(db: Db, input: FeedbackInput): SubmissionItemDTO {
  const itemRow = db.prepare("SELECT * FROM submission_items WHERE id = ?").get(input.itemId) as
    | ItemRow
    | undefined;
  if (!itemRow) throw err.notFound("提报条目不存在", { itemId: input.itemId });

  const tx = db.transaction(() => {
    if (input.feedback) {
      db.prepare(
        "UPDATE submission_items SET feedback = ?, feedback_note = ?, updated_at = ? WHERE id = ?",
      ).run(input.feedback, input.feedbackNote ?? null, nowIso(), input.itemId);
    } else if (input.feedbackNote !== undefined) {
      db.prepare("UPDATE submission_items SET feedback_note = ?, updated_at = ? WHERE id = ?").run(
        input.feedbackNote,
        nowIso(),
        input.itemId,
      );
    }
    if (input.perDeliverable) {
      for (const [deliverableId, fb] of Object.entries(input.perDeliverable)) {
        db.prepare(
          `INSERT INTO submission_item_feedback (id, item_id, deliverable_id, feedback, note, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(item_id, deliverable_id) DO UPDATE SET feedback = excluded.feedback, note = excluded.note, updated_at = excluded.updated_at`,
        ).run(newId("fb"), input.itemId, deliverableId, fb.feedback, fb.note ?? null, nowIso());
      }
    }
  });
  tx();
  const refreshed = listItems(db, itemRow.batch_id).find((i) => i.id === input.itemId)!;
  return refreshed;
}
