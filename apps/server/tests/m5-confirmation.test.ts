/*
 * M5 · T-17 正式确认（缺依据拒绝/补全通过/待定档期/锁快照）+ T-18 撤销/更正。
 * - 预检守卫：缺账号、税口径未知、缺双方依据、包价拆单项均拒绝；
 * - 正式确认显式提交，锁定快照；档期可写“双方同意待定”；
 * - 撤销写原因、历史保留；当前名单只含有效确认，计数与金额归零/正确。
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
  listConfirmations,
} from "../src/services/confirmation-service.js";
import { validateConfirmationReady } from "../src/services/confirmation-guard.js";

function freshTestDb() {
  const dir = mkdtempSync(path.join(tmpdir(), "cd-m5c-"));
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

function setup(db: ReturnType<freshTestDb>["db"]) {
  const creator = createCreator(db, {
    displayName: "确认达人",
    accounts: [
      { platform: "xiaohongshu", platformUserId: "xhs_c1", nickname: "确认图文号", followers: 120000, followersObservedAt: "2026-10-01" },
    ],
  });
  const project = createProject(db, { name: "确认项目" });
  const [{ opportunity: op }] = addToProject(db, { projectId: project.id, creatorIds: [creator.id] });
  const d1 = addDeliverable(db, op.id, { accountId: creator.accounts[0].id, contentType: "image_text", quantity: 1 });
  return { op, d1, creator, project };
}

describe("T-17 正式确认前预检：缺关键依据拒绝", () => {
  it("缺账号、税口径未知、缺客户/达人依据均给出错误，不通过", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const { op, d1 } = setup(db);
      const q = saveRevision(db, {
        opportunityId: op.id, providerName: "商务", pricingMode: "itemized",
        deliverableIds: [d1.id], lines: [{ deliverableId: d1.id, quantity: 1, unitPriceCents: 420000 }],
        taxBasis: "inclusive",
      });

      // 缺双方依据
      let r = validateConfirmationReady(db, { opportunityId: op.id, deliverableIds: [d1.id], selectedQuoteId: q.id });
      expect(r.ok).toBe(false);
      expect(r.errors.join()).toContain("客户确认依据");
      expect(r.errors.join()).toContain("达人侧确认依据");

      // 税口径未知报价
      const unknownQ = saveRevision(db, {
        opportunityId: op.id, providerName: "商务", pricingMode: "itemized",
        deliverableIds: [d1.id], lines: [{ deliverableId: d1.id, quantity: 1, unitPriceCents: 100000 }],
        taxBasis: "unknown", status: "draft",
      });
      r = validateConfirmationReady(db, {
        opportunityId: op.id, deliverableIds: [d1.id], selectedQuoteId: unknownQ.id,
        clientBasis: "b", creatorBasis: "c",
      });
      expect(r.ok).toBe(false);
      expect(r.errors.join()).toContain("税口径");

      // 未绑定账号的交付项
      const noAcc = addDeliverable(db, op.id, { accountId: null, contentType: "video", quantity: 1 });
      r = validateConfirmationReady(db, {
        opportunityId: op.id, deliverableIds: [noAcc.id], selectedQuoteId: q.id,
        clientBasis: "b", creatorBasis: "c",
      });
      expect(r.ok).toBe(false);
      expect(r.errors.join()).toContain("账号");
    } finally {
      cleanup();
    }
  });

  it("补全后预检通过；正式确认成功，待定档期允许，快照锁定", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const { op, d1 } = setup(db);
      const q = saveRevision(db, {
        opportunityId: op.id, providerName: "商务", pricingMode: "itemized",
        deliverableIds: [d1.id], lines: [{ deliverableId: d1.id, quantity: 1, unitPriceCents: 420000 }],
        taxBasis: "inclusive",
      });
      const ready = validateConfirmationReady(db, {
        opportunityId: op.id, deliverableIds: [d1.id], selectedQuoteId: q.id,
        clientPriceCents: 540000, clientBasis: "客户邮件确认 10-18", creatorBasis: "达人微信确认 10-18",
      });
      expect(ready.ok).toBe(true);

      const s = confirm(db, {
        opportunityId: op.id, deliverableIds: [d1.id], selectedQuoteId: q.id,
        clientPriceCents: 540000, clientBasis: "客户邮件确认 10-18", creatorBasis: "达人微信确认 10-18",
        schedule: "双方同意待定", terms: "图文1篇，互推",
      });
      expect(s.deliverableCount).toBe(1);
      expect(s.purchaseTotalCents).toBe(420000);
      expect(s.clientTotalCents).toBe(540000);
      const cf = getConfirmation(db, s.confirmationId)!;
      expect(cf.status).toBe("confirmed");
      expect(cf.schedule).toBe("双方同意待定");
      expect(cf.snapshot!.purchaseTotalCents).toBe(420000);
      expect(cf.snapshot!.clientPriceCents).toBe(540000);
    } finally {
      cleanup();
    }
  });
});

describe("T-18 撤销/更正：历史保留，当前名单只含有效确认", () => {
  it("撤销写原因后当前有效合计归零；撤销记录可查；新建确认后名单只含新确认", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const { op, d1 } = setup(db);
      const q = saveRevision(db, {
        opportunityId: op.id, providerName: "商务", pricingMode: "itemized",
        deliverableIds: [d1.id], lines: [{ deliverableId: d1.id, quantity: 1, unitPriceCents: 420000 }],
        taxBasis: "inclusive",
      });
      const s1 = confirm(db, {
        opportunityId: op.id, deliverableIds: [d1.id], selectedQuoteId: q.id,
        clientPriceCents: 540000, clientBasis: "b", creatorBasis: "c",
      });
      expect(currentValidSummary(db, op.id).purchaseTotalCents).toBe(420000);

      revokeConfirmation(db, s1.confirmationId, "价格调整，撤销原确认");
      const afterRevoke = currentValidSummary(db, op.id);
      expect(afterRevoke.creatorCount).toBe(0);
      expect(afterRevoke.deliverableCount).toBe(0);
      expect(afterRevoke.purchaseTotalCents).toBe(0);
      expect(afterRevoke.clientTotalCents).toBeNull();

      // 历史仍在
      const old = getConfirmation(db, s1.confirmationId)!;
      expect(old.status).toBe("revoked");
      expect(old.revokeReason).toBe("价格调整，撤销原确认");

      // 更正：另记新确认
      const s2 = confirm(db, {
        opportunityId: op.id, deliverableIds: [d1.id], selectedQuoteId: q.id,
        clientPriceCents: 560000, clientBasis: "新依据", creatorBasis: "新达人依据",
      });
      const valid = currentValidSummary(db, op.id);
      expect(valid.deliverableCount).toBe(1);
      expect(valid.purchaseTotalCents).toBe(420000);
      expect(valid.clientTotalCents).toBe(560000);

      // 两条历史并列，当前只算有效
      const all = listConfirmations(db, op.id);
      expect(all).toHaveLength(2);
      expect(all.filter((c) => c.status === "confirmed")).toHaveLength(1);
      expect(all.find((c) => c.id === s2.confirmationId)!.status).toBe("confirmed");
    } finally {
      cleanup();
    }
  });
});
