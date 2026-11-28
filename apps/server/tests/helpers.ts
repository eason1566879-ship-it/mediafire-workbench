/* 测试公共装配：隔离临时库，用后删除，绝不触碰正式库。 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDatabase, runMigrations, type Db } from "../src/db/connection.js";

export function freshTestDb(): { db: Db; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "cd-m3-"));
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
