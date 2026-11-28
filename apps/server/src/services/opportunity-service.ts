/*
 * 机会服务（A-02/M-04/S-01）：加入项目。
 * - 项目×达人唯一：重复加入定位已有机会，不新建；可新增交付项草稿；
 * - 关闭后重新联系复用机会并保留关闭记录；
 * - 归档项目拒绝写入。
 */

import type { Db } from "../db/connection.js";
import { err } from "../domain/errors.js";
import { newId, nowIso } from "../domain/ids.js";
import { assertProjectWritable } from "./project-service.js";
import { getCreator } from "./creator-service.js";
import { withIdempotency } from "./idempotency.js";
import type {
  OpportunityDTO,
  DeliverableDTO,
  CommunicationStatus,
  ContentType,
} from "../domain/types.js";

export interface DeliverableDraft {
  accountId?: string | null;
  contentType: ContentType;
  quantity: number;
  intendedSchedule?: string | null;
  conditions?: string | null;
}

export interface AddToProjectInput {
  projectId: string;
  creatorIds: string[];
  /** 可选：随加入一并创建的交付项草稿（按 creatorIds 顺序对应；M4 也可后补） */
  deliverables?: DeliverableDraft[];
  primaryContactId?: string | null;
  note?: string | null;
  communicationStatus?: CommunicationStatus;
  idempotencyKey?: string;
}

export interface AddedOpportunity {
  opportunity: OpportunityDTO;
  created: boolean;
}

interface OpportunityRow {
  id: string;
  project_id: string;
  creator_id: string;
  primary_contact_id: string | null;
  communication_status: CommunicationStatus;
  note: string | null;
}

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

function mapDeliverable(r: DeliverableRow): DeliverableDTO {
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

export function listDeliverables(db: Db, opportunityId: string): DeliverableDTO[] {
  const rows = db
    .prepare("SELECT * FROM deliverables WHERE opportunity_id = ? ORDER BY rowid")
    .all(opportunityId) as DeliverableRow[];
  return rows.map(mapDeliverable);
}

function mapOpportunity(r: OpportunityRow, deliverables: DeliverableDTO[]): OpportunityDTO {
  return {
    id: r.id,
    projectId: r.project_id,
    creatorId: r.creator_id,
    primaryContactId: r.primary_contact_id,
    communicationStatus: r.communication_status,
    note: r.note,
    deliverables,
  };
}

export function getOpportunity(db: Db, id: string): OpportunityDTO | undefined {
  const row = db.prepare("SELECT * FROM opportunities WHERE id = ?").get(id) as
    | OpportunityRow
    | undefined;
  if (!row) return undefined;
  return mapOpportunity(row, listDeliverables(db, id));
}

export function getOpportunityByProjectCreator(
  db: Db,
  projectId: string,
  creatorId: string,
): OpportunityDTO | undefined {
  const row = db
    .prepare("SELECT * FROM opportunities WHERE project_id = ? AND creator_id = ?")
    .get(projectId, creatorId) as OpportunityRow | undefined;
  if (!row) return undefined;
  return mapOpportunity(row, listDeliverables(db, row.id));
}

/** 新增交付项草稿（未锁定；已锁定/已提报范围另走新轮次）。 */
export function addDeliverable(
  db: Db,
  opportunityId: string,
  draft: DeliverableDraft,
): DeliverableDTO {
  if (!Number.isInteger(draft.quantity) || draft.quantity < 1) {
    throw err.validation("交付项数量必须是正整数", { quantity: draft.quantity });
  }
  const id = newId("d");
  db.prepare(
    `INSERT INTO deliverables
      (id, opportunity_id, account_id, content_type, quantity, intended_schedule, conditions, locked, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
  ).run(
    id,
    opportunityId,
    draft.accountId ?? null,
    draft.contentType,
    draft.quantity,
    draft.intendedSchedule ?? null,
    draft.conditions ?? null,
    nowIso(),
    nowIso(),
  );
  return listDeliverables(db, opportunityId).find((d) => d.id === id)!;
}

export function addToProject(db: Db, input: AddToProjectInput): AddedOpportunity[] {
  const project = assertProjectWritable(db, input.projectId);
  if (!input.creatorIds?.length) throw err.validation("至少选择一个达人");

  return withIdempotency(db, input.idempotencyKey, () => {
    const results: AddedOpportunity[] = [];
    const tx = db.transaction(() => {
      for (const creatorId of input.creatorIds) {
        const creator = getCreator(db, creatorId);
        if (!creator) throw err.notFound("达人主体不存在", { creatorId });

        const existing = getOpportunityByProjectCreator(db, project.id, creatorId);
        if (existing) {
          results.push({ opportunity: existing, created: false });
          continue;
        }
        const opportunityId = newId("op");
        db.prepare(
          `INSERT INTO opportunities
            (id, project_id, creator_id, primary_contact_id, communication_status, note, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          opportunityId,
          project.id,
          creatorId,
          input.primaryContactId ?? null,
          input.communicationStatus ?? "to_contact",
          input.note ?? null,
          nowIso(),
          nowIso(),
        );
        const created = getOpportunity(db, opportunityId)!;
        results.push({ opportunity: created, created: true });
      }
    });
    tx();
    return results;
  });
}

export function listOpportunities(db: Db, projectId: string): OpportunityDTO[] {
  const rows = db
    .prepare("SELECT * FROM opportunities WHERE project_id = ? ORDER BY rowid")
    .all(projectId) as OpportunityRow[];
  return rows.map((r) => mapOpportunity(r, listDeliverables(db, r.id)));
}

/** 更新沟通状态（S-01 手动更新并记录；关闭必须有原因由 M4 界面补，服务层接受 closed）。 */
export function setCommunicationStatus(
  db: Db,
  opportunityId: string,
  status: CommunicationStatus,
): OpportunityDTO {
  const opp = getOpportunity(db, opportunityId);
  if (!opp) throw err.notFound("机会不存在", { opportunityId });
  db.prepare("UPDATE opportunities SET communication_status = ?, updated_at = ? WHERE id = ?").run(
    status,
    nowIso(),
    opportunityId,
  );
  return getOpportunity(db, opportunityId)!;
}
