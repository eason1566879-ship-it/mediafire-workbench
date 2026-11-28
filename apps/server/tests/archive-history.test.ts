/*
 * T-19 归档与历史（S-02/H-03）：
 * - 归档只读：写入拒绝（STATE_CONFLICT），可恢复；
 * - 跨项目沟通历史可查，归档不抹历史；
 * - 已合作确认是“确认事实”，不被写成执行完成，归档后仍可只读查到。
 */

import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDatabase, runMigrations } from "../src/db/connection.js";
import { createCreator } from "../src/services/creator-service.js";
import { createProject } from "../src/services/project-service.js";
import { addToProject, addDeliverable } from "../src/services/opportunity-service.js";
import { recordInteraction, listInteractionsByCreator } from "../src/services/interaction-service.js";
import { setNextAction } from "../src/services/action-service.js";
import { saveRevision } from "../src/services/quote-service.js";
import { confirm, currentValidSummary, listConfirmations } from "../src/services/confirmation-service.js";
import {
  archiveProject,
  restoreProject,
  updateProject,
  closeOpportunity,
  previewArchive,
} from "../src/services/opportunity-lifecycle-service.js";
import { ErrorCode } from "../src/domain/errors.js";

function freshTestDb() {
  const dir = mkdtempSync(path.join(tmpdir(), "cd-arc-"));
  const file = path.join(dir, "test.sqlite");
  const db = openDatabase(file);
  runMigrations(db);
  return { db, cleanup: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

describe("T-19 归档与历史", () => {
  it("归档后写入拒绝、可恢复；历史与确认保留，不写成执行完成", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const creator = createCreator(db, { displayName: "归档达人" });
      const project = createProject(db, { name: "待归档项目" });
      const other = createProject(db, { name: "另一项目" });
      const [{ opportunity: opp }] = addToProject(db, { projectId: project.id, creatorIds: [creator.id] });
      const [{ opportunity: oppOther }] = addToProject(db, { projectId: other.id, creatorIds: [creator.id] });

      const d = addDeliverable(db, opp.id, {
        accountId: creator.accounts[0]?.id ?? null,
        contentType: "video",
        quantity: 1,
      });
      recordInteraction(db, { creatorId: creator.id, opportunityId: opp.id, channel: "微信", summary: "归档前沟通" });
      recordInteraction(db, { creatorId: creator.id, opportunityId: oppOther.id, channel: "电话", summary: "另一项目沟通" });
      setNextAction(db, { opportunityId: opp.id, text: "归档前未完成动作", dueAt: "2026-10-30" });

      // 先记一份有效报价并完成合作确认（确认≠执行完成）
      const quote = saveRevision(db, {
        opportunityId: opp.id,
        providerName: "归档达人商务",
        pricingMode: "itemized",
        deliverableIds: [d.id],
        lines: [{ deliverableId: d.id, quantity: 1, unitPriceCents: 500000 }],
        taxBasis: "inclusive",
        status: "valid",
      });
      const cf = confirm(db, {
        opportunityId: opp.id,
        selectedQuoteId: quote.id,
        deliverableIds: [d.id],
        clientPriceCents: 600000,
        clientBasis: "客户微信确认",
        creatorBasis: "达人本人确认",
      });
      expect(cf.deliverableCount).toBe(1);

      // 归档前预检列出未完成动作
      const preview = previewArchive(db, project.id);
      expect(preview.openActions).toHaveLength(1);
      expect(preview.validConfirmationCount).toBe(1);

      const archived = archiveProject(db, project.id);
      expect(archived.status).toBe("archived");

      // 归档只读：各类写入拒绝
      expect(() => addToProject(db, { projectId: project.id, creatorIds: [creator.id] })).toThrowError(
        expect.objectContaining({ code: ErrorCode.STATE_CONFLICT }),
      );
      expect(() => updateProject(db, project.id, { brief: "改写" })).toThrowError(
        expect.objectContaining({ code: ErrorCode.STATE_CONFLICT }),
      );
      expect(() => closeOpportunity(db, opp.id, "想关闭")).toThrowError(
        expect.objectContaining({ code: ErrorCode.STATE_CONFLICT }),
      );

      // 历史不抹：跨项目沟通记录仍可查
      const history = listInteractionsByCreator(db, creator.id);
      expect(history).toHaveLength(2);

      // 确认保留为 confirmed，不是“执行完成”，归档后仍只读可见
      const confs = listConfirmations(db, opp.id);
      expect(confs).toHaveLength(1);
      expect(confs[0].status).toBe("confirmed");
      expect(currentValidSummary(db, opp.id).deliverableCount).toBe(1);

      // 恢复后写入恢复
      const restored = restoreProject(db, project.id);
      expect(restored.status).toBe("active");
      expect(() => updateProject(db, project.id, { brief: "恢复后补充" })).not.toThrow();
    } finally {
      cleanup();
    }
  });
});
