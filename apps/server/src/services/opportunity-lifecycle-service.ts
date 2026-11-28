/*
 * 机会 / 项目生命周期服务（S-01/S-02/S-03/H-02/H-03，M4 所有）。
 * - 关闭必须有原因并留记录，可重开（复用同一机会，不新建）；
 * - 改期保留原动作行与更改时间；完成顺手设下一个由 action-service 承担；
 * - 临时外部达人直接加入（同一实体、临时标记），提升入库 ID 不变；
 * - 项目资料更新、归档前未完成动作预检；归档/恢复走 project-service 状态机。
 */

import type { Db } from "../db/connection.js";
import { err } from "../domain/errors.js";
import { nowIso } from "../domain/ids.js";
import { yuanToCents, assertNonNegativeCents } from "../domain/money.js";
import {
  getProject,
  assertProjectWritable,
  setProjectStatus,
} from "./project-service.js";
import {
  getOpportunity,
  addToProject,
} from "./opportunity-service.js";
import { getCreator, createCreator } from "./creator-service.js";
import { recordInteraction } from "./interaction-service.js";
import type {
  ContactDTO,
  CommunicationStatus,
  CreatorDTO,
  NextActionDTO,
  Platform,
  ProjectDTO,
} from "../domain/types.js";

/* ---------- 关闭 / 重开 ---------- */

const REOPENABLE: CommunicationStatus[] = ["to_contact", "awaiting_reply", "in_progress", "paused"];

/** 关闭机会：原因必填，写入一条“关闭”沟通记录保留关闭事实；不删历史、不抹确认。 */
export function closeOpportunity(
  db: Db,
  opportunityId: string,
  reason: string,
): { opportunity: ReturnType<typeof getOpportunity>; interactionId: string } {
  const opp = getOpportunity(db, opportunityId);
  if (!opp) throw err.notFound("机会不存在", { opportunityId });
  assertProjectWritable(db, opp.projectId);
  const trimmed = (reason ?? "").trim();
  if (!trimmed) throw err.validation("关闭原因必填");

  const tx = db.transaction(() => {
    db.prepare(
      "UPDATE opportunities SET communication_status = 'closed', updated_at = ? WHERE id = ?",
    ).run(nowIso(), opportunityId);
  });
  tx();

  const interaction = recordInteraction(db, {
    creatorId: opp.creatorId,
    opportunityId,
    contactId: opp.primaryContactId,
    channel: "关闭",
    summary: `关闭原因：${trimmed}`,
  });
  return { opportunity: getOpportunity(db, opportunityId)!, interactionId: interaction.id };
}

/** 重开机会：复用同一机会，状态回到可沟通状态；留一条“重开”记录。 */
export function reopenOpportunity(
  db: Db,
  opportunityId: string,
  nextStatus?: CommunicationStatus,
  note?: string,
): ReturnType<typeof getOpportunity> {
  const opp = getOpportunity(db, opportunityId);
  if (!opp) throw err.notFound("机会不存在", { opportunityId });
  assertProjectWritable(db, opp.projectId);
  const status = nextStatus ?? "to_contact";
  if (!REOPENABLE.includes(status)) {
    throw err.validation("重开状态非法", { status });
  }
  db.prepare(
    "UPDATE opportunities SET communication_status = ?, updated_at = ? WHERE id = ?",
  ).run(status, nowIso(), opportunityId);
  recordInteraction(db, {
    creatorId: opp.creatorId,
    opportunityId,
    contactId: opp.primaryContactId,
    channel: "重开",
    summary: (note ?? "").trim() || "重新联系",
  });
  return getOpportunity(db, opportunityId)!;
}

/* ---------- 改期（保留原动作行） ---------- */

interface ActionRow {
  id: string;
  opportunity_id: string;
  text: string;
  due_at: string | null;
  status: "todo" | "done" | "cancelled";
  updated_at: string;
}

function mapAction(r: ActionRow): NextActionDTO {
  return {
    id: r.id,
    opportunityId: r.opportunity_id,
    text: r.text,
    dueAt: r.due_at,
    status: r.status,
    updatedAt: r.updated_at,
  };
}

/** 改期：更新待办文本/到期日，保留原动作行与历史；无日期即“待安排”。 */
export function rescheduleAction(
  db: Db,
  actionId: string,
  patch: { text?: string; dueAt?: string | null },
): NextActionDTO {
  const row = db.prepare("SELECT * FROM next_actions WHERE id = ?").get(actionId) as
    | ActionRow
    | undefined;
  if (!row) throw err.notFound("动作不存在", { actionId });
  if (row.status !== "todo") throw err.state("仅未完成动作可以改期", { actionId, status: row.status });

  const text = patch.text !== undefined ? patch.text.trim() : row.text;
  if (!text) throw err.validation("动作文本必填");
  db.prepare(
    "UPDATE next_actions SET text = ?, due_at = ?, updated_at = ? WHERE id = ?",
  ).run(text, patch.dueAt !== undefined ? patch.dueAt : row.due_at, nowIso(), actionId);
  return mapAction(db.prepare("SELECT * FROM next_actions WHERE id = ?").get(actionId) as ActionRow);
}

