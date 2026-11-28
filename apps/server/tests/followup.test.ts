/*
 * T-11 沟通记录与下一步（S-01/S-03）：
 * - 只记摘要、默认当天；一机会最多一条未完成主动作；
 * - 完成可顺手设下一个；改期保留原动作行；重复设置拒绝；
 * - 逾期为计算标记（dueAt < 今天），无日期=待安排。
 */

import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDatabase, runMigrations } from "../src/db/connection.js";
import { createCreator } from "../src/services/creator-service.js";
import { createProject } from "../src/services/project-service.js";
import { addToProject } from "../src/services/opportunity-service.js";
import { recordInteraction, listInteractionsByOpportunity } from "../src/services/interaction-service.js";
import {
  setNextAction,
  listActions,
  completeAction,
  getOpenAction,
} from "../src/services/action-service.js";
import {
  rescheduleAction,
  closeOpportunity,
  reopenOpportunity,
} from "../src/services/opportunity-lifecycle-service.js";
import { getWorkbench } from "../src/services/workbench-service.js";

function freshTestDb() {
  const dir = mkdtempSync(path.join(tmpdir(), "cd-fu-"));
  const file = path.join(dir, "test.sqlite");
  const db = openDatabase(file);
  runMigrations(db);
  return { db, cleanup: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

describe("T-11 沟通记录与下一步", () => {
  it("记摘要+设下一步；完成顺手设下一个；不重复创建动作", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const creator = createCreator(db, { displayName: "跟进达人" });
      const project = createProject(db, { name: "跟进项目" });
      const [{ opportunity: opp }] = addToProject(db, { projectId: project.id, creatorIds: [creator.id] });

      const rec = recordInteraction(db, {
        creatorId: creator.id,
        opportunityId: opp.id,
        channel: "微信",
        summary: "已发合作简介，等对方看方案",
      });
      expect(rec.summary).toBe("已发合作简介，等对方看方案");
      expect(rec.time).toBeTruthy();

      const action = setNextAction(db, {
        opportunityId: opp.id,
        text: "周五前电话确认档期",
        dueAt: "2026-10-23",
      });

      // 已有未完成动作时再设 → 拒绝，不双开
      expect(() =>
        setNextAction(db, { opportunityId: opp.id, text: "另一个待办" }),
      ).toThrow(/已有一条未完成主动作/);

      const { completed, nextAction } = completeAction(db, action.id, {
        opportunityId: opp.id,
        text: "发送正式报价单",
        dueAt: "2026-10-25",
      });
      expect(completed.status).toBe("done");
      expect(nextAction).not.toBeNull();
      expect(nextAction!.status).toBe("todo");
      expect(nextAction!.opportunityId).toBe(opp.id);

      // 历史保留：完成动作仍在列表，当前只有一条未完成
      const all = listActions(db, opp.id);
      expect(all).toHaveLength(2);
      expect(getOpenAction(db, opp.id)!.id).toBe(nextAction!.id);

      const ints = listInteractionsByOpportunity(db, opp.id);
      expect(ints).toHaveLength(1);
    } finally {
      cleanup();
    }
  });

  it("改期保留原动作行与文本；逾期/待安排由工作台计算", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const c1 = createCreator(db, { displayName: "改期达人" });
      const c2 = createCreator(db, { displayName: "待约达人" });
      const project = createProject(db, { name: "改期项目" });
      const [{ opportunity: opp1 }] = addToProject(db, { projectId: project.id, creatorIds: [c1.id] });
      const [{ opportunity: opp2 }] = addToProject(db, { projectId: project.id, creatorIds: [c2.id] });

      const overdue = setNextAction(db, { opportunityId: opp1.id, text: "昨日该联系", dueAt: "2026-10-18" });
      const unscheduled = setNextAction(db, { opportunityId: opp2.id, text: "后续再约" });
      expect(unscheduled.dueAt).toBeNull();

      // 改期：同一条动作，仅更新到期日/文本，不新建
      const rescheduled = rescheduleAction(db, overdue.id, { dueAt: "2026-10-26" });
      expect(rescheduled.id).toBe(overdue.id);
      expect(rescheduled.dueAt).toBe("2026-10-26");
      expect(rescheduled.status).toBe("todo");
      expect(listActions(db, opp1.id).filter((a) => a.status === "todo")).toHaveLength(1);

      const wb = getWorkbench(db, { today: "2026-10-19" });
      const buckets = new Map(wb.overdue.concat(wb.today, wb.unscheduled, wb.upcoming).map((i) => [i.actionId, i.bucket]));
      expect(buckets.get(overdue.id)).toBe("upcoming"); // 改到 10-26
      expect(buckets.get(unscheduled.id)).toBe("unscheduled");
      expect(wb.overdue.find((i) => i.actionId === overdue.id)).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  it("关闭原因必填；重开复用同一机会", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const creator = createCreator(db, { displayName: "关闭达人" });
      const project = createProject(db, { name: "关闭项目" });
      const [{ opportunity: opp }] = addToProject(db, { projectId: project.id, creatorIds: [creator.id] });

      expect(() => closeOpportunity(db, opp.id, "  ")).toThrow(/关闭原因必填/);
      const closed = closeOpportunity(db, opp.id, "档期冲突，先搁置");
      expect(closed.opportunity.communicationStatus).toBe("closed");

      const reopened = reopenOpportunity(db, opp.id, "to_contact", "重新联系");
      expect(reopened.id).toBe(opp.id);
      expect(reopened.communicationStatus).toBe("to_contact");
      // 关闭/重开记录都留在沟通历史
      const ints = listInteractionsByOpportunity(db, opp.id);
      expect(ints.some((i) => i.summary.includes("关闭原因"))).toBe(true);
      expect(ints.some((i) => i.channel === "重开")).toBe(true);
    } finally {
      cleanup();
    }
  });
});
