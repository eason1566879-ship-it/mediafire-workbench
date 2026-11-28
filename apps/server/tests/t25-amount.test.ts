/*
 * T-25 固定金额回归（母文档 T-25 / Q-02 / Q-03 / T-13 / T-18）。
 * 精确断言整数分：480000/600000、260000/320000；包价只计一次；撤销归零；历史保留；旧批准不被新条件偷用。
 */

import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDatabase, runMigrations } from "../src/db/connection.js";
import { createCreator } from "../src/services/creator-service.js";
import { createProject } from "../src/services/project-service.js";
import { addToProject, addDeliverable } from "../src/services/opportunity-service.js";
import { saveRevision } from "../src/services/quote-service.js";
import {
  confirm,
  revokeConfirmation,
  currentValidSummary,
  getConfirmation,
} from "../src/services/confirmation-service.js";
import { createDraftBatch, lockBatch, getBatch } from "../src/services/submission-service.js";
import { ErrorCode } from "../src/domain/errors.js";

function freshTestDb() {
  const dir = mkdtempSync(path.join(tmpdir(), "cd-test-"));
  const file = path.join(dir, "test.sqlite");
  const db = openDatabase(file);
  runMigrations(db);
  return {
    db,
    cleanup: () => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** 断言调用抛出指定错误码（替代 chai 不存在的 toThrowErrorMatchingObject）。 */
function expectErrorCode(fn: () => unknown, code: ErrorCode) {
  try {
    fn();
    throw new Error("期望抛错但未抛出");
  } catch (e) {
    expect((e as { code?: string }).code).toBe(code);
  }
}

/** 构造 T-25 基线：达人A 两账号、项目、空机会。 */
function setupOp(db: ReturnType<freshTestDb>["db"]) {
  const creator = createCreator(db, {
    displayName: "达人A",
    accounts: [
      { platform: "xiaohongshu", platformUserId: "xhs_d1", nickname: "A图文", followers: 100000, followersObservedAt: "2026-10-01" },
      { platform: "douyin", platformUserId: "dy_d2", nickname: "A视频", followers: 200000, followersObservedAt: "2026-10-01" },
    ],
  });
  const project = createProject(db, { name: "T-25 项目" });
  const [{ opportunity: op }] = addToProject(db, { projectId: project.id, creatorIds: [creator.id] });
  const d1 = addDeliverable(db, op.id, { accountId: creator.accounts[0].id, contentType: "image_text", quantity: 2, intendedSchedule: "11月25日前", conditions: "冬季水润" });
  const d2 = addDeliverable(db, op.id, { accountId: creator.accounts[1].id, contentType: "video", quantity: 1, intendedSchedule: "11月下旬", conditions: "视频" });
  return { op, d1, d2, creator, project };
}

describe("T-25 固定金额案例", () => {
  it("两项打包确认：达人=1、交付项=2、采购=480000、对客=600000，绝不是 960000/1200000", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const { op, d1, d2 } = setupOp(db);
      saveRevision(db, {
        opportunityId: op.id, providerName: "商务", pricingMode: "package",
        deliverableIds: [d1.id, d2.id], packageAmountCents: 500000,
        taxBasis: "inclusive", status: "expired", validUntil: "2026-10-13",
      });
      const q2 = saveRevision(db, {
        opportunityId: op.id, providerName: "商务", pricingMode: "package",
        deliverableIds: [d1.id, d2.id], packageAmountCents: 480000,
        taxBasis: "inclusive", validUntil: "2026-10-25",
      });
      const summary = confirm(db, {
        opportunityId: op.id, deliverableIds: [d1.id, d2.id], selectedQuoteId: q2.id,
        clientPriceCents: 600000, clientBasis: "客户通过", creatorBasis: "达人确认",
      });
      expect(summary.creatorCount).toBe(1);
      expect(summary.deliverableCount).toBe(2);
      expect(summary.purchaseTotalCents).toBe(480000);
      expect(summary.clientTotalCents).toBe(600000);
      // 包价绝不能被复制到每个交付项累加
      expect(summary.purchaseTotalCents).not.toBe(960000);
      expect(summary.clientTotalCents).not.toBe(1200000);
    } finally {
      cleanup();
    }
  });

  it("客户仅过 D1：q2 整包不能直接确认单项；另记 D1 单项新报价 260000/320000 后只确认 D1", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const { op, d1, d2 } = setupOp(db);
      saveRevision(db, {
        opportunityId: op.id, providerName: "商务", pricingMode: "package",
        deliverableIds: [d1.id, d2.id], packageAmountCents: 500000,
        taxBasis: "inclusive", status: "expired",
      });
      const q2 = saveRevision(db, {
        opportunityId: op.id, providerName: "商务", pricingMode: "package",
        deliverableIds: [d1.id, d2.id], packageAmountCents: 480000,
        taxBasis: "inclusive", validUntil: "2026-10-25",
      });

      // 直接拿整包价只确认 D1 → 非法确认，拒绝
      expectErrorCode(() =>
        confirm(db, {
          opportunityId: op.id, deliverableIds: [d1.id], selectedQuoteId: q2.id,
          clientPriceCents: 320000, clientBasis: "客户过D1", creatorBasis: "达人确认",
        }),
        ErrorCode.ILLEGAL_CONFIRM,
      );

      // 另记 D1 单项新报价：2 条 × 130000 = 260000
      const q3 = saveRevision(db, {
        opportunityId: op.id, providerName: "商务", pricingMode: "itemized",
        deliverableIds: [d1.id],
        lines: [{ deliverableId: d1.id, quantity: 2, unitPriceCents: 130000 }],
        taxBasis: "inclusive", validUntil: "2026-10-25",
      });
      const summary = confirm(db, {
        opportunityId: op.id, deliverableIds: [d1.id], selectedQuoteId: q3.id,
        clientPriceCents: 320000, clientBasis: "客户过D1", creatorBasis: "达人确认",
      });
      expect(summary.creatorCount).toBe(1);
      expect(summary.deliverableCount).toBe(1);
      expect(summary.purchaseTotalCents).toBe(260000);
      expect(summary.clientTotalCents).toBe(320000);
    } finally {
      cleanup();
    }
  });

  it("撤销单项确认后当前有效合计归零，历史确认记录仍在", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const { op, d1 } = setupOp(db);
      const q3 = saveRevision(db, {
        opportunityId: op.id, providerName: "商务", pricingMode: "itemized",
        deliverableIds: [d1.id], lines: [{ deliverableId: d1.id, quantity: 2, unitPriceCents: 130000 }],
        taxBasis: "inclusive",
      });
      const s = confirm(db, {
        opportunityId: op.id, deliverableIds: [d1.id], selectedQuoteId: q3.id,
        clientPriceCents: 320000, clientBasis: "b", creatorBasis: "c",
      });
      const before = currentValidSummary(db, op.id);
      expect(before.deliverableCount).toBe(1);
      expect(before.purchaseTotalCents).toBe(260000);

      revokeConfirmation(db, s.confirmationId, "测试撤销");
      const after = currentValidSummary(db, op.id);
      expect(after.creatorCount).toBe(0);
      expect(after.deliverableCount).toBe(0);
      expect(after.purchaseTotalCents).toBe(0);
      expect(after.clientTotalCents).toBeNull();
      // 历史保留：撤销记录仍可查
      const revoked = getConfirmation(db, s.confirmationId)!;
      expect(revoked.status).toBe("revoked");
    } finally {
      cleanup();
    }
  });

  it("旧批准不得被新条件偷用：过期报价不可选；包价不可拆单项确认", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const { op, d1, d2 } = setupOp(db);
      const expired = saveRevision(db, {
        opportunityId: op.id, providerName: "商务", pricingMode: "package",
        deliverableIds: [d1.id, d2.id], packageAmountCents: 500000,
        taxBasis: "inclusive", status: "expired",
      });
      // 选过期报价确认 → 非法确认
      expectErrorCode(() =>
        confirm(db, {
          opportunityId: op.id, deliverableIds: [d1.id, d2.id], selectedQuoteId: expired.id,
          clientPriceCents: 600000, clientBasis: "b", creatorBasis: "c",
        }),
        ErrorCode.ILLEGAL_CONFIRM,
      );

      const q2 = saveRevision(db, {
        opportunityId: op.id, providerName: "商务", pricingMode: "package",
        deliverableIds: [d1.id, d2.id], packageAmountCents: 480000,
        taxBasis: "inclusive",
      });
      // 包价拆单项 → 非法确认
      expectErrorCode(() =>
        confirm(db, {
          opportunityId: op.id, deliverableIds: [d1.id], selectedQuoteId: q2.id,
          clientPriceCents: 320000, clientBasis: "b", creatorBasis: "c",
        }),
        ErrorCode.ILLEGAL_CONFIRM,
      );
    } finally {
      cleanup();
    }
  });

  it("旧包价提报锁定快照仍为 600000，不随新单项报价变成 320000", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const { op, d1, d2, project } = setupOp(db);
      // 先锁定旧包价提报（对客 600000）
      const draft = createDraftBatch(db, {
        projectId: project.id,
        items: [{ opportunityId: op.id, deliverableIds: [d1.id, d2.id], clientPriceCents: 600000 }],
      });
      lockBatch(db, draft.id);
      const lockedBatch = getBatch(db, draft.id)!;
      expect(lockedBatch.items[0].snapshot?.clientPriceCents).toBe(600000);

      // 之后另记单项 q3 并只确认 D1（260000/320000）
      const q3 = saveRevision(db, {
        opportunityId: op.id, providerName: "商务", pricingMode: "itemized",
        deliverableIds: [d1.id], lines: [{ deliverableId: d1.id, quantity: 2, unitPriceCents: 130000 }],
        taxBasis: "inclusive",
      });
      confirm(db, {
        opportunityId: op.id, deliverableIds: [d1.id], selectedQuoteId: q3.id,
        clientPriceCents: 320000, clientBasis: "b", creatorBasis: "c",
      });

      // 旧提报快照不得漂移
      const oldBatch = getBatch(db, draft.id)!;
      expect(oldBatch.items[0].snapshot?.clientPriceCents).toBe(600000);
      expect(oldBatch.items[0].clientPriceCents).toBe(600000);
    } finally {
      cleanup();
    }
  });
});