/* ---------- 临时外部达人直接加入（H-02） ---------- */

export interface AddExternalCreatorInput {
  projectId: string;
  displayName: string;
  platform?: Platform | null;
  profileUrl?: string | null;
  nickname?: string | null;
  source?: string | null;
}

function normalizeUrl(url: string | null | undefined): string {
  return (url ?? "").trim().toLowerCase().replace(/\/+$/, "");
}

/**
 * 项目内直接添加外部达人：
 * - 同平台主页链接已存在则定位已有达人，不新建；
 * - 否则创建同一 Creator 实体并标记项目临时来源（asset_status=temporary）；
 * - 随后加入项目，重复加入由 addToProject 定位已有机会。
 */
export function addExternalCreatorToProject(
  db: Db,
  input: AddExternalCreatorInput,
): { creator: CreatorDTO; opportunity: ReturnType<typeof getOpportunity>; created: boolean } {
  assertProjectWritable(db, input.projectId);
  const displayName = (input.displayName ?? "").trim();
  if (!displayName) throw err.validation("达人名称必填");

  // 身份定位：同平台同主页链接复用已有主体（不按昵称合并）
  let creator: CreatorDTO | undefined;
  if (input.platform && input.profileUrl) {
    const existing = db
      .prepare(
        `SELECT c.id FROM creators c
           JOIN platform_accounts a ON a.creator_id = c.id
          WHERE a.platform = ? AND lower(a.profile_url) = ? AND c.archived = 0
          LIMIT 1`,
      )
      .get(input.platform, normalizeUrl(input.profileUrl)) as { id: string } | undefined;
    if (existing) creator = getCreator(db, existing.id);
  }

  let created = false;
  if (!creator) {
    creator = createCreator(db, {
      displayName,
      source: input.source ?? "项目临时来源",
      assetStatus: "temporary",
      accounts:
        input.platform && input.profileUrl
          ? [
              {
                platform: input.platform,
                profileUrl: input.profileUrl,
                nickname: input.nickname ?? displayName,
              },
            ]
          : [],
    });
    created = true;
  }

  const [result] = addToProject(db, { projectId: input.projectId, creatorIds: [creator.id] });
  return { creator, opportunity: result.opportunity, created };
}

/* ---------- 项目资料更新 / 归档预检 ---------- */

export interface UpdateProjectPatch {
  client?: string | null;
  platforms?: Platform[];
  brief?: string | null;
  totalBudgetYuan?: number | null;
  perCreatorBudgetMinYuan?: number | null;
  perCreatorBudgetMaxYuan?: number | null;
  targetCreatorCount?: number | null;
  deadline?: string | null;
}

