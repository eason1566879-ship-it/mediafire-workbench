/*
 * M5 · T-12 多轮单项报价 + Q-01/Q-02/Q-03 计价规则 + 报价生命周期。
 * - 多轮报价非覆盖：旧轮仍在、显式选定轮次、不自动用最新；
 * - 一轮一种计价；包价只计一次；负数拒绝；明确 0 与未知分开；
 * - 税口径 unknown 只能草稿，不能标正式有效；
 * - 撤回/过期状态机；被有效确认引用的报价禁止撤回。
 */

import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDatabase, runMigrations } from "../src/db/connection.js";
import { createCreator } from "../src/services/creator-service.js";
import { createProject } from "../src/services/project-service.js";
import { addToProject, addDeliverable } from "../src/services/opportunity-service.js";
import { saveRevision, listQuotes } from "../src/services/quote-service.js";
import { setQuoteStatus } from "../src/services/quote-lifecycle-service.js";
import { confirm, revokeConfirmation, currentValidSummary } from "../src/services/confirmation-service.js";
import { ErrorCode } from "../src/domain/errors.js";

function freshTestDb() {
  const dir = mkdtempSync(path.join(tmpdir(), "cd-m5q-"));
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

function expectErrorCode(fn: () => unknown, code: ErrorCode) {
  try {
    fn();
    throw new Error("期望抛错但未抛出");
  } catch (e) {
    expect((e as { code?: string }).code).toBe(code);
  }
}

function setup(db: ReturnType<freshTestDb>["db"]) {
  const creator = createCreator(db, {
    displayName: "达人甲",
    accounts: [
      { platform: "xiaohongshu", platformUserId: "xhs_a1", nickname: "甲图文", followers: 80000, followersObservedAt: "2026-10-01" },
      { platform: "douyin", platformUserId: "dy_a2", nickname: "甲视频", followers: 150000, followersObservedAt: "2026-10-01" },
    ],
  });
  const project = createProject(db, { name: "多轮报价项目" });
  const [{ opportunity: op }] = addToProject(db, { projectId: project.id, creatorIds: [creator.id] });
  const d1 = addDeliverable(db, op.id, { accountId: creator.accounts[0].id, contentType: "image_text", quantity: 1 });
  const d2 = addDeliverable(db, op.id, { accountId: creator.accounts[1].id, contentType: "video", quantity: 1 });
  return { op, d1, d2, creator, project };
}

describe("T-12 多轮单项报价：非覆盖、显式选旧轮", () => {
  it("两轮报价都保留，revision_no 递增；显式选旧轮确认，最新轮不自动覆盖", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const { op, d1 } = setup(db);
      const q1 = saveRevision(db, {
        opportunityId: op.id, providerName: "商务王", pricingMode: "itemized",
        deliverableIds: [d1.id], lines: [{ deliverableId: d1.id, quantity: 1, unitPriceCents: 300000 }],
        taxBasis: "inclusive",
      });
      const q2 = saveRevision(db, {
        opportunityId: op.id, providerName: "商务王", pricingMode: "itemized",
        deliverableIds: [d1.id], lines: [{ deliverableId: d1.id, quantity: 1, unitPriceCents: 280000 }],
        taxBasis: "inclusive",
      });

      const all = listQuotes(db, op.id);
      expect(all).toHaveLength(2);
      expect(all.map((q) => q.revisionNo)).toEqual([1, 2]);
      // 旧轮金额原样保留，未被新轮覆盖
      expect(all[0].lines[0].lineAmountCents).toBe(300000);
      expect(all[1].lines[0].lineAmountCents).toBe(280000);

      // 明确选定旧轮 q1 确认（不自动用最新 q2）
      const summary = confirm(db, {
        opportunityId: op.id, deliverableIds: [d1.id], selectedQuoteId: q1.id,
        clientPriceCents: 360000, clientBasis: "客户微信通过", creatorBasis: "达人微信确认",
      });
      expect(summary.purchaseTotalCents).toBe(300000);
      // q2 仍在库且未被采用
      expect(listQuotes(db, op.id).find((q) => q.id === q2.id)?.status).toBe("valid");
    } finally {
      cleanup();
    }
  });

  it("撤回后的报价不能再被选用确认", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const { op, d1 } = setup(db);
      const q = saveRevision(db, {
        opportunityId: op.id, providerName: "商务王", pricingMode: "itemized",
        deliverableIds: [d1.id], lines: [{ deliverableId: d1.id, quantity: 1, unitPriceCents: 300000 }],
        taxBasis: "inclusive",
      });
      setQuoteStatus(db, q.id, { status: "withdrawn" });
      expectErrorCode(() =>
        confirm(db, {
          opportunityId: op.id, deliverableIds: [d1.id], selectedQuoteId: q.id,
          clientPriceCents: 360000, clientBasis: "b", creatorBasis: "c",
        }),
        ErrorCode.ILLEGAL_CONFIRM,
      );
    } finally {
      cleanup();
    }
  });
});

