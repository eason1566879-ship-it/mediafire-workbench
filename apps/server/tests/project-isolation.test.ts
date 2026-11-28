/*
 * T-09 项目隔离（S-02/M-04）：同一达人加入两个项目，沟通/报价/反馈/动作各自归属，
 * 切换项目写入互不污染；归档只挡写入，不抹历史。
 */

import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDatabase, runMigrations } from "../src/db/connection.js";
import { createCreator } from "../src/services/creator-service.js";
import { createProject } from "../src/services/project-service.js";
import {
  addToProject,
  addDeliverable,
  setCommunicationStatus,
  getOpportunity,
} from "../src/services/opportunity-service.js";
import { recordInteraction, listInteractionsByOpportunity } from "../src/services/interaction-service.js";
import { setNextAction, listActions, completeAction } from "../src/services/action-service.js";
import { saveRevision, listQuotes } from "../src/services/quote-service.js";

function freshTestDb() {
  const dir = mkdtempSync(path.join(tmpdir(), "cd-iso-"));
  const file = path.join(dir, "test.sqlite");
  const db = openDatabase(file);
  runMigrations(db);
  return { db, cleanup: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

describe("T-09 项目隔离", () => {
  it("同一达人两项目：沟通/报价/动作各归各的机会，切换写入不串", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const creator = createCreator(db, { displayName: "隔离达人" });
      const p1 = createProject(db, { name: "项目甲" });
      const p2 = createProject(db, { name: "项目乙" });

      const [r1] = addToProject(db, { projectId: p1.id, creatorIds: [creator.id] });
      const [r2] = addToProject(db, { projectId: p2.id, creatorIds: [creator.id] });
      expect(r1.opportunity.id).not.toBe(r2.opportunity.id);
      expect(r1.opportunity.projectId).toBe(p1.id);
      expect(r2.opportunity.projectId).toBe(p2.id);

      // 项目甲：沟通记录 + 动作 + 报价
      recordInteraction(db, {
        creatorId: creator.id,
        opportunityId: r1.opportunity.id,
        channel: "微信",
        summary: "甲：已发资料待回复",
      });
      setNextAction(db, { opportunityId: r1.opportunity.id, text: "甲：周三再跟一次", dueAt: "2026-10-21" });
      const d1 = addDeliverable(db, r1.opportunity.id, {
        accountId: creator.accounts[0]?.id ?? null,
        contentType: "image_text",
        quantity: 1,
      });
      saveRevision(db, {
        opportunityId: r1.opportunity.id,
        providerName: "甲品牌市场",
        pricingMode: "itemized",
        deliverableIds: [d1.id],
        lines: [{ deliverableId: d1.id, quantity: 1, unitPriceCents: 200000 }],
        taxBasis: "inclusive",
        status: "valid",
      });

      // 项目乙：另一套沟通 + 动作 + 报价
      recordInteraction(db, {
        creatorId: creator.id,
        opportunityId: r2.opportunity.id,
        channel: "邮件",
        summary: "乙：对方要对比方案",
      });
      setNextAction(db, { opportunityId: r2.opportunity.id, text: "乙：发对比报价", dueAt: "2026-10-22" });
      const d2 = addDeliverable(db, r2.opportunity.id, {
        accountId: creator.accounts[0]?.id ?? null,
        contentType: "video",
        quantity: 2,
      });
      saveRevision(db, {
        opportunityId: r2.opportunity.id,
        providerName: "乙品牌采购",
        pricingMode: "itemized",
        deliverableIds: [d2.id],
        lines: [{ deliverableId: d2.id, quantity: 2, unitPriceCents: 300000 }],
        taxBasis: "inclusive",
        status: "valid",
      });
      setCommunicationStatus(db, r2.opportunity.id, "awaiting_reply");

      // 归属断言：甲机会的沟通、动作、报价
      const int1 = listInteractionsByOpportunity(db, r1.opportunity.id);
      expect(int1).toHaveLength(1);
      expect(int1[0].summary).toContain("甲");
      expect(listInteractionsByOpportunity(db, r2.opportunity.id)[0].summary).toContain("乙");

      const a1 = listActions(db, r1.opportunity.id).filter((a) => a.status === "todo");
      const a2 = listActions(db, r2.opportunity.id).filter((a) => a.status === "todo");
      expect(a1).toHaveLength(1);
      expect(a2).toHaveLength(1);
      expect(a1[0].text).toContain("甲");
      expect(a2[0].text).toContain("乙");

      const q1 = listQuotes(db, r1.opportunity.id);
      const q2 = listQuotes(db, r2.opportunity.id);
      expect(q1).toHaveLength(1);
      expect(q2).toHaveLength(1);
      expect(q1[0].opportunityId).toBe(r1.opportunity.id);
      expect(q2[0].opportunityId).toBe(r2.opportunity.id);
      expect(q1[0].deliverableIds).toEqual([d1.id]);
      expect(q2[0].deliverableIds).toEqual([d2.id]);

      // 完成甲动作并顺手设下一个，不影响乙的待办
      const { nextAction } = completeAction(db, a1[0].id, {
        opportunityId: r1.opportunity.id,
        text: "甲：确认档期",
      });
      expect(nextAction?.opportunityId).toBe(r1.opportunity.id);
      expect(listActions(db, r2.opportunity.id).filter((a) => a.status === "todo")).toHaveLength(1);

      // 乙状态独立
      expect(getOpportunity(db, r2.opportunity.id)!.communicationStatus).toBe("awaiting_reply");
      expect(getOpportunity(db, r1.opportunity.id)!.communicationStatus).toBe("to_contact");
    } finally {
      cleanup();
    }
  });
});
