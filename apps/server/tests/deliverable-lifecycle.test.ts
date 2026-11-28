/*
 * 交付项生命周期（S-01/A-05/M-04）：
 * - 草稿可编辑/删除，数量为正整数（数量≠达人数）；
 * - 已确认项必须先撤销确认才能取消；
 * - 已锁定/已提报批次引用的交付项不可改删（快照走新轮次）。
 */

import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDatabase, runMigrations } from "../src/db/connection.js";
import { createCreator } from "../src/services/creator-service.js";
import { createProject } from "../src/services/project-service.js";
import { addToProject, addDeliverable, listDeliverables } from "../src/services/opportunity-service.js";
import { saveRevision } from "../src/services/quote-service.js";
import { confirm, revokeConfirmation, listConfirmations } from "../src/services/confirmation-service.js";
import { createDraftBatch, lockBatch } from "../src/services/submission-service.js";
import { updateDeliverable, deleteDeliverable } from "../src/services/deliverable-service.js";
import { ErrorCode } from "../src/domain/errors.js";

function freshTestDb() {
  const dir = mkdtempSync(path.join(tmpdir(), "cd-del-"));
  const file = path.join(dir, "test.sqlite");
  const db = openDatabase(file);
  runMigrations(db);
  return { db, cleanup: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

describe("交付项草稿生命周期", () => {
  it("草稿可编辑（数量正整数校验）、可删除", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const creator = createCreator(db, { displayName: "草稿达人" });
      const project = createProject(db, { name: "草稿项目" });
      const [{ opportunity: opp }] = addToProject(db, { projectId: project.id, creatorIds: [creator.id] });
      const d = addDeliverable(db, opp.id, { contentType: "image_text", quantity: 1 });

      const updated = updateDeliverable(db, d.id, { quantity: 3, intendedSchedule: "2026-11-01", conditions: "竖图优先" });
      expect(updated.quantity).toBe(3);
      expect(updated.conditions).toBe("竖图优先");

      for (const bad of [0, -2, 1.5]) {
        expect(() => updateDeliverable(db, d.id, { quantity: bad })).toThrowError(
          expect.objectContaining({ code: ErrorCode.VALIDATION_ERROR }),
        );
      }

      deleteDeliverable(db, d.id);
      expect(listDeliverables(db, opp.id)).toHaveLength(0);
    } finally {
      cleanup();
    }
  });

  it("已确认项先撤销确认才能取消；撤销后可删", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const creator = createCreator(db, { displayName: "确认达人" });
      const project = createProject(db, { name: "确认项目" });
      const [{ opportunity: opp }] = addToProject(db, { projectId: project.id, creatorIds: [creator.id] });
      const d = addDeliverable(db, opp.id, { contentType: "video", quantity: 1 });

      const quote = saveRevision(db, {
        opportunityId: opp.id,
        providerName: "商务",
        pricingMode: "itemized",
        deliverableIds: [d.id],
        lines: [{ deliverableId: d.id, quantity: 1, unitPriceCents: 800000 }],
        taxBasis: "inclusive",
        status: "valid",
      });
      const cf = confirm(db, {
        opportunityId: opp.id,
        selectedQuoteId: quote.id,
        deliverableIds: [d.id],
        clientPriceCents: 900000,
        clientBasis: "邮件确认",
        creatorBasis: "微信确认",
      });

      // 未撤销直接取消 → 非法确认
      expect(() => deleteDeliverable(db, d.id)).toThrowError(
        expect.objectContaining({ code: ErrorCode.ILLEGAL_CONFIRM }),
      );
      expect(() => updateDeliverable(db, d.id, { quantity: 5 })).toThrowError(
        expect.objectContaining({ code: ErrorCode.ILLEGAL_CONFIRM }),
      );

      revokeConfirmation(db, cf.confirmationId, "条件变化，撤销");
      expect(listConfirmations(db, opp.id)[0].status).toBe("revoked");

      // 撤销后草稿可取消
      expect(() => deleteDeliverable(db, d.id)).not.toThrow();
      expect(listDeliverables(db, opp.id)).toHaveLength(0);
    } finally {
      cleanup();
    }
  });

  it("进入锁定提报批次的交付项不可改删（快照锁定）", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const creator = createCreator(db, { displayName: "批次达人" });
      const project = createProject(db, { name: "批次项目" });
      const [{ opportunity: opp }] = addToProject(db, { projectId: project.id, creatorIds: [creator.id] });
      const d = addDeliverable(db, opp.id, { contentType: "live", quantity: 1 });

      const draft = createDraftBatch(db, {
        projectId: project.id,
        items: [{ opportunityId: opp.id, deliverableIds: [d.id], clientPriceCents: 400000 }],
      });
      lockBatch(db, draft.id);

      expect(() => updateDeliverable(db, d.id, { quantity: 2 })).toThrowError(
        expect.objectContaining({ code: ErrorCode.SNAPSHOT_LOCKED }),
      );
      expect(() => deleteDeliverable(db, d.id)).toThrowError(
        expect.objectContaining({ code: ErrorCode.SNAPSHOT_LOCKED }),
      );
    } finally {
      cleanup();
    }
  });
});
