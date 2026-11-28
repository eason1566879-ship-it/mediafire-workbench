/*
 * 备份（M6 / L-03 / T-22）：单文件压缩备份、manifest 计数正确、
 * 包含原始导入行值/自定义字段/合并重定向、原子写入、命名不冲突。
 * 全部使用隔离临时目录与临时库，绝不触碰正式 data/ 与 backups/。
 */

import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import { openDatabase, runMigrations, type Db } from "../src/db/connection.js";
import { createBackup, inspectBackup, BACKUP_FORMAT_VERSION } from "../src/services/backup-service.js";

function freshTestDb() {
  const dir = mkdtempSync(path.join(tmpdir(), "cd-backup-"));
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

/** 固定种子：核心实体 + 002 扩展表（自定义字段/原始导入行/合并重定向）。 */
function seed(db: Db, now: string) {
  db.prepare(
    `INSERT INTO creators (id,display_name,type,aliases,tags,note,source,asset_status,archived,created_at,updated_at)
     VALUES ('cr_a','测试达人','individual','[]','[]',NULL,NULL,'library',0,?,?)`,
  ).run(now, now);
  db.prepare(
    `INSERT INTO platform_accounts (id,creator_id,platform,platform_user_id,profile_url,nickname,followers,followers_observed_at,created_at,updated_at)
     VALUES ('ac_a','cr_a','xiaohongshu','xhs_001',NULL,'小红',12000,NULL,?,?)`,
  ).run(now, now);
  db.prepare(
    `INSERT INTO contacts (id,name,role,wechat,phone,email,note,organization_id,created_at,updated_at)
     VALUES ('ct_a','王姐','商务','wx_wang','13800000000','wang@example.com',NULL,NULL,?,?)`,
  ).run(now, now);
  db.prepare(
    `INSERT INTO projects (id,name,client,platforms,brief,total_budget_cents,per_creator_budget_min_cents,per_creator_budget_max_cents,target_creator_count,deadline,status,created_at,updated_at)
     VALUES ('p_a','测试项目',NULL,'[]',NULL,NULL,NULL,NULL,NULL,NULL,'active',?,?)`,
  ).run(now, now);
  db.prepare(
    `INSERT INTO opportunities (id,project_id,creator_id,primary_contact_id,communication_status,note,created_at,updated_at)
     VALUES ('op_a','p_a','cr_a','ct_a','to_contact',NULL,?,?)`,
  ).run(now, now);
  db.prepare(
    `INSERT INTO deliverables (id,opportunity_id,account_id,content_type,quantity,intended_schedule,conditions,locked,created_at,updated_at)
     VALUES ('d_a','op_a','ac_a','image_text',1,NULL,NULL,0,?,?)`,
  ).run(now, now);

  // 002：自定义字段定义与值
  db.prepare(
    `INSERT INTO custom_field_definitions (id,entity_type,display_name,field_type,options,active,created_at,updated_at)
     VALUES ('cfd_1','creator','粉丝来源','text','[]',1,?,?)`,
  ).run(now, now);
  db.prepare(
    `INSERT INTO custom_field_values (id,field_id,entity_id,value_text,value_number,value_date,value_boolean,value_json,updated_at)
     VALUES ('cfv_1','cfd_1','cr_a','小红书私信',NULL,NULL,NULL,NULL,?)`,
  ).run(now);

  // 002：导入批次与原始行值（L-03 必须保留已纳入系统的原始行值与来源）
  db.prepare(
    `INSERT INTO import_batches (id,file_name,sheet_name,header_row,mapping,result,status,created_at,committed_at)
     VALUES ('ib_1','a.xlsx','Sheet1',1,'{}','{}','committed',?,?)`,
  ).run(now, now);
  db.prepare(
    `INSERT INTO import_source_rows (id,batch_id,source_row_no,entity_type,entity_id,raw_values,created_at)
     VALUES ('isr_1','ib_1',2,'creator','cr_a','{"昵称":"小红","微信":"wx_wang","粉丝":12000}',?)`,
  ).run(now);

  // 002：合并重定向与审计（I-06，备份须完整保留）
  db.prepare(
    `INSERT INTO merge_redirects (old_id,new_id,entity_type,merge_id,created_at)
     VALUES ('cr_old','cr_a','creator','mg_1',?)`,
  ).run(now);
  db.prepare(
    `INSERT INTO merge_audit (id,source_creator_id,target_creator_id,conflict_choices,created_at)
     VALUES ('ma_1','cr_old','cr_a','[]',?)`,
  ).run(now);
}

describe("备份创建（L-03）", () => {
  it("单文件 zip：sqlite 快照 + manifest，计数正确，含原始导入行/自定义字段/合并重定向，原子写入无残留", () => {
    const { db, cleanup } = freshTestDb();
    const backupDir = mkdtempSync(path.join(tmpdir(), "cd-bdir-"));
    try {
      seed(db, "2026-10-19T08:00:00.000Z");

      const manifest = createBackup(db, { backupDir, reason: "manual" });

      // 清单结构与版本
      expect(manifest.backupVersion).toBe(BACKUP_FORMAT_VERSION);
      expect(manifest.checksum).toMatch(/^[a-f0-9]{64}$/);
      expect(typeof manifest.createdAt).toBe("string");
      expect(manifest.path).toMatch(/\.zip$/);

      // 各表计数正确
      expect(manifest.recordCounts.creators).toBe(1);
      expect(manifest.recordCounts.platform_accounts).toBe(1);
      expect(manifest.recordCounts.contacts).toBe(1);
      expect(manifest.recordCounts.projects).toBe(1);
      expect(manifest.recordCounts.opportunities).toBe(1);
      expect(manifest.recordCounts.deliverables).toBe(1);
      expect(manifest.recordCounts.custom_field_values).toBe(1);
      expect(manifest.recordCounts.import_source_rows).toBe(1);
      expect(manifest.recordCounts.merge_redirects).toBe(1);

      // 原子写入：目录内只有成品 zip，无 .tmp 半成品
      const files = readdirSync(backupDir);
      expect(files.filter((f) => f.endsWith(".zip")).length).toBe(1);
      expect(files.some((f) => f.includes(".tmp-"))).toBe(false);

      // 打开 zip 校验快照内容
      const zip = new AdmZip(readFileSync(manifest.path));
      expect(zip.getEntry("database.sqlite")).toBeTruthy();
      expect(zip.getEntry("manifest.json")).toBeTruthy();
      const snapBuffer = Buffer.from(zip.getEntry("database.sqlite")!.getData());
      const snapFile = path.join(backupDir, "snap-check.sqlite");
      writeFileSync(snapFile, snapBuffer);
      const verifyDb = openDatabase(snapFile);
      try {
        const raw = verifyDb
          .prepare("SELECT raw_values FROM import_source_rows WHERE id = 'isr_1'")
          .get() as { raw_values: string };
        expect(raw.raw_values).toContain("wx_wang");
        expect(raw.raw_values).toContain("小红");

        const cfv = verifyDb
          .prepare("SELECT value_text FROM custom_field_values WHERE id = 'cfv_1'")
          .get() as { value_text: string };
        expect(cfv.value_text).toBe("小红书私信");

        const redir = verifyDb
          .prepare("SELECT old_id,new_id FROM merge_redirects WHERE old_id = 'cr_old'")
          .get() as { old_id: string; new_id: string };
        expect(redir.new_id).toBe("cr_a");
      } finally {
        verifyDb.close();
        rmSync(snapFile, { force: true });
      }

      // inspectBackup 可复核同一份成品
      const reread = inspectBackup(manifest.path);
      expect(reread.checksum).toBe(manifest.checksum);
    } finally {
      rmSync(backupDir, { recursive: true, force: true });
      cleanup();
    }
  });

  it("连续两次备份文件名不冲突，均为独立成品", () => {
    const { db, cleanup } = freshTestDb();
    const backupDir = mkdtempSync(path.join(tmpdir(), "cd-bdir-"));
    try {
      seed(db, "2026-10-19T08:00:00.000Z");
      const m1 = createBackup(db, { backupDir });
      const m2 = createBackup(db, { backupDir });
      expect(m1.path).not.toBe(m2.path);
      const zips = readdirSync(backupDir).filter((f) => f.endsWith(".zip"));
      expect(zips.length).toBe(2);
    } finally {
      rmSync(backupDir, { recursive: true, force: true });
      cleanup();
    }
  });

  it("空库备份成功，计数全 0，清单可复核", () => {
    const { db, cleanup } = freshTestDb();
    const backupDir = mkdtempSync(path.join(tmpdir(), "cd-bdir-"));
    try {
      const manifest = createBackup(db, { backupDir });
      // 迁移账本与唯一来源的空配置由建库创建。业务数据表仍应为空。
      expect(manifest.recordCounts.feishu_source).toBe(1);
      expect(db.prepare('SELECT url,synced_at FROM feishu_source').get()).toEqual({url:'',synced_at:null});
      const businessZero = Object.entries(manifest.recordCounts)
        .filter(([t]) => !["schema_migrations","feishu_source"].includes(t))
        .every(([, n]) => n === 0);
      expect(businessZero).toBe(true);
      expect(inspectBackup(manifest.path).checksum).toBe(manifest.checksum);
    } finally {
      rmSync(backupDir, { recursive: true, force: true });
      cleanup();
    }
  });
});
