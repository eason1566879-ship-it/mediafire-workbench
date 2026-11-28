/*
 * 备份服务（M6，L-03/T-22）：一致性单文件备份（.zip = sqlite 快照 + manifest.json）。
 *
 * 边界：
 * - 备份仅本机；不做云同步；模型密钥不入库、不进清单明文（AI 配置由 M7 存放于受限配置）。
 * - 原子写入：先写同名临时文件 → 重开校验校验和与清单 → 同盘改名，绝不直接覆盖成品。
 * - 清单只含版本/时间/校验和/各表计数/来源路径，不含联系人、原始聊天、密钥等业务明文。
 * - 保留最近 N 份成功备份；半成品（.tmp、缺清单/校验失败的 zip）不被列出、不被当作成功备份。
 *
 * 导出的 createBackup 匹配 M2 冻结契约 CreateBackupFn，可供 M3 合并路由在高风险操作前直接调用。
 */

import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import AdmZip from "adm-zip";
import type { Db } from "../db/connection.js";
import { err } from "../domain/errors.js";
import { nowIso } from "../domain/ids.js";
import { BACKUP_DIR } from "../config.js";
import type { BackupManifest } from "./contract.js";

/** 备份包格式版本（不是数据库 schema 版本）；不兼容时恢复方拒绝。 */
export const BACKUP_FORMAT_VERSION = "1";
export const DB_ENTRY = "database.sqlite";
export const MANIFEST_ENTRY = "manifest.json";
/** 托管备份默认保留份数（L-03：日备份保留最近 7 份）。 */
export const DEFAULT_KEEP_RECENT = 7;

/** manifest.json 实际落盘结构（在冻结 BackupManifest 上补充来源与 schema 版本）。 */
export interface BackupManifestFile extends BackupManifest {
  /** 数据库 schema 版本列表（来自 schema_migrations），用于兼容判断。 */
  schemaVersions: number[];
  /** 来源信息：仅记录库文件路径与时间，不含任何业务明文/密钥。 */
  source: {
    dbPath: string;
    appVersion: string;
  };
}

export interface CreateBackupInput {
  /** 显式指定成品路径（用户另存到其他磁盘时使用）；缺省写入托管备份目录。 */
  destinationPath?: string;
  /** 托管备份目录（测试注入临时目录，绝不触碰正式 backups/）。 */
  backupDir?: string;
  /** 保留最近成功份数，默认 7。 */
  keepRecent?: number;
  /** 来源标注（如 "manual" / "pre-merge" / "pre-restore" / "daily"），仅写入清单。 */
  reason?: string;
}

