/*
 * 恢复服务（M6，L-04/T-22）：校验 → 恢复前自动安全备份 → 写新库并独立验证 → 原子替换 → 失败回滚。
 *
 * 不可破坏条件：
 * - 校验失败（坏校验和/截断/非压缩/版本不符/过新 schema）直接拒绝，当前库一个字节都不改；
 * - 恢复前先自动备份当前数据；安全备份失败则中止，绝不继续覆盖；
 * - 先在暂存库完成迁移、完整性与计数验证，通过后才对正式库做原子改名替换，绝不新旧混写；
 * - 替换后验证失败或异常：回滚到恢复前文件并重新打开，原库可用，不出半恢复；
 * - 进行中互斥：第二个恢复请求被拒绝。
 *
 * 纯服务只依赖注入的 db 与可选 RestoreController（关闭/重开由运行时或测试提供）。
 */

import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import type { Db } from "../db/connection.js";
import { openDatabase, runMigrations } from "../db/connection.js";
import { AppError, ErrorCode, err } from "../domain/errors.js";
import {
  BACKUP_FORMAT_VERSION,
  countAllTables,
  appliedSchemaVersions,
  createBackup,
  inspectBackup,
  type BackupManifestFile,
} from "./backup-service.js";
import type { RestoreResult } from "./contract.js";

/** 运行时/测试提供的连接控制：关闭当前连接、按新路径重开。 */
export interface RestoreController {
  close(): void;
  reopen(livePath: string): Db;
}

/** 恢复进行中互斥（单进程）。 */
let restoreInProgress = false;

export function isRestoreInProgress(): boolean {
  return restoreInProgress;
}

/** 测试专用接缝：手动置位/复位进行中互斥，用于验证并发拒绝分支，生产代码不调用。 */
export function __testSetRestoreInProgress(value: boolean): void {
  restoreInProgress = value;
}

/** 恢复前必须存在的核心表（兼容检查）。 */
const REQUIRED_TABLES = [
  "creators",
  "platform_accounts",
  "contacts",
  "organizations",
  "relationships",
  "projects",
  "opportunities",
  "deliverables",
  "quote_revisions",
  "quote_lines",
  "quote_deliverables",
  "interactions",
  "next_actions",
  "submission_batches",
  "submission_items",
  "submission_item_deliverables",
  "submission_item_feedback",
  "confirmations",
  "confirmation_deliverables",
  "import_batches",
  "idempotency",
];

export interface RestoreOptions {
  /** 安全备份使用的托管目录（测试注入临时目录）。 */
  backupDir?: string;
  /** 连接控制；缺省时用 db 自身 close + openDatabase 重开（仅限文件库）。 */
  controller?: RestoreController;
}

/**
 * 仅校验备份包并返回清单（供确认前预览：时间、记录数）。
 * 不触碰当前库；任何不兼容都抛 VALIDATION_ERROR。
 */
export function previewRestore(backupPath: string, liveDb: Db): BackupManifestFile {
  if (!existsSync(backupPath)) throw err.notFound("备份文件不存在", { backupPath });
  const manifest = inspectBackup(backupPath);
  assertCompatible(manifest, liveDb);
  return manifest;
}

/** 格式版本与 schema 兼容性判断（不打开快照写库）。 */
function assertCompatible(manifest: BackupManifestFile, liveDb: Db): void {
  if (manifest.backupVersion !== BACKUP_FORMAT_VERSION) {
    throw err.validation(`备份格式版本 ${manifest.backupVersion} 与当前程序不兼容（支持 ${BACKUP_FORMAT_VERSION}）`, {
      backupVersion: manifest.backupVersion,
    });
  }
  const liveMax = Math.max(0, ...appliedSchemaVersions(liveDb));
  const backupMax = Math.max(0, ...(manifest.schemaVersions ?? []));
  if (backupMax > liveMax) {
    throw err.validation("备份来自更新版本的数据库，当前程序无法恢复（版本过新）", {
      backupMaxSchema: backupMax,
      currentMaxSchema: liveMax,
    });
  }
}

/**
 * 把备份快照落到临时暂存库并独立验证：迁移、integrity_check、外键检查、清单计数一致。
 * 通过后返回暂存文件路径；全程不碰当前库。
 */
