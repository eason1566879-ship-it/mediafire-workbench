/*
 * T-10 前半（H-02）：外部达人直接加入项目（同一实体、临时标记）；
 * 同平台主页链接重复加入定位已有、不新建；提升入库仅改资产状态，ID 不变。
 * 提升入库由 W1 资产模块 promoteToLibrary 承担，本测试只读复用。
 */

import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDatabase, runMigrations } from "../src/db/connection.js";
import { createProject } from "../src/services/project-service.js";
import { getOpportunityByProjectCreator } from "../src/services/opportunity-service.js";
import { getCreator } from "../src/services/creator-service.js";
import { promoteToLibrary } from "../src/services/contact-service.js";
import { addExternalCreatorToProject } from "../src/services/opportunity-lifecycle-service.js";

function freshTestDb() {
  const dir = mkdtempSync(path.join(tmpdir(), "cd-tmp-"));
  const file = path.join(dir, "test.sqlite");
  const db = openDatabase(file);
  runMigrations(db);
  return { db, cleanup: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

describe("T-10 外部临时达人直接加入", () => {
  it("无链接外部达人直接加入：临时标记，同一实体", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const project = createProject(db, { name: "外部达人项目" });
      const { creator, opportunity, created } = addExternalCreatorToProject(db, {
        projectId: project.id,
        displayName: "客户点名的新达人",
        source: "客户点名",
      });
      expect(created).toBe(true);
      expect(creator.assetStatus).toBe("temporary");
      expect(opportunity.projectId).toBe(project.id);
      expect(getOpportunityByProjectCreator(db, project.id, creator.id)!.id).toBe(opportunity.id);
    } finally {
      cleanup();
    }
  });

  it("同平台主页链接重复加入定位已有主体，不新建", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const project = createProject(db, { name: "去重项目" });
      const first = addExternalCreatorToProject(db, {
        projectId: project.id,
        displayName: "阿橙",
        platform: "xiaohongshu",
        profileUrl: "https://www.xiaohongshu.com/user/abc123",
      });
      expect(first.created).toBe(true);

      const second = addExternalCreatorToProject(db, {
        projectId: project.id,
        displayName: "阿橙（改名录入）",
        platform: "xiaohongshu",
        profileUrl: "https://www.xiaohongshu.com/user/abc123/", // 末尾斜杠归一
      });
      expect(second.created).toBe(false);
      expect(second.creator.id).toBe(first.creator.id);
      expect(second.opportunity.id).toBe(first.opportunity.id);
    } finally {
      cleanup();
    }
  });

  it("提升入库仅改 asset_status，内部 ID/机会不变", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const project = createProject(db, { name: "提升项目" });
      const { creator, opportunity } = addExternalCreatorToProject(db, {
        projectId: project.id,
        displayName: "待提升达人",
      });
      expect(creator.assetStatus).toBe("temporary");

      const promoted = promoteToLibrary(db, creator.id);
      expect(promoted.id).toBe(creator.id);
      expect(promoted.assetStatus).toBe("library");
      // 机会仍指向同一主体
      expect(getOpportunityByProjectCreator(db, project.id, promoted.id)!.id).toBe(opportunity.id);
    } finally {
      cleanup();
    }
  });
});