/** 计算 buffer 的 sha256 十六进制校验和。 */
export function sha256Hex(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

/** 枚举用户表（排除 SQLite 内部表），逐表计数；与快照字节一致。 */
export function countAllTables(db: Db): Record<string, number> {
  const tables = db
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
       ORDER BY name`,
    )
    .all() as { name: string }[];
  const counts: Record<string, number> = {};
  for (const { name } of tables) {
    counts[name] = (db.prepare(`SELECT COUNT(*) AS c FROM "${name}"`).get() as { c: number }).c;
  }
  return counts;
}

/** 读取当前库已应用的 schema 版本列表。 */
export function appliedSchemaVersions(db: Db): number[] {
  try {
    const rows = db
      .prepare("SELECT version FROM schema_migrations ORDER BY version")
      .all() as { version: number }[];
    return rows.map((r) => r.version);
  } catch {
    return [];
  }
}

/** 本地时间戳 YYYYMMDD-HHmmss，用于托管文件名。 */
function localTimestamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-` +
    `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  );
}

/** 在目录内生成不冲突的成品文件名。 */
function uniqueManagedPath(dir: string, desired: string): string {
  let candidate = path.join(dir, desired);
  if (!statSafe(candidate)) return candidate;
  const ext = path.extname(desired);
  const stem = ext ? desired.slice(0, -ext.length) : desired;
  for (let i = 2; i < 100; i++) {
    candidate = path.join(dir, `${stem}-${i}${ext}`);
    if (!statSafe(candidate)) return candidate;
  }
  return path.join(dir, `${stem}-${randomBytes(3).toString("hex")}${ext}`);
}

function statSafe(p: string): boolean {
  try {
    statSync(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * 创建一致性备份。
 * 流程：checkpoint 折叠 WAL → serialize 得到一致快照 Buffer → 组 zip → 写临时文件 →
 * 重开临时文件复核校验和/清单 → 同盘改名 → 保留策略清理。任何一步失败都不产生成品。
 */
export function createBackup(db: Db, input: CreateBackupInput = {}): BackupManifest {
  // 先尽力把 WAL 折叠进主库，保证独立快照文件自包含；内存库忽略 checkpoint 错误。
  try {
    db.pragma("wal_checkpoint(TRUNCATE)");
  } catch {
    /* :memory: 或已关闭库时忽略 */
  }

  const snapshot = db.serialize() as Buffer;
  const checksum = sha256Hex(snapshot);
  const recordCounts = countAllTables(db);
  const createdAt = nowIso();

  const manifest: BackupManifestFile = {
    backupVersion: BACKUP_FORMAT_VERSION,
    createdAt,
    recordCounts,
    checksum,
    path: "",
    schemaVersions: appliedSchemaVersions(db),
    source: {
      dbPath: db.name && db.name !== ":memory:" ? db.name : "in-memory",
      appVersion: "0.1.0",
    },
  };
  if (input.reason) {
    (manifest as { reason?: string }).reason = input.reason;
  }

  // 目标目录与成品路径
  let finalPath: string;
  if (input.destinationPath) {
    finalPath = path.resolve(input.destinationPath);
    mkdirSync(path.dirname(finalPath), { recursive: true });
  } else {
    const dir = input.backupDir ?? BACKUP_DIR;
    mkdirSync(dir, { recursive: true });
    const stamp = localTimestamp(new Date());
    finalPath = uniqueManagedPath(dir, `MediaFire-backup-${stamp}-${randomBytes(3).toString("hex")}.zip`);
  }

  // 组 zip：sqlite 快照 + 清单
  const zip = new AdmZip();
  zip.addFile(DB_ENTRY, snapshot);
  zip.addFile(MANIFEST_ENTRY, Buffer.from(JSON.stringify(manifest, null, 2), "utf8"));

  // 原子写入：临时文件 → 校验 → 改名
  const tmpPath = `${finalPath}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  try {
    writeFileSync(tmpPath, zip.toBuffer());
    verifyBackupFile(tmpPath, manifest);
    // Windows 下同目录改名；若目标已存在先移除（成品已复核）
    if (statSafe(finalPath)) rmSync(finalPath, { force: true });
    renameSync(tmpPath, finalPath);
  } catch (e) {
    rmSync(tmpPath, { force: true });
    throw e instanceof Error ? e : new Error("备份写入失败");
  }

  manifest.path = finalPath;

  // 保留策略仅作用于托管目录（显式另存的文件由用户自行管理）
  if (!input.destinationPath) {
    pruneBackups(path.dirname(finalPath), input.keepRecent ?? DEFAULT_KEEP_RECENT);
  }
  return manifest;
}

/**
 * 复核一个已落盘备份文件：能打开 zip、含两个条目、清单可解析、
 * 快照重算校验和与清单一致。失败抛 VALIDATION_ERROR，不触碰当前库。
 */
export function verifyBackupFile(filePath: string, expected?: BackupManifestFile): void {
  let zip: AdmZip;
  try {
    zip = new AdmZip(readFileSync(filePath));
  } catch {
    throw err.validation("备份文件不是有效的压缩包，可能已损坏或被截断", { filePath });
  }
  const dbEntry = zip.getEntry(DB_ENTRY);
  const manifestEntry = zip.getEntry(MANIFEST_ENTRY);
  if (!dbEntry || !manifestEntry) {
    throw err.validation("备份包缺少 sqlite 快照或清单文件，结构不完整（可能被截断）", { filePath });
  }
  let manifest: BackupManifestFile;
  try {
    manifest = JSON.parse(manifestEntry.getData().toString("utf8")) as BackupManifestFile;
  } catch {
    throw err.validation("备份清单无法解析，格式损坏", { filePath });
  }
  const snapshot = dbEntry.getData();
  const actualChecksum = sha256Hex(Buffer.from(snapshot));
  if (actualChecksum !== manifest.checksum) {
    throw err.validation("备份校验值与清单不一致，快照可能已损坏或被篡改", { filePath });
  }
  if (expected && expected.checksum !== manifest.checksum) {
    throw err.validation("备份清单校验值与内存记录不一致", { filePath });
  }
}

/** 读取并复核一个备份文件的清单（不恢复、不触碰当前库）。 */
export function inspectBackup(filePath: string): BackupManifestFile {
  verifyBackupFile(filePath);
  const zip = new AdmZip(readFileSync(filePath));
  const manifest = JSON.parse(
    zip.getEntry(MANIFEST_ENTRY)!.getData().toString("utf8"),
  ) as BackupManifestFile;
  manifest.path = filePath;
  return manifest;
}

/** 列出托管目录内所有可读成功备份，按创建时间倒序；半成品/损坏包跳过。 */
export function listBackups(backupDir: string = BACKUP_DIR): BackupManifestFile[] {
  let names: string[];
  try {
    names = readdirSync(backupDir);
  } catch {
    return [];
  }
  const result: BackupManifestFile[] = [];
  for (const name of names) {
    if (!name.toLowerCase().endsWith(".zip")) continue;
    const full = path.join(backupDir, name);
    try {
      result.push(inspectBackup(full));
    } catch {
      // 半成品/损坏包：不可被读取，跳过且不中断列表
    }
  }
  result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return result;
}

/**
 * 保留最近 keepRecent 份成功备份，删除更旧的成品；同时清理孤儿 .tmp 半成品。
 * 返回被删除的文件路径。只处理目录内托管文件，不递归、不碰其它目录。
 */
export function pruneBackups(backupDir: string, keepRecent: number = DEFAULT_KEEP_RECENT): string[] {
  const deleted: string[] = [];
  let names: string[];
  try {
    names = readdirSync(backupDir);
  } catch {
    return deleted;
  }
  // 清理孤儿临时文件（上次崩溃残留的半成品）
  for (const name of names) {
    if (name.includes(".tmp-")) {
      const full = path.join(backupDir, name);
      rmSync(full, { force: true });
      deleted.push(full);
    }
  }
  const valid = listBackups(backupDir);
  for (const manifest of valid.slice(keepRecent)) {
    rmSync(manifest.path, { force: true });
    deleted.push(manifest.path);
  }
  return deleted;
}

/**
 * 每日首次变更前自动备份钩子（L-03，不创建常驻调度）：
 * 当天尚无成功备份时创建一份；已有则直接返回最近一份。供主控/运行时在写入前调用。
 */
export function ensureDailyBackup(db: Db, input: { backupDir?: string; keepRecent?: number } = {}): BackupManifest {
  const dir = input.backupDir ?? BACKUP_DIR;
  const today = nowIso().slice(0, 10);
  const existing = listBackups(dir).find((m) => m.createdAt.slice(0, 10) === today);
  if (existing) return existing;
  return createBackup(db, { backupDir: dir, keepRecent: input.keepRecent ?? DEFAULT_KEEP_RECENT, reason: "daily" });
}
