/*
 * 交付项草稿服务（M-04/S-01/A-05，M4 所有）。
 * - 仅草稿（未锁定、无有效确认、不在已锁定/已提报批次中）可改可删；
 * - 已提报/已确认内容走 M5 快照，不在此改写；
 * - 已确认项必须先撤销确认才能取消（删除）；
 * - 数量为正整数；数量不等于达人数。
 */

import type { Db } from "../db/connection.js";
import { err } from "../domain/errors.js";
import { nowIso } from "../domain/ids.js";
import type { DeliverableDTO, ContentType } from "../domain/types.js";

interface DeliverableRow {
  id: string;
  opportunity_id: string;
  account_id: string | null;
  content_type: ContentType;
  quantity: number;
  intended_schedule: string | null;
  conditions: string | null;
  locked: number;
}

const CONTENT_TYPES: ContentType[] = ["image_text", "video", "live", "other"];

function mapRow(r: DeliverableRow): DeliverableDTO {
  return {
    id: r.id,
    opportunityId: r.opportunity_id,
    accountId: r.account_id,
    contentType: r.content_type,
    quantity: r.quantity,
    intendedSchedule: r.intended_schedule,
    conditions: r.conditions,
    locked: r.locked === 1,
  };
}

function loadRow(db: Db, deliverableId: string): DeliverableRow {
  const row = db
    .prepare("SELECT * FROM deliverables WHERE id = ?")
    .get(deliverableId) as DeliverableRow | undefined;
  if (!row) throw err.notFound("交付项不存在", { deliverableId });
  return row;
}

/** 是否被一份“有效确认”引用（已撤销不计）。 */
function referencedByValidConfirmation(db: Db, deliverableId: string): boolean {
  const row = db
    .prepare(
      `SELECT cd.deliverable_id
         FROM confirmation_deliverables cd
         JOIN confirmations c ON c.id = cd.confirmation_id
        WHERE cd.deliverable_id = ? AND c.status = 'confirmed'
        LIMIT 1`,
    )
    .get(deliverableId);
  return Boolean(row);
}

/** 是否被已锁定/已提报批次引用（快照范围，不可改）。 */
function referencedByLockedBatch(db: Db, deliverableId: string): boolean {
  const row = db
    .prepare(
      `SELECT sid.deliverable_id
         FROM submission_item_deliverables sid
         JOIN submission_items si ON si.id = sid.item_id
         JOIN submission_batches b ON b.id = si.batch_id
        WHERE sid.deliverable_id = ? AND b.status IN ('locked','submitted')
        LIMIT 1`,
    )
    .get(deliverableId);
  return Boolean(row);
}

/** 草稿守卫：已锁定 / 有效确认 / 锁定或已提报批次引用时拒绝改删。 */
function assertDraftEditable(db: Db, row: DeliverableRow, action: "修改" | "取消"): void {
  if (row.locked === 1) {
    throw err.locked(`该交付项已锁定，不能${action}；如需变更请重新提报/确认`, {
      deliverableId: row.id,
    });
  }
  if (referencedByValidConfirmation(db, row.id)) {
    throw err.illegalConfirm(
      `该交付项已有有效合作确认，必须先撤销确认才能${action}`,
      { deliverableId: row.id },
    );
  }
  if (referencedByLockedBatch(db, row.id)) {
    throw err.locked(`该交付项已进入锁定/已提报批次，不能${action}；请从新批次调整`, {
      deliverableId: row.id,
    });
  }
}

export interface DeliverablePatch {
  accountId?: string | null;
  contentType?: ContentType;
  quantity?: number;
  intendedSchedule?: string | null;
  conditions?: string | null;
}

/** 编辑草稿交付项：仅更新传入字段；数量必须为正整数。 */
export function updateDeliverable(db: Db, deliverableId: string, patch: DeliverablePatch): DeliverableDTO {
  const row = loadRow(db, deliverableId);
  assertDraftEditable(db, row, "修改");

  if (patch.contentType !== undefined && !CONTENT_TYPES.includes(patch.contentType)) {
    throw err.validation("内容形式非法", { contentType: patch.contentType });
  }
  if (patch.quantity !== undefined && (!Number.isInteger(patch.quantity) || patch.quantity < 1)) {
    throw err.validation("交付项数量必须是正整数", { quantity: patch.quantity });
  }

  db.prepare(
    `UPDATE deliverables
        SET account_id = ?, content_type = ?, quantity = ?,
            intended_schedule = ?, conditions = ?, updated_at = ?
      WHERE id = ?`,
  ).run(
    patch.accountId !== undefined ? patch.accountId : row.account_id,
    patch.contentType ?? row.content_type,
    patch.quantity ?? row.quantity,
    patch.intendedSchedule !== undefined ? patch.intendedSchedule : row.intended_schedule,
    patch.conditions !== undefined ? patch.conditions : row.conditions,
    nowIso(),
    deliverableId,
  );
  return mapRow(loadRow(db, deliverableId));
}

/** 删除（取消）草稿交付项；有效确认/锁定快照引用时拒绝。 */
export function deleteDeliverable(db: Db, deliverableId: string): void {
  const row = loadRow(db, deliverableId);
  assertDraftEditable(db, row, "取消");
  db.prepare("DELETE FROM deliverables WHERE id = ?").run(deliverableId);
}
