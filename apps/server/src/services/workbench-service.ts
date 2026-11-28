/*
 * 工作台聚合服务（S-03/UX-01/UX-02，M4 所有）。
 * - 今天 / 逾期 / 待安排（无日期）分组，可按项目筛选；仅应用内提醒；
 * - 进行中项目简要列表；项目头部可解释计数；
 * - 机会确认摘要按当前未取消交付项计算（未确认/部分确认/已确认），纯呈现层。
 */

import type { Db } from "../db/connection.js";
import { getProject } from "./project-service.js";
import { listOpportunities } from "./opportunity-service.js";
import type {
  CommunicationStatus,
  DeliverableDTO,
  NextActionDTO,
  ProjectDTO,
} from "../domain/types.js";

/* ---------- 确认摘要（呈现层，不改确认服务） ---------- */

export type OpportunityConfirmationSummary = "unconfirmed" | "partial" | "confirmed";

interface ConfirmedScopeRow {
  deliverable_id: string;
}

/**
 * 按当前未取消（现存）交付项计算：
 * 无交付项 → 未确认；有效确认数为 0 → 未确认；全部现存交付项被有效确认 → 已确认；否则部分确认。
 */
export function summarizeConfirmation(
  db: Db,
  opportunityId: string,
  currentDeliverables: DeliverableDTO[],
): OpportunityConfirmationSummary {
  if (currentDeliverables.length === 0) return "unconfirmed";
  const confirmed = new Set<string>();
  const rows = db
    .prepare(
      `SELECT cd.deliverable_id
         FROM confirmation_deliverables cd
         JOIN confirmations c ON c.id = cd.confirmation_id
        WHERE c.opportunity_id = ? AND c.status = 'confirmed'`,
    )
    .all(opportunityId) as ConfirmedScopeRow[];
  for (const r of rows) confirmed.add(r.deliverable_id);

  let confirmedCount = 0;
  for (const d of currentDeliverables) {
    if (confirmed.has(d.id)) confirmedCount++;
  }
  if (confirmedCount === 0) return "unconfirmed";
  if (confirmedCount === currentDeliverables.length) return "confirmed";
  return "partial";
}

/* ---------- 项目概览（头部计数 + 行级摘要） ---------- */

export interface OverviewOpportunity {
  opportunityId: string;
  projectId: string;
  creatorId: string;
  creatorName: string;
  communicationStatus: CommunicationStatus;
  note: string | null;
  deliverables: DeliverableDTO[];
  confirmationSummary: OpportunityConfirmationSummary;
  confirmedDeliverableIds: string[];
  validQuoteCount: number;
  latestValidQuoteCents: number | null;
  latestValidQuotePackage: boolean;
  openAction: NextActionDTO | null;
}

export interface ProjectOverview {
  project: ProjectDTO;
  counts: {
    candidate: number;
    followUp: number;
    validQuote: number;
    confirmedCreator: number;
    partial: number;
    closed: number;
  };
  opportunities: OverviewOpportunity[];
}

function dayOf(iso: string | null): string | null {
  return iso ? iso.slice(0, 10) : null;
}

export function getProjectOverview(db: Db, projectId: string): ProjectOverview {
  const project = getProject(db, projectId);
  if (!project) {
    throw new Error("项目不存在");
  }
  const opps = listOpportunities(db, projectId);

  const result: OverviewOpportunity[] = [];
  const confirmedCreators = new Set<string>();
  let followUp = 0;
  let validQuoteOpp = 0;
  let partial = 0;
  let closed = 0;

  for (const opp of opps) {
    const creator = db
      .prepare("SELECT display_name FROM creators WHERE id = ?")
      .get(opp.creatorId) as { display_name: string } | undefined;

    // 有效报价（呈现“已有有效报价”计数与最近有效报价摘要）
    const quotes = db
      .prepare(
        "SELECT id, pricing_mode, package_amount_cents FROM quote_revisions WHERE opportunity_id = ? AND status = 'valid' ORDER BY revision_no",
      )
      .all(opp.id) as { id: string; pricing_mode: "itemized" | "package"; package_amount_cents: number | null }[];

    let latestValidQuoteCents: number | null = null;
    let latestValidQuotePackage = false;
    if (quotes.length > 0) {
      validQuoteOpp++;
      const latest = quotes[quotes.length - 1];
      if (latest.pricing_mode === "package") {
        latestValidQuoteCents = latest.package_amount_cents;
        latestValidQuotePackage = true;
      } else {
        const lines = db
          .prepare(
            "SELECT COALESCE(SUM(line_amount_cents),0) s FROM quote_lines WHERE quote_id = ?",
          )
          .get(latest.id) as { s: number };
        latestValidQuoteCents = lines.s;
        latestValidQuotePackage = false;
      }
    }

    // 未完成主动作
    const actionRow = db
      .prepare(
        "SELECT * FROM next_actions WHERE opportunity_id = ? AND status = 'todo' LIMIT 1",
      )
      .get(opp.id) as
      | {
          id: string;
          opportunity_id: string;
          text: string;
          due_at: string | null;
          status: NextActionDTO["status"];
          updated_at: string;
        }
      | undefined;
    const openAction: NextActionDTO | null = actionRow
      ? {
          id: actionRow.id,
          opportunityId: actionRow.opportunity_id,
          text: actionRow.text,
          dueAt: actionRow.due_at,
          status: actionRow.status,
          updatedAt: actionRow.updated_at,
        }
      : null;
    if (openAction) followUp++;

    const summary = summarizeConfirmation(db, opp.id, opp.deliverables);
    if (summary === "confirmed") confirmedCreators.add(opp.creatorId);
    if (summary === "partial") partial++;
    if (opp.communicationStatus === "closed") closed++;

    const confirmedIds = db
      .prepare(
        `SELECT cd.deliverable_id AS id
           FROM confirmation_deliverables cd
           JOIN confirmations c ON c.id = cd.confirmation_id
          WHERE c.opportunity_id = ? AND c.status = 'confirmed'`,
      )
      .all(opp.id) as { id: string }[];

    result.push({
      opportunityId: opp.id,
      projectId: opp.projectId,
      creatorId: opp.creatorId,
      creatorName: creator?.display_name ?? "未知达人",
      communicationStatus: opp.communicationStatus,
      note: opp.note,
      deliverables: opp.deliverables,
      confirmationSummary: summary,
      confirmedDeliverableIds: confirmedIds.map((r) => r.id),
      validQuoteCount: quotes.length,
      latestValidQuoteCents,
      latestValidQuotePackage,
      openAction,
    });
  }

  return {
    project,
    counts: {
      candidate: opps.length,
      followUp,
      validQuote: validQuoteOpp,
      confirmedCreator: confirmedCreators.size,
      partial,
      closed,
    },
    opportunities: result,
  };
}

