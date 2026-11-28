/*
 * W6（M6 备份 / 恢复 / 安全）专用路由。
 * 本文件仅由 M6 所有者写入；其它 Agent 只读，禁止修改。
 * 高风险（恢复）：必须先校验、原子替换、失败可回滚；进行中拒绝第二个恢复请求。
 * 路径约定（仅本文件可注册，统一前缀 /api）：
 *   POST /backup                 一键创建备份（成功才返回路径/时间/计数）
 *   GET  /backups                列出最近成功备份（半成品/损坏包不出现）
 *   GET  /backups/:id/preview    恢复前只校验并返回清单，不改动当前库
 *   POST /backups/:id/restore    校验后恢复（body.confirm=true 显式确认；恢复前自动安全备份）
 *   POST /restore-upload         选择本机其它位置的备份包并校验/恢复（multipart）
 *   GET  /backup/status          数据/备份目录、最近备份、恢复进行中、回环说明
 *
 * 安全（L-02/L-03）：日志只记录文件名与计数，不打印联系方式、原始聊天、密钥。
 */
import { Router } from "express";
import multer from "multer";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { getFormalDb } from "../../db/runtime.js";
import { BACKUP_DIR } from "../../config.js";
import { createBackup, listBackups } from "../../services/backup-service.js";
import { restoreBackup, previewRestore } from "../../services/restore-service.js";
import {
  runtimeRestoreController,
  backupStatus,
  startupCheck,
  installShutdownHook,
} from "../../services/backup-runtime.js";
import { err } from "../../domain/errors.js";

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

/** 防止路径穿越：:id 只允许文件名字符，且解析后必须仍在备份目录内。 */
function resolveBackupName(id: string): string {
  if (!/^[\w.-]+\.zip$/i.test(id)) {
    throw err.validation("备份文件名非法", { id });
  }
  const full = path.join(BACKUP_DIR, id);
  const normalized = path.normalize(full);
  if (!normalized.startsWith(path.normalize(BACKUP_DIR + path.sep))) {
    throw err.validation("禁止访问备份目录之外的文件");
  }
  return normalized;
}

export function createW6Router(): Router {
  const router = Router();
  installShutdownHook();

  /* ---------- 一键备份 ---------- */
  router.post("/backup", (_req, res, next) => {
    try {
      const manifest = createBackup(getFormalDb(), {
        backupDir: BACKUP_DIR,
        keepRecent: 7,
        reason: "manual",
      });
      // 日志仅记录文件名与总计数，不含任何业务明文
      const total = Object.values(manifest.recordCounts).reduce((a, b) => a + b, 0);
      console.log(`[backup] 成功：${path.basename(manifest.path)}，共 ${total} 行`);
      res.status(201).json(manifest);
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 最近备份列表 ---------- */
  router.get("/backups", (_req, res, next) => {
    try {
      res.json(listBackups(BACKUP_DIR) ?? []);
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 恢复前预览（只校验，不改动） ---------- */
  router.get("/backups/:id/preview", (req, res, next) => {
    try {
      const full = resolveBackupName(req.params.id);
      if (!existsSync(full)) throw err.notFound("备份文件不存在", { id: req.params.id });
      const manifest = previewRestore(full, getFormalDb());
      res.json(manifest);
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 恢复（显式确认 + 恢复前自动安全备份） ---------- */
  router.post("/backups/:id/restore", (req, res, next) => {
    try {
      const full = resolveBackupName(req.params.id);
      if (!existsSync(full)) throw err.notFound("备份文件不存在", { id: req.params.id });
      const result = restoreBackup(
        getFormalDb(),
        { backupPath: full, confirm: req.body?.confirm === true },
        { backupDir: BACKUP_DIR, controller: runtimeRestoreController },
      );
      console.log(`[restore] 完成：${path.basename(full)}`);
      res.json(result);
    } catch (e) {
      next(e);
    }
  });

  /* ---------- 选择本机其它位置备份包上传（仅本机，不落云） ---------- */
  router.post("/restore-upload", upload.single("backupFile"), (req, res, next) => {
    let tempPath: string | null = null;
    try {
      if (!req.file) {
        throw err.validation("请选择备份文件（.zip）");
      }
      tempPath = path.join(tmpdir(), `cd-restore-${randomBytes(6).toString("hex")}.zip`);
      writeFileSync(tempPath, req.file.buffer);

      // 先纯校验/预览；未显式确认时只返回清单，不改动当前库
      const manifest = previewRestore(tempPath, getFormalDb());
      if (req.body?.confirm !== true) {
        return res.json({ validated: true, manifest, restored: false });
      }
      const result = restoreBackup(
        getFormalDb(),
        { backupPath: tempPath, confirm: true },
        { backupDir: BACKUP_DIR, controller: runtimeRestoreController },
      );
      res.json(result);
    } catch (e) {
      next(e);
    } finally {
      if (tempPath) rmSync(tempPath, { force: true });
    }
  });

  /* ---------- 备份/数据目录与状态 ---------- */
  router.get("/backup/status", (_req, res, next) => {
    try {
      const startup = startupCheck();
      res.json({ ...backupStatus(), startup });
    } catch (e) {
      next(e);
    }
  });

  return router;
}
