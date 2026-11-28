/*
 * T-07 后半 人工合并（I-06）：
 * - 预览并列双方资料/账号/项目引用/冲突；冲突未解决不执行；
 * - 事务合并 + merge_redirects 重定向 + merge_audit 审计；历史机会/报价不丢、快照不改写；
 * - 注入 createBackup 桩验证逻辑；无备份注入（正式路由）明确阻断且不改数据；
 * - 失败整体回滚，原状保留。
 */
import { describe, it, expect, vi } from "vitest";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { freshTestDb } from "./helpers.js";
import { createCreator } from "../src/services/creator-service.js";
import { createContact, linkRelationship } from "../src/services/contact-service.js";
import { previewMerge, mergeCreators, type CreateBackupFn } from "../src/services/merge-service.js";
import { createBackup as realBackup } from "../src/services/backup-service.js";

function seedProject(db: any, name: string): string {
  const id = "prj_" + Math.random().toString(36).slice(2, 8);
  db.prepare(
    `INSERT INTO projects (id, name, platforms, status, created_at, updated_at) VALUES (?, ?, '[]', 'active', ?, ?)`,
  ).run(id, name, new Date().toISOString(), new Date().toISOString());
  return id;
}

function seedOpportunity(db: any, projectId: string, creatorId: string): string {
  const id = "opp_" + Math.random().toString(36).slice(2, 8);
  db.prepare(
    `INSERT INTO opportunities (id, project_id, creator_id, communication_status, created_at, updated_at)
     VALUES (?, ?, ?, 'to_contact', ?, ?)`,
  ).run(id, projectId, creatorId, new Date().toISOString(), new Date().toISOString());
  return id;
}

function seedQuote(db: any, opportunityId: string): string {
  const id = "q_" + Math.random().toString(36).slice(2, 8);
  db.prepare(
    `INSERT INTO quote_revisions (id, opportunity_id, revision_no, provider_name, pricing_mode, package_amount_cents, currency, created_at)
     VALUES (?, ?, 1, 'provider', 'package', 120000, 'CNY', ?)`,
  ).run(id, opportunityId, new Date().toISOString());
  return id;
}

describe("T-07 合并预览", () => {
  it("并列双方资料/账号/项目引用，冲突字段列出且未选择", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const source = createCreator(db, {
        displayName: "源达人",
        note: "源备注",
        accounts: [{ platform: "douyin", platformUserId: "dy_s", nickname: "源" }],
      });
      const target = createCreator(db, {
        displayName: "主达人",
        note: "主备注",
        accounts: [{ platform: "xiaohongshu", platformUserId: "xhs_t", nickname: "主" }],
      });
      const prj = seedProject(db, "项目A");
      seedOpportunity(db, prj, source.id);

      const preview = previewMerge(db, { sourceCreatorId: source.id, targetCreatorId: target.id });
      expect(preview.accounts).toEqual({ target: 1, source: 1 });
      expect(preview.projectRefs.some((r) => r.side === "source")).toBe(true);
      const noteConflict = preview.conflicts.find((c) => c.field === "note")!;
      expect(noteConflict.chosen).toBeNull();
      expect(noteConflict.sourceValue).toBe("源备注");
      expect(noteConflict.targetValue).toBe("主备注");
    } finally {
      cleanup();
    }
  });
});

