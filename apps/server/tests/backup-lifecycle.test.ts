/*
 * 备份生命周期（M6 / L-03）：保留最近 N 份、删除过期、半成品不可被读取。
 * 全部隔离临时目录，绝不触碰正式 backups/。
 */

import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import { openDatabase, runMigrations, type Db } from "../src/db/connection.js";
import { createBackup, listBackups, pruneBackups, ensureDailyBackup } from "../src/services/backup-service.js";

function freshTestDb() {
  const dir = mkdtempSync(path.join(tmpdir(), "cd-lifecycle-"));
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

function seed(db: Db, now: string) {
  db.prepare(
    `INSERT INTO creators (id,display_name,type,aliases,tags,note,source,asset_status,archived,created_at,updated_at)
     VALUES ('cr_a','达人','individual','[]','[]',NULL,NULL,'library',0,?,?)`,
  ).run(now, now);
}

describe("保留策略", () => {
  it("只保留最近 N 份成功备份，更旧的被删除", () => {
    const { db, cleanup } = freshTestDb();
    const backupDir = mkdtempSync(path.join(tmpdir(), "cd-lc-"));
    try {
      seed(db, "2026-10-19T08:00:00.000Z");
      for (let i = 0; i < 4; i++) {
        createBackup(db, { backupDir, keepRecent: 2 });
      }
      const zips = readdirSync(backupDir).filter((f) => f.endsWith(".zip"));
      expect(zips.length).toBe(2);
      // 剩余均可被读取复核
      for (const f of zips) {
        expect(() => listBackups(backupDir).find((m) => m.path.endsWith(f))).not.toThrow();
      }
    } finally {
      rmSync(backupDir, { recursive: true, force: true });
      cleanup();
    }
  });

  it("pruneBackups 显式删除超出 N 的成品，并清理孤儿 .tmp", () => {
    const { db, cleanup } = freshTestDb();
    const backupDir = mkdtempSync(path.join(tmpdir(), "cd-lc-"));
    try {
      seed(db, "2026-10-19T08:00:00.000Z");
      for (let i = 0; i < 3; i++) createBackup(db, { backupDir });
      // 孤儿半成品
      writeFileSync(path.join(backupDir, "orphan.zip.tmp-123"), "partial");
      const deleted = pruneBackups(backupDir, 1);
      expect(deleted.length).toBeGreaterThan(0);
      const remaining = listBackups(backupDir);
      expect(remaining.length).toBe(1);
      expect(readdirSync(backupDir).some((f) => f.includes(".tmp-"))).toBe(false);
    } finally {
      rmSync(backupDir, { recursive: true, force: true });
      cleanup();
    }
  });
});

describe("半成品不可被读取", () => {
  it("缺清单/损坏的 zip 不出现在列表，也不会被当成成功备份", () => {
    const { db, cleanup } = freshTestDb();
    const backupDir = mkdtempSync(path.join(tmpdir(), "cd-lc-"));
    try {
      seed(db, "2026-10-19T08:00:00.000Z");
      const good = createBackup(db, { backupDir });

      // 构造一个结构损坏的 zip（有 sqlite 快照但缺清单）
      const bad = new AdmZip();
      bad.addFile("database.sqlite", Buffer.from("not-a-real-snapshot"));
      bad.writeZip(path.join(backupDir, "broken.zip"));

      const list = listBackups(backupDir);
      expect(list.length).toBe(1);
      expect(list[0].path).toBe(good.path);
    } finally {
      rmSync(backupDir, { recursive: true, force: true });
      cleanup();
    }
  });
});

describe("每日自动备份钩子", () => {
  it("当天无备份时创建一份；已有则直接返回，不重复产生", () => {
    const { db, cleanup } = freshTestDb();
    const backupDir = mkdtempSync(path.join(tmpdir(), "cd-lc-"));
    try {
      seed(db, "2026-10-19T08:00:00.000Z");
      const first = ensureDailyBackup(db, { backupDir });
      const zipsAfterFirst = readdirSync(backupDir).filter((f) => f.endsWith(".zip"));
      expect(zipsAfterFirst.length).toBe(1);

      const second = ensureDailyBackup(db, { backupDir });
      expect(second.path).toBe(first.path);
      const zipsAfterSecond = readdirSync(backupDir).filter((f) => f.endsWith(".zip"));
      expect(zipsAfterSecond.length).toBe(1);
    } finally {
      rmSync(backupDir, { recursive: true, force: true });
      cleanup();
    }
  });
});
