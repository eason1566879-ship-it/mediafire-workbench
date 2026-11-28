/*
 * M6 运行时衔接：启动校验、正式库恢复控制器、优雅退出钩子、备份状态装配。
 * 只读复用 db/runtime、config；不修改正式库格式，不触碰 M3/M4/M5 业务代码。
 *
 * 安全（L-02）：本模块只记录路径、版本、计数等非敏感元数据；
 * 不输出联系方式、原始聊天、API 密钥到日志或状态响应。
 */

import { getFormalDb, closeFormalDb } from "../db/runtime.js";
import { FORMAL_DB_PATH, DATA_DIR, BACKUP_DIR } from "../config.js";
import { listBackups, appliedSchemaVersions, type BackupManifestFile } from "./backup-service.js";
import { isRestoreInProgress, type RestoreController } from "./restore-service.js";

export interface StartupCheck {
  ok: boolean;
  integrity: string;
  schemaVersions: number[];
  dbPath: string;
  dataDir: string;
  backupDir: string;
}

/** 启动校验：库可打开、迁移已完成、完整性 ok。由路由在首次需要时调用。 */
export function startupCheck(): StartupCheck {
  const db = getFormalDb();
  const integrity = String(db.pragma("integrity_check", { simple: true }));
  return {
    ok: integrity === "ok",
    integrity,
    schemaVersions: appliedSchemaVersions(db),
    dbPath: FORMAL_DB_PATH,
    dataDir: DATA_DIR,
    backupDir: BACKUP_DIR,
  };
}

/**
 * 正式库恢复控制器：关闭缓存连接 → 文件替换后由 getFormalDb() 惰性重开并回填缓存。
 * 这样恢复后路由继续通过 getFormalDb() 取到新库，不产生第二条游离连接。
 */
export const runtimeRestoreController: RestoreController = {
  close: () => closeFormalDb(),
  reopen: () => getFormalDb(),
};

export interface BackupStatus {
  dataDir: string;
  backupDir: string;
  dbPath: string;
  /** 仅本机回环（L-02），不开放局域网/公网。 */
  listenHost: string;
  schemaVersions: number[];
  restoreInProgress: boolean;
  lastBackup: BackupManifestFile | null;
}

/** 装配设置页状态：目录位置、最近备份、恢复是否进行中。不含任何业务明文。 */
export function backupStatus(): BackupStatus {
  const db = getFormalDb();
  const last = listBackups(BACKUP_DIR)[0] ?? null;
  return {
    dataDir: DATA_DIR,
    backupDir: BACKUP_DIR,
    dbPath: FORMAL_DB_PATH,
    listenHost: "127.0.0.1",
    schemaVersions: appliedSchemaVersions(db),
    restoreInProgress: isRestoreInProgress(),
    lastBackup: last,
  };
}

let shutdownHookInstalled = false;

/**
 * 优雅退出钩子：进程结束前关闭正式连接（index.ts 的 server.close 负责停服）。
 * 幂等，只注册一次；重复调用无副作用。
 */
export function installShutdownHook(): void {
  if (shutdownHookInstalled) return;
  shutdownHookInstalled = true;
  const closeDb = () => {
    try {
      closeFormalDb();
    } catch {
      /* 关闭失败不阻断退出 */
    }
  };
  process.once("SIGINT", closeDb);
  process.once("SIGTERM", closeDb);
}
