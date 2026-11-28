/*
 * M5 · T-15 提报快照不变性 + T-16 客户反馈（逐项/多批次/改价）+ 旧批复制新草稿。
 * - 锁定后改当前昵称/粉丝/新报价，原批快照内容与对客价不变；
 * - 复制新草稿：复制范围与对客价，不复制反馈/快照/已提报状态；
 * - 导出/复制不等于发送，必须手动标已提报；
 * - 同达人两交付项可分别通过/不通过；反馈归本批本条目，不跨批；
 * - 二次提报改价后，旧批准不被新条件沿用。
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
  createDraftBatch,
  lockBatch,
  markSubmitted,
  recordFeedback,
  getBatch,
} from "../src/services/submission-service.js";
import { cloneDraftBatch, listBatchesByProject } from "../src/services/batch-clone-service.js";
import { confirm } from "../src/services/confirmation-service.js";
import { ErrorCode } from "../src/domain/errors.js";

function freshTestDb() {
  const dir = mkdtempSync(path.join(tmpdir(), "cd-m5s-"));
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
    displayName: "反馈达人",
    accounts: [
      { platform: "xiaohongshu", platformUserId: "xhs_f1", nickname: "反馈图文号", followers: 100000, followersObservedAt: "2026-10-01" },
      { platform: "douyin", platformUserId: "dy_f2", nickname: "反馈视频号", followers: 200000, followersObservedAt: "2026-10-01" },
    ],
  });
  const project = createProject(db, { name: "反馈项目" });
  const [{ opportunity: op }] = addToProject(db, { projectId: project.id, creatorIds: [creator.id] });
  const d1 = addDeliverable(db, op.id, { accountId: creator.accounts[0].id, contentType: "image_text", quantity: 1 });
  const d2 = addDeliverable(db, op.id, { accountId: creator.accounts[1].id, contentType: "video", quantity: 1 });
  return { op, d1, d2, creator, project };
}

describe("T-15 提报快照：锁定后漂移当前资料，原批不变；复制新草稿", () => {
  it("改昵称/粉丝/新报价后，旧批快照不变；克隆出的新批为草稿且不带快照/反馈", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const { op, d1, d2, creator, project } = setup(db);
      const draft = createDraftBatch(db, {
        projectId: project.id,
        items: [{ opportunityId: op.id, deliverableIds: [d1.id, d2.id], clientPriceCents: 600000 }],
      });
      lockBatch(db, draft.id);

      // 漂移当前资料与价格
      db.prepare("UPDATE creators SET display_name = '改名后' WHERE id = ?").run(creator.id);
      db.prepare("UPDATE platform_accounts SET followers = 1 WHERE creator_id = ?").run(creator.id);
      saveRevision(db, {
        opportunityId: op.id, providerName: "商务", pricingMode: "package",
        deliverableIds: [d1.id, d2.id], packageAmountCents: 480000, taxBasis: "inclusive",
      });

      const old = getBatch(db, draft.id)!;
      expect(old.items[0].snapshot!.creatorDisplayName).toBe("反馈达人");
      expect(old.items[0].snapshot!.accountNicknames).toEqual(["反馈图文号", "反馈视频号"]);
      expect(old.items[0].snapshot!.clientPriceCents).toBe(600000);
      expect(old.status).toBe("locked");

      // 从旧批复制新草稿
      const cloned = cloneDraftBatch(db, draft.id);
      expect(cloned.status).toBe("draft");
      expect(cloned.items[0].clientPriceCents).toBe(600000);
      expect(cloned.items[0].snapshot).toBeNull();
      expect(cloned.items[0].feedback).toBe("pending");
      expect(cloned.items[0].deliverableFeedback).toEqual({});
      // 旧批仍是 locked，未被原地改写
      expect(getBatch(db, draft.id)!.status).toBe("locked");
    } finally {
      cleanup();
    }
  });

  it("导出/复制不自动标已发送；只有手动 markSubmitted 才变为 submitted", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const { op, d1, project } = setup(db);
      const draft = createDraftBatch(db, {
        projectId: project.id,
        items: [{ opportunityId: op.id, deliverableIds: [d1.id], clientPriceCents: 500000 }],
      });
      lockBatch(db, draft.id);
      const cloned = cloneDraftBatch(db, draft.id);
      // 克隆后仍是 draft，绝不算已发送
      expect(getBatch(db, cloned.id)!.status).toBe("draft");
      markSubmitted(db, draft.id);
      expect(getBatch(db, draft.id)!.status).toBe("submitted");
      expect(getBatch(db, cloned.id)!.status).toBe("draft");
    } finally {
      cleanup();
    }
  });
});

describe("T-16 客户反馈：逐项归属、不跨批、改价不沿用旧通过", () => {
  it("同一达人两交付项分别通过/不通过；条目整体反馈与逐项反馈并存", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const { op, d1, d2, project } = setup(db);
      const batch = createDraftBatch(db, {
        projectId: project.id,
        items: [{ opportunityId: op.id, deliverableIds: [d1.id, d2.id], clientPriceCents: 600000 }],
      });
      lockBatch(db, batch.id);
      const itemId = batch.items[0].id;
      const updated = recordFeedback(db, {
        itemId,
        feedback: "adjustment",
        feedbackNote: "整体需调整",
        perDeliverable: {
          [d1.id]: { feedback: "approved", note: "图文通过" },
          [d2.id]: { feedback: "rejected", note: "视频不要" },
        },
      });
      expect(updated.feedback).toBe("adjustment");
      expect(updated.deliverableFeedback[d1.id].feedback).toBe("approved");
      expect(updated.deliverableFeedback[d2.id].feedback).toBe("rejected");
    } finally {
      cleanup();
    }
  });

  it("反馈只写本批本条目录；二次提报新批反馈为 pending，旧批反馈保留", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const { op, d1, project } = setup(db);
      const b1 = createDraftBatch(db, {
        projectId: project.id,
        items: [{ opportunityId: op.id, deliverableIds: [d1.id], clientPriceCents: 600000 }],
      });
      lockBatch(db, b1.id);
      recordFeedback(db, { itemId: b1.items[0].id, feedback: "approved", feedbackNote: "旧批通过" });

      const b2 = cloneDraftBatch(db, b1.id, { name: "第 2 次提报" });
      expect(b2.items[0].feedback).toBe("pending");
      expect(b2.items[0].feedbackNote).toBeNull();
      // 旧批反馈不被新批覆盖
      expect(getBatch(db, b1.id)!.items[0].feedback).toBe("approved");
      expect(getBatch(db, b1.id)!.items[0].feedbackNote).toBe("旧批通过");
      expect(listBatchesByProject(db, project.id)).toHaveLength(2);
    } finally {
      cleanup();
    }
  });

  it("改价后旧批准不能偷用：过期报价不可选，须新有效报价重新确认", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const { op, d1 } = setup(db);
      const oldQ = saveRevision(db, {
        opportunityId: op.id, providerName: "商务", pricingMode: "itemized",
        deliverableIds: [d1.id], lines: [{ deliverableId: d1.id, quantity: 1, unitPriceCents: 300000 }],
        taxBasis: "inclusive", status: "expired",
      });
      // 旧批准对应的过期报价不能用于新条件确认
      expectErrorCode(() =>
        confirm(db, {
          opportunityId: op.id, deliverableIds: [d1.id], selectedQuoteId: oldQ.id,
          clientPriceCents: 360000, clientBasis: "客户新条件", creatorBasis: "达人确认",
        }),
        ErrorCode.ILLEGAL_CONFIRM,
      );
      const newQ = saveRevision(db, {
        opportunityId: op.id, providerName: "商务", pricingMode: "itemized",
        deliverableIds: [d1.id], lines: [{ deliverableId: d1.id, quantity: 1, unitPriceCents: 260000 }],
        taxBasis: "inclusive",
      });
      const s = confirm(db, {
        opportunityId: op.id, deliverableIds: [d1.id], selectedQuoteId: newQ.id,
        clientPriceCents: 320000, clientBasis: "客户新条件通过", creatorBasis: "达人确认",
      });
      expect(s.purchaseTotalCents).toBe(260000);
      expect(s.clientTotalCents).toBe(320000);
    } finally {
      cleanup();
    }
  });
});