describe("Q-02 计价边界：负数/明确0/税口径", () => {
  it("负单价与负包价均被拒绝（VALIDATION_ERROR）", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const { op, d1, d2 } = setup(db);
      expectErrorCode(() =>
        saveRevision(db, {
          opportunityId: op.id, providerName: "商务", pricingMode: "itemized",
          deliverableIds: [d1.id], lines: [{ deliverableId: d1.id, quantity: 1, unitPriceCents: -100 }],
          taxBasis: "inclusive",
        }),
        ErrorCode.VALIDATION_ERROR,
      );
      expectErrorCode(() =>
        saveRevision(db, {
          opportunityId: op.id, providerName: "商务", pricingMode: "package",
          deliverableIds: [d1.id, d2.id], packageAmountCents: -5000,
          taxBasis: "inclusive",
        }),
        ErrorCode.VALIDATION_ERROR,
      );
    } finally {
      cleanup();
    }
  });

  it("明确 0 元单价允许（置换）；税口径 unknown 只能存草稿，不能标 valid", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const { op, d1 } = setup(db);
      const zero = saveRevision(db, {
        opportunityId: op.id, providerName: "置换合作", pricingMode: "itemized",
        deliverableIds: [d1.id], lines: [{ deliverableId: d1.id, quantity: 1, unitPriceCents: 0 }],
        taxBasis: "inclusive", conditions: "0元置换，互推",
      });
      expect(zero.lines[0].lineAmountCents).toBe(0);

      expectErrorCode(() =>
        saveRevision(db, {
          opportunityId: op.id, providerName: "商务", pricingMode: "itemized",
          deliverableIds: [d1.id], lines: [{ deliverableId: d1.id, quantity: 1, unitPriceCents: 100000 }],
          taxBasis: "unknown", status: "valid",
        }),
        ErrorCode.ILLEGAL_CONFIRM,
      );
      // unknown 草稿允许保存
      const draft = saveRevision(db, {
        opportunityId: op.id, providerName: "商务", pricingMode: "itemized",
        deliverableIds: [d1.id], lines: [{ deliverableId: d1.id, quantity: 1, unitPriceCents: 100000 }],
        taxBasis: "unknown", status: "draft",
      });
      expect(draft.status).toBe("draft");
    } finally {
      cleanup();
    }
  });
});

describe("报价生命周期状态机", () => {
  it("有效报价可撤回；被有效确认引用时禁止撤回，撤销确认后才可撤回", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const { op, d1 } = setup(db);
      const q = saveRevision(db, {
        opportunityId: op.id, providerName: "商务", pricingMode: "itemized",
        deliverableIds: [d1.id], lines: [{ deliverableId: d1.id, quantity: 1, unitPriceCents: 300000 }],
        taxBasis: "inclusive",
      });
      const s = confirm(db, {
        opportunityId: op.id, deliverableIds: [d1.id], selectedQuoteId: q.id,
        clientPriceCents: 360000, clientBasis: "b", creatorBasis: "c",
      });
      // 已被有效确认引用 → 禁止撤回
      expectErrorCode(() => setQuoteStatus(db, q.id, { status: "withdrawn" }), ErrorCode.STATE_CONFLICT);
      // 撤销确认后可撤回
      revokeConfirmation(db, s.confirmationId, "价格谈崩，撤销");
      const withdrawn = setQuoteStatus(db, q.id, { status: "withdrawn" });
      expect(withdrawn.status).toBe("withdrawn");
      expect(currentValidSummary(db, op.id).purchaseTotalCents).toBe(0);
    } finally {
      cleanup();
    }
  });

  it("草稿不能标记过期；已撤回不可再变更", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const { op, d1 } = setup(db);
      const draft = saveRevision(db, {
        opportunityId: op.id, providerName: "商务", pricingMode: "itemized",
        deliverableIds: [d1.id], lines: [{ deliverableId: d1.id, quantity: 1, unitPriceCents: 100000 }],
        taxBasis: "unknown", status: "draft",
      });
      expectErrorCode(() => setQuoteStatus(db, draft.id, { status: "expired" }), ErrorCode.VALIDATION_ERROR);
      const w = setQuoteStatus(db, draft.id, { status: "withdrawn" });
      expect(w.status).toBe("withdrawn");
      expectErrorCode(() => setQuoteStatus(db, w.id, { status: "expired" }), ErrorCode.STATE_CONFLICT);
    } finally {
      cleanup();
    }
  });
});