/* ---------- 工作台聚合 ---------- */

export interface WorkbenchActionItem {
  actionId: string;
  opportunityId: string;
  projectId: string;
  projectName: string;
  creatorId: string;
  creatorName: string;
  communicationStatus: CommunicationStatus;
  text: string;
  dueAt: string | null;
  bucket: "overdue" | "today" | "unscheduled" | "upcoming";
}

export interface ActiveProjectBrief {
  projectId: string;
  name: string;
  client: string | null;
  deadline: string | null;
  opportunityCount: number;
  openActionCount: number;
}

export interface WorkbenchDTO {
  overdue: WorkbenchActionItem[];
  today: WorkbenchActionItem[];
  unscheduled: WorkbenchActionItem[];
  upcoming: WorkbenchActionItem[];
  activeProjects: ActiveProjectBrief[];
}

function bucketOf(dueAt: string | null, today: string): WorkbenchActionItem["bucket"] {
  const day = dayOf(dueAt);
  if (!day) return "unscheduled";
  if (day < today) return "overdue";
  if (day === today) return "today";
  return "upcoming";
}

export function getWorkbench(
  db: Db,
  opts: { projectId?: string | null; today?: string },
): WorkbenchDTO {
  const today = opts.today ?? new Date().toISOString().slice(0, 10);

  const params: unknown[] = [];
  let sql = `
    SELECT na.id AS action_id, na.text, na.due_at,
           op.id AS opportunity_id, op.project_id, op.communication_status,
           p.name AS project_name, p.status AS project_status,
           c.id AS creator_id, c.display_name AS creator_name
      FROM next_actions na
      JOIN opportunities op ON op.id = na.opportunity_id
      JOIN projects p ON p.id = op.project_id
      JOIN creators c ON c.id = op.creator_id
     WHERE na.status = 'todo'`;
  if (opts.projectId) {
    sql += " AND op.project_id = ?";
    params.push(opts.projectId);
  }
  sql += " ORDER BY na.due_at IS NULL, na.due_at, na.rowid";

  const rows = db.prepare(sql).all(...params) as {
    action_id: string;
    text: string;
    due_at: string | null;
    opportunity_id: string;
    project_id: string;
    communication_status: CommunicationStatus;
    project_name: string;
    project_status: string;
    creator_id: string;
    creator_name: string;
  }[];

  const items: WorkbenchActionItem[] = rows.map((r) => ({
    actionId: r.action_id,
    opportunityId: r.opportunity_id,
    projectId: r.project_id,
    projectName: r.project_name,
    creatorId: r.creator_id,
    creatorName: r.creator_name,
    communicationStatus: r.communication_status,
    text: r.text,
    dueAt: r.due_at,
    bucket: bucketOf(r.due_at, today),
  }));

  const activeProjectRows = db
    .prepare(
      `SELECT p.id, p.name, p.client, p.deadline,
              (SELECT COUNT(*) FROM opportunities op WHERE op.project_id = p.id) AS opportunity_count,
              (SELECT COUNT(*) FROM next_actions na
                 JOIN opportunities op ON op.id = na.opportunity_id
                WHERE op.project_id = p.id AND na.status = 'todo') AS open_action_count
         FROM projects p
        WHERE p.status = 'active'
        ORDER BY p.rowid`,
    )
    .all() as {
      id: string;
      name: string;
      client: string | null;
      deadline: string | null;
      opportunity_count: number;
      open_action_count: number;
    }[];

  return {
    overdue: items.filter((i) => i.bucket === "overdue"),
    today: items.filter((i) => i.bucket === "today"),
    unscheduled: items.filter((i) => i.bucket === "unscheduled"),
    upcoming: items.filter((i) => i.bucket === "upcoming"),
    activeProjects: activeProjectRows.map((p) => ({
      projectId: p.id,
      name: p.name,
      client: p.client,
      deadline: p.deadline,
      opportunityCount: p.opportunity_count,
      openActionCount: p.open_action_count,
    })),
  };
}
