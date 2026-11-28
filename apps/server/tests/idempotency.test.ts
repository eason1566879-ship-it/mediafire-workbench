/*
 * 幂等写（I-05/Q-04）：同一幂等键重复提交只产生一次结果。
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

describe("幂等写", () => {
  it("同一幂等键重复确认，只产生一条确认记录并回放同一结果", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const creator = createCreator(db, {
        displayName: "幂等达人",
        accounts: [{ platform: "xiaohongshu", platformUserId: "xhs_i1", nickname: "号", followers: 1, followersObservedAt: "2026-10-01" }],
      });
      const project = createProject(db, { name: "幂等项目" });
      const [{ opportunity: op }] = addToProject(db, { projectId: project.id, creatorIds: [creator.id] });
      const d1 = addDeliverable(db, op.id, {
        accountId: creator.accounts[0].id, contentType: "image_text", quantity: 1,
      });
      const q = saveRevision(db, {
        opportunityId: op.id, providerName: "商务", pricingMode: "itemized",
        deliverableIds: [d1.id], lines: [{ deliverableId: d1.id, quantity: 1, unitPriceCents: 300000 }],
        taxBasis: "inclusive",
      });

      const body = {
        opportunityId: op.id, deliverableIds: [d1.id], selectedQuoteId: q.id,
        clientPriceCents: 360000, clientBasis: "b", creatorBasis: "c",
        idempotencyKey: "confirm-key-001",
      };
      const first = confirm(db, body);
      const second = confirm(db, body);
      expect(second.confirmationId).toBe(first.confirmationId);
      const rows = db.prepare("SELECT COUNT(*) c FROM confirmations").get() as { c: number };
      expect(rows.c).toBe(1);
    } finally {
      cleanup();
    }
  });

  it("同一幂等键重复加入项目，只产生一个机会并回放", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const creator = createCreator(db, { displayName: "达人", accounts: [] });
      const project = createProject(db, { name: "项目" });
      const body = { projectId: project.id, creatorIds: [creator.id], idempotencyKey: "add-key-001" };
      const first = addToProject(db, body);
      const second = addToProject(db, body);
      expect(second[0].opportunity.id).toBe(first[0].opportunity.id);
      const rows = db.prepare("SELECT COUNT(*) c FROM opportunities").get() as { c: number };
      expect(rows.c).toBe(1);
    } finally {
      cleanup();
    }
  });
});
