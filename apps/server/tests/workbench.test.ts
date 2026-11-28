/*
 * 工作台聚合（S-03/UX-01）：今天/逾期/待安排分组，可按项目筛选；
 * 进行中项目简要列表；逾期为计算标记，无日期=待安排。
 */

import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDatabase, runMigrations } from "../src/db/connection.js";
import { createCreator } from "../src/services/creator-service.js";
import { createProject } from "../src/services/project-service.js";
import { addToProject } from "../src/services/opportunity-service.js";
import { setNextAction } from "../src/services/action-service.js";
import { getWorkbench, getProjectOverview } from "../src/services/workbench-service.js";

function freshTestDb() {
  const dir = mkdtempSync(path.join(tmpdir(), "cd-wb-"));
  const file = path.join(dir, "test.sqlite");
  const db = openDatabase(file);
  runMigrations(db);
  return { db, cleanup: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

describe("工作台聚合", () => {
  it("逾期/今天/待安排分桶正确，可按项目筛选", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const today = "2026-10-19";
      const c1 = createCreator(db, { displayName: "达人甲" });
      const c2 = createCreator(db, { displayName: "达人乙" });
      const c3 = createCreator(db, { displayName: "达人丙" });
      const pA = createProject(db, { name: "项目 A" });
      const pB = createProject(db, { name: "项目 B" });

      const [oA1] = addToProject(db, { projectId: pA.id, creatorIds: [c1.id] });
      const [oA2] = addToProject(db, { projectId: pA.id, creatorIds: [c2.id] });
      const [oB1] = addToProject(db, { projectId: pB.id, creatorIds: [c3.id] });

      const overdue = setNextAction(db, { opportunityId: oA1.opportunity.id, text: "A 逾期跟进", dueAt: "2026-10-10" });
      const todayA = setNextAction(db, { opportunityId: oA2.opportunity.id, text: "A 今天联系", dueAt: today });
      const unscheduledB = setNextAction(db, { opportunityId: oB1.opportunity.id, text: "B 待安排" });

      const all = getWorkbench(db, { today });
      expect(all.overdue.map((i) => i.actionId)).toContain(overdue.id);
      expect(all.today.map((i) => i.actionId)).toContain(todayA.id);
      expect(all.unscheduled.map((i) => i.actionId)).toContain(unscheduledB.id);
      expect(all.upcoming).toHaveLength(0);

      const filtered = getWorkbench(db, { today, projectId: pB.id });
      expect(filtered.overdue).toHaveLength(0);
      expect(filtered.today).toHaveLength(0);
      expect(filtered.unscheduled.map((i) => i.actionId)).toEqual([unscheduledB.id]);

      // 进行中项目简表
      const pAProjects = all.activeProjects.find((p) => p.projectId === pA.id);
      expect(pAProjects?.openActionCount).toBe(2);
      expect(pAProjects?.opportunityCount).toBe(2);
    } finally {
      cleanup();
    }
  });

  it("项目概览头部计数与确认摘要（未交付项=未确认）", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const creator = createCreator(db, { displayName: "概览达人" });
      const project = createProject(db, { name: "概览项目" });
      const [{ opportunity: opp }] = addToProject(db, { projectId: project.id, creatorIds: [creator.id] });
      setNextAction(db, { opportunityId: opp.id, text: "概览待办" });

      const overview = getProjectOverview(db, project.id);
      expect(overview.counts.candidate).toBe(1);
      expect(overview.counts.followUp).toBe(1);
      expect(overview.opportunities[0].confirmationSummary).toBe("unconfirmed");
    } finally {
      cleanup();
    }
  });
});
