import { expect, it, vi } from "vitest";
import { freshTestDb } from "./helpers.js";
import { refreshNextProjectSheet } from "../src/services/project-sheet-refresh.js";

it("自动更新只读取到期的进行中项目，失败后按上次尝试时间退避", async () => {
  const { db, cleanup } = freshTestDb();
  try {
    const now = new Date("2026-11-29T06:00:00.000Z");
    const earlier = "2026-11-29T05:00:00.000Z";
    const project = db.prepare("INSERT INTO projects(id, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)");
    const source = db.prepare(`INSERT INTO project_sheet_sources
      (id,project_id,url,sheet_id,sheet_title,headers_json,mapping_json,rows_json,synced_at,last_attempt_at,version)
      VALUES (?, ?, 'https://example.com','tab','Sheet1','[]','{}','[]', ?, ?, 1)`);
    for (const [id, status, attempt] of [
      ["closed", "archived", earlier], ["fresh", "active", now.toISOString()], ["due", "active", earlier],
    ]) {
      project.run(id, id, status, earlier, earlier);
      source.run(id, id, earlier, attempt);
    }
    const sync = vi.fn(async () => ({sources: [], rows: [], changes: []}));
    expect(await refreshNextProjectSheet(db, now, sync)).toBe(true);
    expect(sync).toHaveBeenCalledWith(db, "due", "due");
    db.prepare("UPDATE project_sheet_sources SET last_error='读取失败',last_attempt_at=? WHERE id='due'").run(now.toISOString());
    expect(await refreshNextProjectSheet(db, now, sync)).toBe(false);
    expect(sync).toHaveBeenCalledTimes(1);
  } finally { cleanup(); }
});
