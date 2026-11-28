/*
 * 下一步动作服务（S-03）。每个机会最多一条未完成主动作；
 * 完成时可顺手设置下一个；已完成动作留历史，不删除。
 */

import type { Db } from "../db/connection.js";
import { err } from "../domain/errors.js";
import { newId, nowIso } from "../domain/ids.js";
import { getOpportunity } from "./opportunity-service.js";
import type { NextActionDTO, ActionStatus } from "../domain/types.js";

export interface SetNextActionInput {
  opportunityId: string;
  text: string;
  dueAt?: string | null;
}

interface ActionRow {
  id: string;
  opportunity_id: string;
  text: string;
  due_at: string | null;
  status: ActionStatus;
  created_at: string;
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

export function listActions(db: Db, opportunityId: string): NextActionDTO[] {
  const rows = db
    .prepare("SELECT * FROM next_actions WHERE opportunity_id = ? ORDER BY rowid")
    .all(opportunityId) as ActionRow[];
  return rows.map(mapAction);
}

export function getOpenAction(db: Db, opportunityId: string): NextActionDTO | undefined {
  const row = db
    .prepare("SELECT * FROM next_actions WHERE opportunity_id = ? AND status = 'todo' LIMIT 1")
    .get(opportunityId) as ActionRow | undefined;
  return row ? mapAction(row) : undefined;
}

/** 设置待办；已有未完成主动作时拒绝（避免双开），先完成旧动作再设新的。 */
export function setNextAction(db: Db, input: SetNextActionInput): NextActionDTO {
  const opp = getOpportunity(db, input.opportunityId);
  if (!opp) throw err.notFound("机会不存在", { opportunityId: input.opportunityId });
  const text = (input.text ?? "").trim();
  if (!text) throw err.validation("动作文本必填");
  if (getOpenAction(db, input.opportunityId)) {
    throw err.state("该机会已有一条未完成主动作，请先完成或取消它", { opportunityId: input.opportunityId });
  }
  const id = newId("na");
  db.prepare(
    `INSERT INTO next_actions (id, opportunity_id, text, due_at, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'todo', ?, ?)`,
  ).run(id, input.opportunityId, text, input.dueAt ?? null, nowIso(), nowIso());
  const row = db.prepare("SELECT * FROM next_actions WHERE id = ?").get(id) as ActionRow;
  return mapAction(row);
}

/**
 * 完成动作；可选同时设置下一个待办（同一事务）。
 * 改期保留原动作及更改时间（M4 界面承载，服务提供状态字段）。
 */
export function completeAction(
  db: Db,
  actionId: string,
  next?: SetNextActionInput,
): { completed: NextActionDTO; nextAction: NextActionDTO | null } {
  const row = db.prepare("SELECT * FROM next_actions WHERE id = ?").get(actionId) as ActionRow | undefined;
  if (!row) throw err.notFound("动作不存在", { actionId });

  let nextAction: NextActionDTO | null = null;
  const tx = db.transaction(() => {
    db.prepare(
      "UPDATE next_actions SET status = 'done', updated_at = ? WHERE id = ?",
    ).run(nowIso(), actionId);
    if (next) {
      nextAction = setNextAction(db, next);
    }
  });
  tx();
  const completed = mapAction(
    db.prepare("SELECT * FROM next_actions WHERE id = ?").get(actionId) as ActionRow,
  );
  return { completed, nextAction };
}

/** 取消动作（保留历史）。 */
export function cancelAction(db: Db, actionId: string): NextActionDTO {
  const row = db.prepare("SELECT * FROM next_actions WHERE id = ?").get(actionId) as ActionRow | undefined;
  if (!row) throw err.notFound("动作不存在", { actionId });
  db.prepare("UPDATE next_actions SET status = 'cancelled', updated_at = ? WHERE id = ?").run(nowIso(), actionId);
  return mapAction(db.prepare("SELECT * FROM next_actions WHERE id = ?").get(actionId) as ActionRow);
}
