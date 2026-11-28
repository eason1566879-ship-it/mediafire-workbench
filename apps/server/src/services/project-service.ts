/*
 * 项目服务（M-04/S-02）。项目状态：进行中/已收口/已归档；归档后阻止误写，可恢复。
 * 预算区分总预算与单达人参考区间，均可空（null=未知），不参与凑数。
 */

import type { Db } from "../db/connection.js";
import { err } from "../domain/errors.js";
import { newId, nowIso } from "../domain/ids.js";
import { yuanToCents, assertNonNegativeCents } from "../domain/money.js";
import type { ProjectDTO, ProjectStatus, Platform } from "../domain/types.js";

export interface CreateProjectInput {
  name: string;
  client?: string | null;
  platforms?: Platform[];
  brief?: string | null;
  totalBudgetYuan?: number | null;
  perCreatorBudgetMinYuan?: number | null;
  perCreatorBudgetMaxYuan?: number | null;
  targetCreatorCount?: number | null;
  deadline?: string | null;
}

interface ProjectRow {
  id: string;
  name: string;
  client: string | null;
  platforms: string;
  brief: string | null;
  total_budget_cents: number | null;
  per_creator_budget_min_cents: number | null;
  per_creator_budget_max_cents: number | null;
  target_creator_count: number | null;
  deadline: string | null;
  status: ProjectStatus;
}

function mapProject(r: ProjectRow): ProjectDTO {
  return {
    id: r.id,
    name: r.name,
    client: r.client,
    platforms: (JSON.parse(r.platforms) as Platform[]) ?? [],
    brief: r.brief,
    totalBudgetCents: r.total_budget_cents,
    perCreatorBudgetMinCents: r.per_creator_budget_min_cents,
    perCreatorBudgetMaxCents: r.per_creator_budget_max_cents,
    targetCreatorCount: r.target_creator_count,
    deadline: r.deadline,
    status: r.status,
  };
}

export function createProject(db: Db, input: CreateProjectInput): ProjectDTO {
  const name = (input.name ?? "").trim();
  if (!name) throw err.validation("项目名称必填");
  const totalBudgetCents = yuanToCents(input.totalBudgetYuan ?? null);
  const minCents = yuanToCents(input.perCreatorBudgetMinYuan ?? null);
  const maxCents = yuanToCents(input.perCreatorBudgetMaxYuan ?? null);
  assertNonNegativeCents(totalBudgetCents, "totalBudget");
  assertNonNegativeCents(minCents, "perCreatorBudgetMin");
  assertNonNegativeCents(maxCents, "perCreatorBudgetMax");
  if (minCents !== null && maxCents !== null && minCents > maxCents) {
    throw err.validation("单达人参考预算下限不能大于上限");
  }

  const id = newId("p");
  db.prepare(
    `INSERT INTO projects
      (id, name, client, platforms, brief, total_budget_cents, per_creator_budget_min_cents,
       per_creator_budget_max_cents, target_creator_count, deadline, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
  ).run(
    id,
    name,
    input.client ?? null,
    JSON.stringify(input.platforms ?? []),
    input.brief ?? null,
    totalBudgetCents,
    minCents,
    maxCents,
    input.targetCreatorCount ?? null,
    input.deadline ?? null,
    nowIso(),
    nowIso(),
  );
  return getProject(db, id)!;
}

export function getProject(db: Db, id: string): ProjectDTO | undefined {
  const row = db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as ProjectRow | undefined;
  return row ? mapProject(row) : undefined;
}

export function listProjects(db: Db): ProjectDTO[] {
  const rows = db.prepare("SELECT * FROM projects ORDER BY rowid").all() as ProjectRow[];
  return rows.map(mapProject);
}

/** 归档项目：归档后写入接口拒绝（STATE_CONFLICT）；可恢复到进行中。 */
export function setProjectStatus(db: Db, id: string, status: ProjectStatus): ProjectDTO {
  const project = getProject(db, id);
  if (!project) throw err.notFound("项目不存在", { id });
  db.prepare("UPDATE projects SET status = ?, updated_at = ? WHERE id = ?").run(status, nowIso(), id);
  return getProject(db, id)!;
}

/** 归档项目内拒绝写入（机会/报价/确认等服务入口统一调用）。 */
export function assertProjectWritable(db: Db, projectId: string): ProjectDTO {
  const project = getProject(db, projectId);
  if (!project) throw err.notFound("项目不存在", { projectId });
  if (project.status === "archived") {
    throw err.state("项目已归档，禁止写入；请先恢复为进行中", { projectId });
  }
  return project;
}