export function updateProject(db: Db, projectId: string, patch: UpdateProjectPatch): ProjectDTO {
  const project = assertProjectWritable(db, projectId);

  const totalBudgetCents = yuanToCents(patch.totalBudgetYuan ?? undefined);
  const minCents = yuanToCents(patch.perCreatorBudgetMinYuan ?? undefined);
  const maxCents = yuanToCents(patch.perCreatorBudgetMaxYuan ?? undefined);
  assertNonNegativeCents(totalBudgetCents, "totalBudget");
  assertNonNegativeCents(minCents, "perCreatorBudgetMin");
  assertNonNegativeCents(maxCents, "perCreatorBudgetMax");
  if (minCents !== null && maxCents !== null && minCents > maxCents) {
    throw err.validation("单达人参考预算下限不能大于上限");
  }
  if (
    patch.targetCreatorCount !== undefined &&
    patch.targetCreatorCount !== null &&
    (!Number.isInteger(patch.targetCreatorCount) || patch.targetCreatorCount < 0)
  ) {
    throw err.validation("目标达人数必须是非负整数", { targetCreatorCount: patch.targetCreatorCount });
  }

  const next: ProjectDTO = {
    ...project,
    client: patch.client !== undefined ? patch.client : project.client,
    platforms: patch.platforms ?? project.platforms,
    brief: patch.brief !== undefined ? patch.brief : project.brief,
    totalBudgetCents: totalBudgetCents ?? project.totalBudgetCents,
    perCreatorBudgetMinCents: minCents ?? project.perCreatorBudgetMinCents,
    perCreatorBudgetMaxCents: maxCents ?? project.perCreatorBudgetMaxCents,
    targetCreatorCount:
      patch.targetCreatorCount !== undefined ? patch.targetCreatorCount : project.targetCreatorCount,
    deadline: patch.deadline !== undefined ? patch.deadline : project.deadline,
  };

  db.prepare(
    `UPDATE projects SET client = ?, platforms = ?, brief = ?,
       total_budget_cents = ?, per_creator_budget_min_cents = ?,
       per_creator_budget_max_cents = ?, target_creator_count = ?, deadline = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    next.client,
    JSON.stringify(next.platforms),
    next.brief,
    next.totalBudgetCents,
    next.perCreatorBudgetMinCents,
    next.perCreatorBudgetMaxCents,
    next.targetCreatorCount,
    next.deadline,
    nowIso(),
    projectId,
  );
  return getProject(db, projectId)!;
}

export interface ArchivePreview {
  projectId: string;
  openActions: {
    actionId: string;
    text: string;
    dueAt: string | null;
    opportunityId: string;
    creatorName: string;
  }[];
  opportunityCount: number;
  validConfirmationCount: number;
}

/** 归档前预检：列出未完成动作让用户统一处理；不自动关闭、不抹确认。 */
export function previewArchive(db: Db, projectId: string): ArchivePreview {
  const project = getProject(db, projectId);
  if (!project) throw err.notFound("项目不存在", { projectId });

  const openActions = db
    .prepare(
      `SELECT na.id AS action_id, na.text, na.due_at, na.opportunity_id, c.display_name
         FROM next_actions na
         JOIN opportunities op ON op.id = na.opportunity_id
         JOIN creators c ON c.id = op.creator_id
        WHERE op.project_id = ? AND na.status = 'todo'
        ORDER BY na.due_at IS NULL, na.due_at, na.rowid`,
    )
    .all(projectId) as {
      action_id: string;
      text: string;
      due_at: string | null;
      opportunity_id: string;
      display_name: string;
    }[];

  const opportunityCount = (
    db.prepare("SELECT COUNT(*) c FROM opportunities WHERE project_id = ?").get(projectId) as {
      c: number;
    }
  ).c;
  const validConfirmationCount = (
    db
      .prepare(
        `SELECT COUNT(DISTINCT c.id) n
           FROM confirmations c
           JOIN opportunities op ON op.id = c.opportunity_id
          WHERE op.project_id = ? AND c.status = 'confirmed'`,
      )
      .get(projectId) as { n: number }
  ).n;

  return {
    projectId,
    openActions: openActions.map((a) => ({
      actionId: a.action_id,
      text: a.text,
      dueAt: a.due_at,
      opportunityId: a.opportunity_id,
      creatorName: a.display_name,
    })),
    opportunityCount,
    validConfirmationCount,
  };
}

/** 归档（调用既有状态机）：归档后写入接口拒绝。 */
export function archiveProject(db: Db, projectId: string): ProjectDTO {
  const project = getProject(db, projectId);
  if (!project) throw err.notFound("项目不存在", { projectId });
  return setProjectStatus(db, projectId, "archived");
}

export function restoreProject(db: Db, projectId: string): ProjectDTO {
  const project = getProject(db, projectId);
  if (!project) throw err.notFound("项目不存在", { projectId });
  return setProjectStatus(db, projectId, "active");
}

/* ---------- 机会候选联系人（只读聚合，供记录沟通继承） ---------- */

interface ContactRow {
  id: string;
  name: string;
  role: string | null;
  wechat: string | null;
  phone: string | null;
  email: string | null;
  note: string | null;
  organization_id: string | null;
}

/** 机会候选联系人：该达人有效关系联系人 + 本次对接人（只读聚合，供记录沟通继承）。 */
export function listCreatorContacts(db: Db, opportunityId: string): ContactDTO[] {
  const opp = getOpportunity(db, opportunityId);
  if (!opp) throw err.notFound("机会不存在", { opportunityId });
  const rows = db
    .prepare(
      `SELECT DISTINCT ct.id, ct.name, ct.role, ct.wechat, ct.phone, ct.email, ct.note, ct.organization_id
         FROM contacts ct
         LEFT JOIN relationships r ON r.contact_id = ct.id AND r.active = 1
        WHERE r.creator_id = ? OR ct.id = ?
        ORDER BY ct.id`,
    )
    .all(opp.creatorId, opp.primaryContactId) as ContactRow[];
  return rows.map((ct) => ({
    id: ct.id,
    name: ct.name,
    role: ct.role,
    wechat: ct.wechat,
    phone: ct.phone,
    email: ct.email,
    note: ct.note,
    organizationId: ct.organization_id,
  }));
}
