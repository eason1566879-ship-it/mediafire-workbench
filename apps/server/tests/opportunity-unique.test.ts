/*
 * A-02/M-04：项目×达人唯一机会。重复加入定位已有机会，不新建、不重复算人数。
 */

import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDatabase, runMigrations } from "../src/db/connection.js";
import { createCreator } from "../src/services/creator-service.js";
import { createProject } from "../src/services/project-service.js";
import { addToProject, getOpportunityByProjectCreator } from "../src/services/opportunity-service.js";

function freshTestDb() {
  const dir = mkdtempSync(path.join(tmpdir(), "cd-test-"));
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

describe("项目×达人唯一", () => {
  it("重复加入同一达人返回已有机会，created=false，不产生第二条机会", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const creator = createCreator(db, { displayName: "达人X", accounts: [] });
      const project = createProject(db, { name: "项目X" });

      const first = addToProject(db, { projectId: project.id, creatorIds: [creator.id] });
      expect(first[0].created).toBe(true);

      const second = addToProject(db, { projectId: project.id, creatorIds: [creator.id] });
      expect(second[0].created).toBe(false);
      expect(second[0].opportunity.id).toBe(first[0].opportunity.id);

      const rows = db
        .prepare("SELECT id FROM opportunities WHERE project_id = ? AND creator_id = ?")
        .all(project.id, creator.id);
      expect(rows.length).toBe(1);
      expect(getOpportunityByProjectCreator(db, project.id, creator.id)!.id).toBe(
        first[0].opportunity.id,
      );
    } finally {
      cleanup();
    }
  });

  it("同一达人进入两个项目，各自独立机会，互不串项目", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const creator = createCreator(db, { displayName: "山野的风", accounts: [] });
      const p1 = createProject(db, { name: "P1" });
      const p2 = createProject(db, { name: "P2" });
      const r1 = addToProject(db, { projectId: p1.id, creatorIds: [creator.id] });
      const r2 = addToProject(db, { projectId: p2.id, creatorIds: [creator.id] });
      expect(r1[0].opportunity.id).not.toBe(r2[0].opportunity.id);
      const count = db.prepare("SELECT COUNT(*) c FROM opportunities").get() as { c: number };
      expect(count.c).toBe(2);
    } finally {
      cleanup();
    }
  });
});
