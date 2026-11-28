/*
 * 数据库连接与迁移运行器。
 * - 每次连接强制 PRAGMA foreign_keys=ON（better-sqlite3 默认关闭，必须显式开启）；
 * - WAL 模式提升本地并发与崩溃恢复；
 * - 迁移编号唯一、串行，写入 schema_migrations；已应用版本不重复执行。
 */

import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { MIGRATION_001_NAME, MIGRATION_001_SQL } from "./migrations/001_init.js";
import { MIGRATION_002_NAME, MIGRATION_002_SQL } from "./migrations/002_extended.js";
import { MIGRATION_003_NAME, MIGRATION_003_SQL } from "./migrations/003_reference_quotes.js";
import { MIGRATION_004_NAME, MIGRATION_004_SQL } from "./migrations/004_perf_indexes.js";
import { MIGRATION_005_NAME, MIGRATION_005_SQL } from "./migrations/005_rd1.js";
import { MIGRATION_006_NAME, MIGRATION_006_SQL } from "./migrations/006_rd1_integrity.js";
import { MIGRATION_007_NAME, MIGRATION_007_SQL } from "./migrations/007_profile_identity.js";
import { MIGRATION_008_NAME, MIGRATION_008_SQL } from "./migrations/008_library_views.js";
import { MIGRATION_009_NAME, MIGRATION_009_SQL } from "./migrations/009_ai_workspace.js";
import { MIGRATION_010_NAME, MIGRATION_010_SQL } from "./migrations/010_ui_drafts.js";
import { MIGRATION_011_NAME, MIGRATION_011_SQL } from "./migrations/011_content_review.js";
import { MIGRATION_012_NAME, MIGRATION_012_SQL } from "./migrations/012_creator_tagging.js";
import { MIGRATION_013_NAME, MIGRATION_013_SQL } from "./migrations/013_feishu_source.js";
import { MIGRATION_014_NAME, MIGRATION_014_SQL } from "./migrations/014_feishu_workbook.js";
import { MIGRATION_015_NAME, MIGRATION_015_SQL } from "./migrations/015_project_sheets.js";
import {normalizeProfile} from '../domain/profile-identity.js';
import { nowIso } from "../domain/ids.js";

export type Db = Database.Database;

interface Migration {
  version: number;
  name: string;
  sql: string;
}

/** 迁移注册表：编号递增；新增迁移在此追加，禁止改已发布迁移。 */
const MIGRATIONS: Migration[] = [
  { version: 1, name: MIGRATION_001_NAME, sql: MIGRATION_001_SQL },
  { version: 2, name: MIGRATION_002_NAME, sql: MIGRATION_002_SQL },
  { version: 3, name: MIGRATION_003_NAME, sql: MIGRATION_003_SQL },
  { version: 4, name: MIGRATION_004_NAME, sql: MIGRATION_004_SQL },
  { version: 5, name: MIGRATION_005_NAME, sql: MIGRATION_005_SQL },
  { version: 6, name: MIGRATION_006_NAME, sql: MIGRATION_006_SQL },
  { version: 7, name: MIGRATION_007_NAME, sql: MIGRATION_007_SQL },
  { version: 8, name: MIGRATION_008_NAME, sql: MIGRATION_008_SQL },
  { version: 9, name: MIGRATION_009_NAME, sql: MIGRATION_009_SQL },
  { version: 10, name: MIGRATION_010_NAME, sql: MIGRATION_010_SQL },
  { version: 11, name: MIGRATION_011_NAME, sql: MIGRATION_011_SQL },
  { version: 12, name: MIGRATION_012_NAME, sql: MIGRATION_012_SQL },
  { version: 13, name: MIGRATION_013_NAME, sql: MIGRATION_013_SQL },
  { version: 14, name: MIGRATION_014_NAME, sql: MIGRATION_014_SQL },
  { version: 15, name: MIGRATION_015_NAME, sql: MIGRATION_015_SQL },
];
export const LATEST_SCHEMA_VERSION=MIGRATIONS[MIGRATIONS.length-1].version;

export function openDatabase(filePath: string): Db {
  if (!filePath.endsWith(":memory:")) {
    mkdirSync(path.dirname(filePath), { recursive: true });
  }
  const db = new Database(filePath);
  db.pragma("foreign_keys = ON");
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  return db;
}

/** 串行执行未应用迁移；每个迁移在独立事务中提交。 */
export function runMigrations(db: Db): number[] {
  db.exec(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );`,
  );
  const applied = new Set(
    db.prepare("SELECT version FROM schema_migrations").all().map((r) => (r as { version: number }).version),
  );
  const appliedNow: number[] = [];
  for (const m of MIGRATIONS) {
    if (applied.has(m.version)) continue;
    // Rebuild constrained tables without rewriting any referencing IDs. Check every FK before commit.
    if (m.version === 5) db.pragma('foreign_keys = OFF');
    const tx = db.transaction(() => {
      db.exec(m.sql);
      if(m.version===7){
        const update=db.prepare('UPDATE platform_accounts SET profile_namespace=?,profile_user_id=? WHERE id=?');
        for(const row of db.prepare('SELECT id,platform,profile_url FROM platform_accounts WHERE profile_url IS NOT NULL').all() as {id:string;platform:string;profile_url:string}[]){
          try{const profile=normalizeProfile(row.profile_url);if(profile.id&&profile.platform===row.platform)update.run(profile.namespace,profile.id,row.id);}catch{/* Retain invalid legacy references for manual correction. */}
        }
      }
      if (m.version === 5 && (db.pragma('foreign_key_check') as unknown[]).length) throw new Error('RD1迁移外键校验失败，已回滚');
      db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
        m.version,
        m.name,
        nowIso(),
      );
    });
    try { tx(); } finally { if (m.version === 5) db.pragma('foreign_keys = ON'); }
    appliedNow.push(m.version);
  }
  return appliedNow;
}

/** 打开正式库并完成迁移。 */
export function openFormalDatabase(filePath: string): Db {
  const db = openDatabase(filePath);
  runMigrations(db);
  return db;
}
