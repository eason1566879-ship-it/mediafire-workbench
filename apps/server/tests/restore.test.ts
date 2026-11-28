/*
 * 恢复（M6 / L-04 / T-22）：正常备份→恢复→数据一致；
 * 坏校验和/截断/非压缩/版本不符 → 拒绝且原库不损；
 * 模拟替换后失败 → 回滚、原库不损、不新旧混写；进行中互斥拒绝第二个请求。
 * 全部隔离临时库，绝不触碰正式 data/ 与 backups/。
 */

import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import { openDatabase, runMigrations, type Db } from "../src/db/connection.js";
import { createBackup, inspectBackup } from "../src/services/backup-service.js";
import {
  restoreBackup,
  previewRestore,
  isRestoreInProgress,
  __testSetRestoreInProgress,
  type RestoreController,
} from "../src/services/restore-service.js";

function freshTestDb() {
  const dir = mkdtempSync(path.join(tmpdir(), "cd-restore-"));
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
     VALUES ('cr_a','原始达人','individual','[]','[]',NULL,NULL,'library',0,?,?)`,
  ).run(now, now);
  db.prepare(
    `INSERT INTO platform_accounts (id,creator_id,platform,platform_user_id,profile_url,nickname,followers,followers_observed_at,created_at,updated_at)
     VALUES ('ac_a','cr_a','xiaohongshu','xhs_001',NULL,'原始昵称',12000,NULL,?,?)`,
  ).run(now, now);
  db.prepare(
    `INSERT INTO contacts (id,name,role,wechat,phone,email,note,organization_id,created_at,updated_at)
     VALUES ('ct_a','王姐','商务','wx_wang','13800000000',NULL,NULL,NULL,?,?)`,
  ).run(now, now);
  db.prepare(
    `INSERT INTO projects (id,name,client,platforms,brief,total_budget_cents,per_creator_budget_min_cents,per_creator_budget_max_cents,target_creator_count,deadline,status,created_at,updated_at)
     VALUES ('p_a','项目甲',NULL,'[]',NULL,NULL,NULL,NULL,NULL,NULL,'active',?,?)`,
  ).run(now, now);
  db.prepare(
    `INSERT INTO opportunities (id,project_id,creator_id,primary_contact_id,communication_status,note,created_at,updated_at)
     VALUES ('op_a','p_a','cr_a','ct_a','to_contact',NULL,?,?)`,
  ).run(now, now);
  db.prepare(
    `INSERT INTO custom_field_definitions (id,entity_type,display_name,field_type,options,active,created_at,updated_at)
     VALUES ('cfd_1','creator','来源','text','[]',1,?,?)`,
  ).run(now, now);
  db.prepare(
    `INSERT INTO custom_field_values (id,field_id,entity_id,value_text,updated_at)
     VALUES ('cfv_1','cfd_1','cr_a','私信来的',?)`,
  ).run(now);
  db.prepare(
    `INSERT INTO import_batches (id,file_name,sheet_name,header_row,mapping,result,status,created_at)
     VALUES ('ib_1','a.xlsx','S1',1,'{}','{}','committed',?)`,
  ).run(now);
  db.prepare(
    `INSERT INTO import_source_rows (id,batch_id,source_row_no,entity_type,entity_id,raw_values,created_at)
     VALUES ('isr_1','ib_1',2,'creator','cr_a','{"昵称":"原始昵称","微信":"wx_wang"}',?)`,
  ).run(now);
  db.prepare(
    `INSERT INTO merge_redirects (old_id,new_id,entity_type,merge_id,created_at)
     VALUES ('cr_old','cr_a','creator','mg_1',?)`,
  ).run(now);
}

/** 测试控制器：close 关闭原句柄（避免 Windows 文件锁 EBUSY），reopen 重开并保留引用，便于断言。 */
function makeController(owner: Db) {
  let handle: Db | null = null;
  const controller: RestoreController = {
    close: () => {
      owner.close();
      handle?.close();
      handle = null;
    },
    reopen: (p: string) => {
      handle = openDatabase(p);
      return handle;
    },
  };
  return {
    controller,
    current: () => handle,
  };
}

/** 重建一个 zip：可替换快照字节/清单字段，用于构造坏包。 */
function rebuildZip(
  sourceZip: string,
  override: { snapshot?: Buffer; manifest?: (m: Record<string, unknown>) => Record<string, unknown> },
  outPath: string,
) {
  const src = new AdmZip(readFileSync(sourceZip));
  const snap = override.snapshot ?? Buffer.from(src.getEntry("database.sqlite")!.getData());
  const manifest = JSON.parse(src.getEntry("manifest.json")!.getData().toString("utf8")) as Record<string, unknown>;
  const finalManifest = override.manifest ? override.manifest(manifest) : manifest;
  const zip = new AdmZip();
  zip.addFile("database.sqlite", snap);
  zip.addFile("manifest.json", Buffer.from(JSON.stringify(finalManifest), "utf8"));
  zip.writeZip(outPath);
}

describe("正常恢复", () => {
  it("备份→改库→恢复→回到备份状态；恢复前自动安全备份；计数一致", () => {
    const { db, cleanup } = freshTestDb();
    const backupDir = mkdtempSync(path.join(tmpdir(), "cdd-b-"));
    const safetyDir = mkdtempSync(path.join(tmpdir(), "cdd-s-"));
    try {
      seed(db, "2026-10-19T08:00:00.000Z");
      const manifest = createBackup(db, { backupDir });

      // 改库：新增达人、改昵称
      db.prepare(
        `INSERT INTO creators (id,display_name,type,aliases,tags,note,source,asset_status,archived,created_at,updated_at)
         VALUES ('cr_b','备份后新增','individual','[]','[]',NULL,NULL,'library',0,?,?)`,
      ).run("2026-10-19T09:00:00.000Z", "2026-10-19T09:00:00.000Z");
      db.prepare("UPDATE platform_accounts SET nickname = '被改过的昵称' WHERE id = 'ac_a'").run();

      const ctl = makeController(db);
      const result = restoreBackup(
        db,
        { backupPath: manifest.path, confirm: true },
        { backupDir: safetyDir, controller: ctl.controller },
      );
      expect(result.restored).toBe(true);

      const live = ctl.current()!;
      // 新增达人消失，原始达人回来
      expect((live.prepare("SELECT COUNT(*) c FROM creators").get() as { c: number }).c).toBe(1);
      expect(live.prepare("SELECT id FROM creators WHERE id = 'cr_b'").get()).toBeUndefined();
      const nick = live.prepare("SELECT nickname FROM platform_accounts WHERE id='ac_a'").get() as { nickname: string };
      expect(nick.nickname).toBe("原始昵称");

      // 002 数据随恢复回来
      expect((live.prepare("SELECT COUNT(*) c FROM custom_field_values").get() as { c: number }).c).toBe(1);
      expect((live.prepare("SELECT COUNT(*) c FROM import_source_rows").get() as { c: number }).c).toBe(1);
      expect((live.prepare("SELECT COUNT(*) c FROM merge_redirects").get() as { c: number }).c).toBe(1);

      // 计数与备份清单一致
      for (const [table, expected] of Object.entries(manifest.recordCounts)) {
        const actual = (live.prepare(`SELECT COUNT(*) c FROM "${table}"`).get() as { c: number }).c;
        expect(actual).toBe(expected);
      }

      // 恢复前自动安全备份已落盘
      const safety = readdirSync(safetyDir).filter((f) => f.endsWith(".zip"));
      expect(safety.length).toBeGreaterThan(0);
      live.close();
    } finally {
      rmSync(backupDir, { recursive: true, force: true });
      rmSync(safetyDir, { recursive: true, force: true });
      cleanup();
    }
  });

  it("previewRestore 只校验不改库，返回清单", () => {
    const { db, cleanup } = freshTestDb();
    const backupDir = mkdtempSync(path.join(tmpdir(), "cdd-b-"));
    try {
      seed(db, "2026-10-19T08:00:00.000Z");
      const manifest = createBackup(db, { backupDir });
      const preview = previewRestore(manifest.path, db);
      expect(preview.checksum).toBe(manifest.checksum);
      expect((db.prepare("SELECT COUNT(*) c FROM creators").get() as { c: number }).c).toBe(1);
    } finally {
      rmSync(backupDir, { recursive: true, force: true });
      cleanup();
    }
  });
});

describe("坏备份被拒绝，原库不损", () => {
  function setupBad() {
    const ctx = freshTestDb();
    const backupDir = mkdtempSync(path.join(tmpdir(), "cdd-b-"));
    seed(ctx.db, "2026-10-19T08:00:00.000Z");
    const good = createBackup(ctx.db, { backupDir });
    return { ctx, backupDir, good };
  }
  function expectOriginalIntact(db: Db) {
    expect((db.prepare("SELECT COUNT(*) c FROM creators").get() as { c: number }).c).toBe(1);
    const row = db.prepare("SELECT display_name FROM creators WHERE id='cr_a'").get() as { display_name: string };
    expect(row.display_name).toBe("原始达人");
  }

  it("坏校验和：拒绝恢复，原库原样", () => {
    const { ctx, backupDir, good } = setupBad();
    const bad = path.join(backupDir, "bad-checksum.zip");
    try {
      const src = new AdmZip(readFileSync(good.path));
      const snap = Buffer.from(src.getEntry("database.sqlite")!.getData());
      snap[0] = snap[0] ^ 0xff; // 翻转首字节，破坏校验和
      rebuildZip(good.path, { snapshot: snap }, bad);
      expect(() => restoreBackup(ctx.db, { backupPath: bad, confirm: true }, {})).toThrow(/校验值|校验和/);
      expectOriginalIntact(ctx.db);
    } finally {
      rmSync(backupDir, { recursive: true, force: true });
      ctx.cleanup();
    }
  });

  it("截断文件：拒绝恢复，原库原样", () => {
    const { ctx, backupDir, good } = setupBad();
    const bad = path.join(backupDir, "truncated.zip");
    try {
      const bytes = readFileSync(good.path).subarray(0, Math.floor(readFileSync(good.path).length / 2));
      writeFileSync(bad, bytes);
      expect(() => restoreBackup(ctx.db, { backupPath: bad, confirm: true }, {})).toThrow();
      expectOriginalIntact(ctx.db);
    } finally {
      rmSync(backupDir, { recursive: true, force: true });
      ctx.cleanup();
    }
  });

  it("非压缩（纯文本）：拒绝恢复，原库原样", () => {
    const { ctx, backupDir } = setupBad();
    const bad = path.join(backupDir, "plain.txt");
    try {
      writeFileSync(bad, "this is not a backup zip");
      expect(() => restoreBackup(ctx.db, { backupPath: bad, confirm: true }, {})).toThrow();
      expectOriginalIntact(ctx.db);
    } finally {
      rmSync(backupDir, { recursive: true, force: true });
      ctx.cleanup();
    }
  });

  it("版本不符（backupVersion=9）：拒绝恢复，原库原样", () => {
    const { ctx, backupDir, good } = setupBad();
    const bad = path.join(backupDir, "version.zip");
    try {
      rebuildZip(good.path, { manifest: (m) => ({ ...m, backupVersion: "9" }) }, bad);
      expect(() => restoreBackup(ctx.db, { backupPath: bad, confirm: true }, {})).toThrow(/不兼容/);
      expectOriginalIntact(ctx.db);
    } finally {
      rmSync(backupDir, { recursive: true, force: true });
      ctx.cleanup();
    }
  });

  it("未显式确认（confirm=false）：拒绝，原库原样", () => {
    const { ctx, backupDir, good } = setupBad();
    try {
      expect(() => restoreBackup(ctx.db, { backupPath: good.path, confirm: false }, {})).toThrow(/确认/);
      expectOriginalIntact(ctx.db);
    } finally {
      rmSync(backupDir, { recursive: true, force: true });
      ctx.cleanup();
    }
  });
});

describe("失败回滚与互斥", () => {
  it("替换后验证失败：回滚原库，数据不损、不新旧混写", () => {
    const { db, cleanup } = freshTestDb();
    const backupDir = mkdtempSync(path.join(tmpdir(), "cdd-b-"));
    const safetyDir = mkdtempSync(path.join(tmpdir(), "cdd-s-"));
    try {
      seed(db, "2026-10-19T08:00:00.000Z");
      const manifest = createBackup(db, { backupDir });

      // 控制器：第一次 reopen（替换后验证）抛错；回滚 reopen 走真实控制器成功
      const real = makeController(db);
      let reopenCalls = 0;
      const controller: RestoreController = {
        close: real.controller.close,
        reopen: (p: string) => {
          reopenCalls += 1;
          if (reopenCalls === 1) throw new Error("模拟替换后完整性检查失败");
          return real.controller.reopen(p);
        },
      };

      expect(() =>
        restoreBackup(db, { backupPath: manifest.path, confirm: true }, { backupDir: safetyDir, controller }),
      ).toThrow(/完整性|不一致|失败/);

      // 原库回滚成功：原始数据完整（real.current() 为回滚后重开的句柄）
      const restored = real.current()!;
      try {
        expect((restored.prepare("SELECT COUNT(*) c FROM creators").get() as { c: number }).c).toBe(1);
        const row = restored.prepare("SELECT display_name FROM creators WHERE id='cr_a'").get() as { display_name: string };
        expect(row.display_name).toBe("原始达人");
      } finally {
        restored.close();
      }
    } finally {
      rmSync(backupDir, { recursive: true, force: true });
      rmSync(safetyDir, { recursive: true, force: true });
      cleanup();
    }
  });

  it("恢复进行中：第二个请求被互斥拒绝", () => {
    const { db, cleanup } = freshTestDb();
    const backupDir = mkdtempSync(path.join(tmpdir(), "cdd-b-"));
    try {
      seed(db, "2026-10-19T08:00:00.000Z");
      const manifest = createBackup(db, { backupDir });
      __testSetRestoreInProgress(true);
      try {
        expect(() => restoreBackup(db, { backupPath: manifest.path, confirm: true }, {})).toThrow(/进行中/);
      } finally {
        __testSetRestoreInProgress(false);
      }
      expect(isRestoreInProgress()).toBe(false);
    } finally {
      rmSync(backupDir, { recursive: true, force: true });
      cleanup();
    }
  });
});