function prepareStaging(backupPath: string, liveDb: Db): { manifest: BackupManifestFile; stagingPath: string } {
  const manifest = inspectBackup(backupPath);
  assertCompatible(manifest, liveDb);

  let zip: AdmZip;
  try {
    zip = new AdmZip(readFileSync(backupPath));
  } catch {
    throw err.validation("备份文件不是有效的压缩包，可能已损坏或被截断", { backupPath });
  }
  const dbEntry = zip.getEntry("database.sqlite");
  if (!dbEntry) {
    throw err.validation("备份包缺少 sqlite 快照，结构不完整（可能被截断）", { backupPath });
  }
  const snapshot = Buffer.from(dbEntry.getData());

  const workDir = mkdtempSync(path.join(tmpdir(), "cd-restore-"));
  const stagingPath = path.join(workDir, "staging.sqlite");
  writeFileSync(stagingPath, snapshot);

  let staging: Db | null = null;
  try {
    staging = openDatabase(stagingPath);

    // 必需表齐全（结构兼容）
    const present = new Set(
      (staging.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map(
        (r) => r.name,
      ),
    );
    const missing = REQUIRED_TABLES.filter((t) => !present.has(t));
    if (missing.length > 0) {
      throw err.validation("备份缺少核心数据表，结构不兼容，拒绝恢复", { missing });
    }

    // 前向迁移旧 schema 到当前版本
    runMigrations(staging);

    // 完整性与外键检查
    const integrity = staging.pragma("integrity_check", { simple: true }) as string;
    if (integrity !== "ok") {
      throw err.validation("备份数据库完整性检查失败，拒绝恢复", { integrity });
    }
    const fkIssues = staging.prepare("PRAGMA foreign_key_check").all();
    if (fkIssues.length > 0) {
      throw err.validation("备份数据库存在外键断裂，拒绝恢复", { issues: fkIssues.length });
    }

    // 清单计数与暂存库一致（迁移新增表除外）
    const stagingCounts = countAllTables(staging);
    for (const [table, expected] of Object.entries(manifest.recordCounts)) {
      const actual = stagingCounts[table];
      if (actual === undefined) {
        throw err.validation("备份清单中的表在暂存库不存在，计数无法核对", { table });
      }
      if (actual !== expected) {
        throw err.validation("备份清单记录数与快照实际计数不一致，拒绝恢复", { table, expected, actual });
      }
    }
  } finally {
    staging?.close();
  }
  return { manifest, stagingPath };
}

/**
 * 执行恢复。匹配冻结契约 RestoreBackupFn（第三参 options 可选，不影响契约赋值）。
 */
export function restoreBackup(
  db: Db,
  input: { backupPath: string; confirm: boolean },
  options: RestoreOptions = {},
): RestoreResult {
  if (restoreInProgress) {
    throw err.state("恢复正在进行中，请等待当前恢复完成后再试");
  }
  if (input.confirm !== true) {
    throw err.validation("恢复属于高风险覆盖操作，必须显式确认", { field: "confirm" });
  }
  if (!input.backupPath || !existsSync(input.backupPath)) {
    throw err.notFound("备份文件不存在", { backupPath: input.backupPath });
  }
  const livePath = db.name;
  if (!livePath || livePath === ":memory:") {
    throw err.validation("当前为内存库，不支持文件级恢复替换");
  }

  // 阶段 1：纯校验 + 暂存验证（当前库零改动）
  const { manifest, stagingPath } = prepareStaging(input.backupPath, db);

  // 阶段 2：恢复前自动安全备份当前数据；失败则中止，绝不继续覆盖
  const safety = createBackup(db, { backupDir: options.backupDir, reason: "pre-restore" });

  restoreInProgress = true;
  const controller: RestoreController =
    options.controller ?? { close: () => db.close(), reopen: (p) => openDatabase(p) };

  const rollbackPath = `${livePath}.rollback-${process.pid}-${Math.random().toString(16).slice(2, 8)}`;
  const stageNextToLive = `${livePath}.stage-${process.pid}-${Math.random().toString(16).slice(2, 8)}`;
  let reopened: Db | null = null;

  const cleanupTemp = () => {
    rmSync(stagingPath, { force: true });
    rmSync(path.dirname(stagingPath), { recursive: true, force: true });
    rmSync(stageNextToLive, { force: true });
  };

  try {
    // 阶段 3：关闭连接 → 原库改名保留为回滚件 → 暂存原子改名替换（同目录，不新旧混写）
    controller.close();
    renameSync(livePath, rollbackPath);
    removeSidecars(livePath);
    copyFileSync(stagingPath, stageNextToLive);
    renameSync(stageNextToLive, livePath);

    // 阶段 4：重开并在新库上验证（完整性、清单计数）
    reopened = controller.reopen(livePath);
    reopened.pragma("foreign_keys = ON");
    runMigrations(reopened);
    const integrity = reopened.pragma("integrity_check", { simple: true }) as string;
    if (integrity !== "ok") {
      throw err.validation("替换后新库完整性检查失败，正在回滚", { integrity });
    }
    const finalCounts = countAllTables(reopened);
    for (const [table, expected] of Object.entries(manifest.recordCounts)) {
      if (finalCounts[table] !== expected) {
        throw err.validation("替换后记录数与备份不一致，正在回滚", { table, expected, actual: finalCounts[table] });
      }
    }

    // 成功：清理回滚件与临时文件
    rmSync(rollbackPath, { force: true });
    cleanupTemp();
    return { restored: true, backupManifest: manifest, recordCounts: finalCounts };
  } catch (e) {
    // 阶段 5：失败回滚——恢复原文件、重开，原库可用
    try {
      reopened?.close();
    } catch {
      /* 忽略 */
    }
    try {
      if (existsSync(rollbackPath)) {
        removeSidecars(livePath);
        if (existsSync(livePath)) rmSync(livePath, { force: true });
        renameSync(rollbackPath, livePath);
        controller.reopen(livePath);
      }
    } catch (rollbackErr) {
      // 回滚本身失败：安全备份 zip 仍在，向上报告（INTERNAL，不泄漏堆栈给客户端之外）
      throw new AppError(
        ErrorCode.INTERNAL,
        `恢复失败且自动回滚未完成；当前数据可由恢复前安全备份手动还原（${safety.path}）`,
        {
          original: e instanceof Error ? e.message : String(e),
          rollbackError: rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr),
        },
      );
    }
    cleanupTemp();
    throw e instanceof Error ? e : new Error("恢复失败");
  } finally {
    restoreInProgress = false;
  }
}

/** 清理 WAL/SHM 旁车文件。 */
function removeSidecars(livePath: string): void {
  for (const suffix of ["-wal", "-shm"]) {
    const p = `${livePath}${suffix}`;
    if (existsSync(p)) rmSync(p, { force: true });
  }
}

/** 列出目录内文件（路由层复用；目录不存在返回空）。 */
export function listDirSafe(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}
