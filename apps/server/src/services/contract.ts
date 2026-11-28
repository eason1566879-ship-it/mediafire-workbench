/*
 * M2 冻结契约：下列三类服务的签名/DTO/错误类型在此固化，供 M3（导入/合并）、M6（备份恢复）引用。
 * M2 不实现其业务逻辑；此处仅给出类型与契约说明，避免后续模块各自发明同义接口。
 *
 * - 导入预览/提交：归属 M3（W1）；M2 仅建 import_batches 表与幂等位。
 * - 合并达人：归属 M3（W1），且必须在 M6 备份核心就绪后才能接入正式数据（DEV-02/DEV-03）。
 * - 备份/恢复：归属 M6（单一数据安全所有者）；M2 仅冻结签名与错误语义。
 */

import type { Db } from "../db/connection.js";

/* ==================== 导入预览 / 提交（M3） ==================== */

export interface ImportPreviewRow {
  rowNo: number;
  classification: "new" | "match" | "suspected_duplicate" | "unchanged" | "error";
  fields: Record<string, unknown>;
  errors?: string[];
}

export interface ImportPreviewDTO {
  previewId: string;
  fileName: string | null;
  sheetName: string | null;
  rows: ImportPreviewRow[];
}

export interface ImportCommitResult {
  created: number;
  updated: number;
  skipped: number;
  errors: { rowNo: number; reason: string }[];
}

/** M3 实现：文件解析结果 + 映射 + 冲突决定 → 逐行分类预览（不落正式数据）。 */
export type PreviewImportFn = (
  db: Db,
  input: {
    fileName?: string;
    sheetName?: string;
    headerRow?: number;
    mapping: Record<string, string>;
    rows: Record<string, unknown>[];
  },
) => ImportPreviewDTO;

/** M3 实现：选中有效行，一次事务提交，幂等键防重复提交（I-05）。 */
export type CommitImportFn = (
  db: Db,
  input: { previewId: string; selectedRowNos: number[]; idempotencyKey?: string },
) => ImportCommitResult;

/* ==================== 合并达人（M3，备份就绪后接入） ==================== */

export interface MergeConflict {
  field: string;
  targetValue: unknown;
  sourceValue: unknown;
  chosen: "target" | "source";
}

export interface MergePreviewDTO {
  targetCreatorId: string;
  sourceCreatorId: string;
  accounts: { target: number; source: number };
  contacts: number;
  projectRefs: { projectId: string; opportunityId: string }[];
  conflicts: MergeConflict[];
}

export interface MergeResult {
  targetCreatorId: string;
  mergedSourceCreatorId: string;
  /** 旧 ID → 主记录重定向映射，历史快照不改写（I-06） */
  redirects: Record<string, string>;
}

/** M3 实现：并列双方资料/账号/联系人/项目引用与冲突；冲突未解决不得执行。 */
export type PreviewMergeFn = (
  db: Db,
  input: { sourceCreatorId: string; targetCreatorId: string },
) => MergePreviewDTO;

/** M3 实现：事务合并；开始前必须自动备份（M6）；失败整体回滚，不丢任一份报价/提报。 */
export type MergeCreatorsFn = (
  db: Db,
  input: {
    sourceCreatorId: string;
    targetCreatorId: string;
    conflictChoices: MergeConflict[];
    dataVersion: number;
    idempotencyKey?: string;
  },
) => MergeResult;

/* ==================== 备份 / 恢复（M6） ==================== */

export interface BackupManifest {
  backupVersion: string;
  createdAt: string;
  recordCounts: Record<string, number>;
  checksum: string;
  path: string;
}

export interface RestoreResult {
  restored: boolean;
  backupManifest: BackupManifest;
  recordCounts: Record<string, number>;
}

/** M6 实现：一致性数据库快照 + 清单 + 校验；密钥不进备份；日备份保留 7 份。 */
export type CreateBackupFn = (db: Db, input: { destinationPath?: string }) => BackupManifest;

/** M6 实现：校验格式/校验值/版本兼容 → 先备份当前 → 显式确认 → 恢复 → 完整性检查；失败原库可用，不出半恢复。 */
export type RestoreBackupFn = (
  db: Db,
  input: { backupPath: string; confirm: boolean },
) => RestoreResult;
