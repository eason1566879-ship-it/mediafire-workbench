/*
 * T-03 身份模型（A-01/M-02）：
 * - 同名不同人（小红书 Momo / 抖音 Momo）必须保持两个主体，禁止按昵称合并；
 * - 共用商务联系人不会导致达人合并；
 * - 同平台稳定用户 ID 冲突报身份冲突，不覆盖。
 */

import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDatabase, runMigrations } from "../src/db/connection.js";
import { createCreator, getCreator } from "../src/services/creator-service.js";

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

describe("T-03 身份唯一性", () => {
  it("cr_9 小红书 Momo 与 cr_10 抖音 Momo 同名不同人，保持两个主体", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const cr9 = createCreator(db, {
        displayName: "Momo",
        accounts: [
          {
            platform: "xiaohongshu",
            platformUserId: "xhs_99012003",
            nickname: "Momo",
            followers: 123000,
            followersObservedAt: "2026-09-15",
          },
        ],
      });
      const cr10 = createCreator(db, {
        displayName: "Momo",
        accounts: [
          {
            platform: "douyin",
            platformUserId: "dy_22004871",
            nickname: "Momo",
            followers: 389000,
            followersObservedAt: "2026-09-25",
          },
        ],
      });
      expect(cr9.id).not.toBe(cr10.id);
      const a = getCreator(db, cr9.id)!;
      const b = getCreator(db, cr10.id)!;
      expect(a.displayName).toBe("Momo");
      expect(b.displayName).toBe("Momo");
      expect(a.accounts[0].platform).toBe("xiaohongshu");
      expect(b.accounts[0].platform).toBe("douyin");
      // 两个主体各自存在，未被合并成一条
      const all = db.prepare("SELECT id FROM creators").all();
      expect(all.length).toBe(2);
    } finally {
      cleanup();
    }
  });

  it("同一商务代理多个达人，共用联系人不触发达人合并", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const cr1 = createCreator(db, { displayName: "林小夏", accounts: [] });
      const cr6 = createCreator(db, { displayName: "山野的风", accounts: [] });
      // c_1 王姐同时代理 cr_1 / cr_6 / cr_13，仅建立关系，不合并主体
      db.prepare(
        "INSERT INTO contacts (id, name, role, created_at, updated_at) VALUES (?, ?, '商务', ?, ?)",
      ).run("c_wang", "王姐", new Date().toISOString(), new Date().toISOString());
      db.prepare(
        "INSERT INTO relationships (id, contact_id, organization_id, creator_id, role, active) VALUES (?, ?, NULL, ?, '商务', 1)",
      ).run("rel_c1_cr1", "c_wang", cr1.id);
      db.prepare(
        "INSERT INTO relationships (id, contact_id, organization_id, creator_id, role, active) VALUES (?, ?, NULL, ?, '商务', 1)",
      ).run("rel_c1_cr6", "c_wang", cr6.id);
      // 共用同一个联系人，主体数仍是 2，未被合并
      const all = db.prepare("SELECT id FROM creators").all();
      expect(all.length).toBe(2);
      expect(getCreator(db, cr1.id)!.id).toBe(cr1.id);
      expect(getCreator(db, cr6.id)!.id).toBe(cr6.id);
    } finally {
      cleanup();
    }
  });

  it("同平台稳定用户 ID 被其他主体占用 → 身份冲突，拒绝覆盖", () => {
    const { db, cleanup } = freshTestDb();
    try {
      createCreator(db, {
        displayName: "主体甲",
        accounts: [{ platform: "xiaohongshu", platformUserId: "xhs_dup", nickname: "甲" }],
      });
      expect(() =>
        createCreator(db, {
          displayName: "主体乙",
          accounts: [{ platform: "xiaohongshu", platformUserId: "xhs_dup", nickname: "乙" }],
        }),
      ).toThrow(/身份冲突|CONFLICT_UNIQUE/);
    } finally {
      cleanup();
    }
  });
});
