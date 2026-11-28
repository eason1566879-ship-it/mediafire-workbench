/*
 * 运行时数据库装配：正式库惰性打开并完成迁移；测试直接向服务传独立临时库。
 */

import type { Db } from "./connection.js";
import { openFormalDatabase, openDatabase, runMigrations, LATEST_SCHEMA_VERSION } from "./connection.js";
import { FORMAL_DB_PATH, DATA_DIR } from "../config.js";
import { existsSync } from 'node:fs';
import { createWorkspaceBackup, recoverWorkspace, workspacePaths } from '../services/rd1-storage.js';
import { err } from '../domain/errors.js';
import { interruptAnalysisRuns } from '../services/ai-creator-analysis.js';
import { interruptAiChats } from '../services/ai-library-chat.js';
import { interruptContentReviews } from '../services/content-review.js';
import { interruptTagRuns } from '../services/creator-tagging.js';

let formalDb: Db | null = null;

export function getFormalDb(): Db {
  if (!formalDb) {
    const paths=workspacePaths(DATA_DIR);
    recoverWorkspace(paths);
    const existing=existsSync(FORMAL_DB_PATH);
    const db=openDatabase(FORMAL_DB_PATH);
    try {
      const hasVersions=db.prepare("SELECT 1 FROM sqlite_master WHERE name='schema_migrations'").get();
      const version=hasVersions?(db.prepare('SELECT COALESCE(MAX(version),0) n FROM schema_migrations').get() as {n:number}).n:0;
      if(version>LATEST_SCHEMA_VERSION)throw err.state('数据来自更新版本，请使用相同或更新的程序打开');
      if(existing&&version<5){
        if(process.env.CREATORDESK_ALLOW_UPGRADE!=='1')throw err.state('检测到旧版本资料。请先在隔离副本完成迁移核对；未授权不会升级当前资料目录。');
        createWorkspaceBackup(db,paths,'pre-migration');
      }
      if(existing&&version>=5&&version<LATEST_SCHEMA_VERSION)createWorkspaceBackup(db,paths,'pre-migration');
      runMigrations(db);
      interruptAnalysisRuns(db);
      interruptAiChats(db);
      interruptContentReviews(db);
      interruptTagRuns(db);
      formalDb=db;
    } catch(e) {db.close();throw e;}
  }
  return formalDb;
}

/** Used only while the verified restore controller owns the journal/switch. */
export function reopenFormalDbAfterRestore():Db {
  if(formalDb)formalDb.close();
  formalDb=openFormalDatabase(FORMAL_DB_PATH);
  interruptAnalysisRuns(formalDb);
  interruptAiChats(formalDb);
  interruptContentReviews(formalDb);
  interruptTagRuns(formalDb);
  return formalDb;
}

export function closeFormalDb(): void {
  if (formalDb) {
    formalDb.close();
    formalDb = null;
  }
}
