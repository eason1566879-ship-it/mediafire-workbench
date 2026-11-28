/*
 * 事务回滚（I-05/T-05/T-07）：中途抛错（约束冲突）时无半写入、无孤立账号/机会。
 */

import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDatabase, runMigrations } from "../src/db/connection.js";
import { createCreator } from "../src/services/creator-service.js";
import { addToProject } from "../src/services/opportunity-service.js";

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

describe("事务回滚", () => {
  it("创建达人时第二个账号触发身份冲突，整笔回滚：无主体、无孤立账号", () => {
    const { db, cleanup } = freshTestDb();
    try {
      // 先占同平台稳定 ID
      createCreator(db, {
        displayName: "占位主体",
        accounts: [{ platform: "xiaohongshu", platformUserId: "xhs_used", nickname: "占位" }],
      });
      expect(() =>
        createCreator(db, {
          displayName: "新主体",
          accounts: [
            { platform: "douyin", platformUserId: "dy_ok", nickname: "新" },
            // 冲突账号导致事务失败
            { platform: "xiaohongshu", platformUserId: "xhs_used", nickname: "冲突" },
          ],
        }),
      ).toThrow(/身份冲突|CONFLICT_UNIQUE/);

      // 没有半写入：新主体不存在，也没有第二个账号残留
      const creators = db.prepare("SELECT COUNT(*) c FROM creators").get() as { c: number };
      expect(creators.c).toBe(1); // 仅占位主体
      const accounts = db.prepare("SELECT COUNT(*) c FROM platform_accounts").get() as { c: number };
      expect(accounts.c).toBe(1);
    } finally {
      cleanup();
    }
  });

  it("批量加入项目时某个达人不存在，整笔回滚：不产生部分机会", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const good = createCreator(db, { displayName: "好人", accounts: [] });
      expect(() =>
        addToProject(db, {
          projectId: "p_missing",
          creatorIds: [good.id, "cr_missing"],
        }),
      ).toThrow();
      const opps = db.prepare("SELECT COUNT(*) c FROM opportunities").get() as { c: number };
      expect(opps.c).toBe(0);
    } finally {
      cleanup();
    }
  });
});