describe("T-07 合并提交（注入备份桩）", () => {
  it("冲突选择源侧→主记录取源值；账号/关系/机会迁移；写重定向与审计；报价不丢", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const backup = vi.fn(() => ({ path: "tmp.zip", manifest: { ok: true } }));
      const source = createCreator(db, {
        displayName: "共用名",
        note: "源备注",
        tags: ["同标签"],
        accounts: [{ platform: "douyin", platformUserId: "dy_s", nickname: "源" }],
      });
      const target = createCreator(db, {
        displayName: "共用名",
        note: "主备注",
        tags: ["同标签"],
        accounts: [{ platform: "xiaohongshu", platformUserId: "xhs_t", nickname: "主" }],
      });
      const contact = createContact(db, { name: "王姐", wechat: "wang_demo" });
      linkRelationship(db, { creatorId: source.id, contactId: contact.id, role: "商务" });

      const prj = seedProject(db, "跨项目");
      const oppId = seedOpportunity(db, prj, source.id);
      const quoteId = seedQuote(db, oppId);

      const result = mergeCreators(db, {
        sourceCreatorId: source.id,
        targetCreatorId: target.id,
        conflictChoices: [
          { field: "displayName", chosen: "target" },
          { field: "type", chosen: "target" },
          { field: "aliases", chosen: "target" },
          { field: "tags", chosen: "target" },
          { field: "note", chosen: "source" },
          { field: "source", chosen: "target" },
        ],
        idempotencyKey: "mg-1",
        createBackup: backup,
      });

      expect(backup).toHaveBeenCalledTimes(1);
      expect(result.redirects[source.id]).toBe(target.id);

      // 主记录采用源备注
      const targetRow = db.prepare("SELECT note FROM creators WHERE id = ?").get(target.id) as { note: string };
      expect(targetRow.note).toBe("源备注");

      // 源账号迁到主记录，源主体归档保留
      const moved = db
        .prepare("SELECT creator_id FROM platform_accounts WHERE platform_user_id = 'dy_s'")
        .get() as { creator_id: string };
      expect(moved.creator_id).toBe(target.id);
      const archived = db.prepare("SELECT archived FROM creators WHERE id = ?").get(source.id) as { archived: number };
      expect(archived.archived).toBe(1);

      // 关系迁移
      const rel = db.prepare("SELECT creator_id FROM relationships WHERE contact_id = ?").get(contact.id) as { creator_id: string };
      expect(rel.creator_id).toBe(target.id);

      // 机会迁移、报价不丢
      const movedOpp = db.prepare("SELECT creator_id FROM opportunities WHERE id = ?").get(oppId) as { creator_id: string };
      expect(movedOpp.creator_id).toBe(target.id);
      const quote = db.prepare("SELECT id FROM quote_revisions WHERE id = ?").get(quoteId) as { id: string };
      expect(quote.id).toBe(quoteId);

      // 重定向与审计
      const redir = db.prepare("SELECT new_id FROM merge_redirects WHERE old_id = ?").get(source.id) as { new_id: string };
      expect(redir.new_id).toBe(target.id);
      const audit = db.prepare("SELECT COUNT(*) c FROM merge_audit WHERE source_creator_id = ?").get(source.id) as { c: number };
      expect(audit.c).toBe(1);
    } finally {
      cleanup();
    }
  });

  it("真实 M6 备份（隔离临时目录）→ 备份落盘 → 合并成功，重定向/审计写入", () => {
    const backupDir = mkdtempSync(path.join(process.env.TMPDIR ?? process.env.TEMP ?? "/tmp", "mg-bak-"));
    try {
      const { db, cleanup } = freshTestDb();
      try {
        const createBackup: CreateBackupFn = (d) => {
          const manifest = realBackup(d, { backupDir, reason: "pre-merge" });
          return { path: manifest.path, manifest };
        };
        const source = createCreator(db, {
          displayName: "备份源",
          note: "源备注",
          accounts: [{ platform: "douyin", platformUserId: "dy_bk", nickname: "源" }],
        });
        const target = createCreator(db, {
          displayName: "备份主",
          note: "主备注",
          accounts: [{ platform: "xiaohongshu", platformUserId: "xhs_bk", nickname: "主" }],
        });

        const result = mergeCreators(db, {
          sourceCreatorId: source.id,
          targetCreatorId: target.id,
          conflictChoices: [
            { field: "displayName", chosen: "target" },
            { field: "type", chosen: "target" },
            { field: "aliases", chosen: "target" },
            { field: "tags", chosen: "target" },
            { field: "note", chosen: "target" },
            { field: "source", chosen: "target" },
          ],
          idempotencyKey: "mg-real-backup",
          createBackup,
        });

        // 备份真实落盘（zip 可读取）
        const zips = readdirSync(backupDir).filter((n) => n.endsWith(".zip"));
        expect(zips.length).toBe(1);
        expect(existsSync(path.join(backupDir, zips[0]))).toBe(true);

        expect(result.redirects[source.id]).toBe(target.id);
        const moved = db
          .prepare("SELECT creator_id FROM platform_accounts WHERE platform_user_id = 'dy_bk'")
          .get() as { creator_id: string };
        expect(moved.creator_id).toBe(target.id);
        expect(
          (db.prepare("SELECT COUNT(*) c FROM merge_redirects WHERE old_id = ?").get(source.id) as { c: number }).c,
        ).toBe(1);
        expect(
          (db.prepare("SELECT COUNT(*) c FROM merge_audit WHERE source_creator_id = ?").get(source.id) as { c: number }).c,
        ).toBe(1);
      } finally {
        cleanup();
      }
    } finally {
      rmSync(backupDir, { recursive: true, force: true });
    }
  });

  it("未解决冲突 → 拒绝执行，原状保留（无归档/重定向/审计）", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const backup = vi.fn(() => ({ path: "tmp.zip", manifest: {} }));
      const source = createCreator(db, { displayName: "源", note: "源备注" });
      const target = createCreator(db, { displayName: "主", note: "主备注" });

      expect(() =>
        mergeCreators(db, {
          sourceCreatorId: source.id,
          targetCreatorId: target.id,
          conflictChoices: [], // note 冲突未选择
          createBackup: backup,
        }),
      ).toThrow(/冲突/);

      expect(backup).not.toHaveBeenCalled(); // 冲突阶段就拦截，备份都不触发
      const src = db.prepare("SELECT archived, note FROM creators WHERE id = ?").get(source.id) as { archived: number; note: string };
      expect(src.archived).toBe(0);
      expect(src.note).toBe("源备注");
      expect((db.prepare("SELECT COUNT(*) c FROM merge_redirects").get() as { c: number }).c).toBe(0);
      expect((db.prepare("SELECT COUNT(*) c FROM merge_audit").get() as { c: number }).c).toBe(0);
    } finally {
      cleanup();
    }
  });

  it("正式路由未注入备份 → 明确阻断，不改正式数据", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const source = createCreator(db, { displayName: "源" });
      const target = createCreator(db, { displayName: "主" });
      expect(() =>
        mergeCreators(db, {
          sourceCreatorId: source.id,
          targetCreatorId: target.id,
          conflictChoices: [],
          // 不提供 createBackup
        }),
      ).toThrow(/备份/);
      const src = db.prepare("SELECT archived FROM creators WHERE id = ?").get(source.id) as { archived: number };
      expect(src.archived).toBe(0);
      expect((db.prepare("SELECT COUNT(*) c FROM merge_redirects").get() as { c: number }).c).toBe(0);
    } finally {
      cleanup();
    }
  });

  it("同项目双机会须显式选择保留方；未选择拒绝", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const backup = vi.fn(() => ({ path: "tmp.zip", manifest: {} }));
      const source = createCreator(db, { displayName: "源" });
      const target = createCreator(db, { displayName: "主" });
      const prj = seedProject(db, "同一项目");
      const sourceOpp = seedOpportunity(db, prj, source.id);
      seedOpportunity(db, prj, target.id);

      expect(() =>
        mergeCreators(db, {
          sourceCreatorId: source.id,
          targetCreatorId: target.id,
          conflictChoices: [],
          createBackup: backup,
        }),
      ).toThrow(/双机会|保留/);
      // 两个机会都还在
      expect(
        (db.prepare("SELECT COUNT(*) c FROM opportunities WHERE project_id = ?").get(prj) as { c: number }).c,
      ).toBe(2);
    } finally {
      cleanup();
    }
  });
});
