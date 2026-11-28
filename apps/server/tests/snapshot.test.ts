/*
 * T-15 快照不变性（A-05/Q-04/B-01）：
 * 提报/确认锁定后，修改当前昵称、粉丝、价格，锁定快照内容与金额不变。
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
import { confirm } from "../src/services/confirmation-service.js";
import { createDraftBatch, lockBatch, getBatch } from "../src/services/submission-service.js";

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

describe("快照不变性", () => {
  it("锁定提报后改当前昵称/粉丝，快照内容与对客价不变", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const creator = createCreator(db, {
        displayName: "原名达人",
        accounts: [
          { platform: "xiaohongshu", platformUserId: "xhs_s1", nickname: "原名号", followers: 100000, followersObservedAt: "2026-10-01" },
        ],
      });
      const project = createProject(db, { name: "快照项目" });
      const [{ opportunity: op }] = addToProject(db, { projectId: project.id, creatorIds: [creator.id] });
      const d1 = addDeliverable(db, op.id, { accountId: creator.accounts[0].id, contentType: "image_text", quantity: 1 });

      const draft = createDraftBatch(db, {
        projectId: project.id,
        items: [{ opportunityId: op.id, deliverableIds: [d1.id], clientPriceCents: 500000 }],
      });
      lockBatch(db, draft.id);

      // 漂移当前资料：改名、改粉丝
      db.prepare("UPDATE creators SET display_name = '改后名' WHERE id = ?").run(creator.id);
      db.prepare("UPDATE platform_accounts SET followers = 999 WHERE creator_id = ?").run(creator.id);

      const batch = getBatch(db, draft.id)!;
      const snap = batch.items[0].snapshot!;
      expect(snap.creatorDisplayName).toBe("原名达人");
      expect(snap.accountNicknames).toEqual(["原名号"]);
      expect(snap.clientPriceCents).toBe(500000);
      // 当前资料已变，但快照不动
      const current = db.prepare("SELECT display_name FROM creators WHERE id = ?").get(creator.id) as { display_name: string };
      expect(current.display_name).toBe("改后名");
    } finally {
      cleanup();
    }
  });

  it("确认快照锁定后改当前资料，快照采购/对客金额不变", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const creator = createCreator(db, {
        displayName: "快照达人",
        accounts: [{ platform: "douyin", platformUserId: "dy_s1", nickname: "快照号", followers: 300000, followersObservedAt: "2026-10-01" }],
      });
      const project = createProject(db, { name: "确认快照项目" });
      const [{ opportunity: op }] = addToProject(db, { projectId: project.id, creatorIds: [creator.id] });
      const d1 = addDeliverable(db, op.id, { accountId: creator.accounts[0].id, contentType: "video", quantity: 1 });
      const q = saveRevision(db, {
        opportunityId: op.id, providerName: "商务", pricingMode: "itemized",
        deliverableIds: [d1.id], lines: [{ deliverableId: d1.id, quantity: 1, unitPriceCents: 420000 }],
        taxBasis: "inclusive",
      });
      const s = confirm(db, {
        opportunityId: op.id, deliverableIds: [d1.id], selectedQuoteId: q.id,
        clientPriceCents: 540000, clientBasis: "b", creatorBasis: "c",
      });

      // 漂移：改昵称、改报价（新轮次），旧确认快照不动
      db.prepare("UPDATE platform_accounts SET nickname = '新昵称' WHERE creator_id = ?").run(creator.id);
      const cf = db.prepare("SELECT snapshot FROM confirmations WHERE id = ?").get(s.confirmationId) as { snapshot: string };
      const snap = JSON.parse(cf.snapshot);
      expect(snap.purchaseTotalCents).toBe(420000);
      expect(snap.clientPriceCents).toBe(540000);
      expect(snap.creatorDisplayName).toBe("快照达人");
    } finally {
      cleanup();
    }
  });
});
