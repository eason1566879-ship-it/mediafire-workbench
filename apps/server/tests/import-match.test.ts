/*
 * T-07 前半 匹配口径（I-04）：
 * - 同平台稳定 ID = 确定匹配；规范化主页 = 高可信匹配；
 * - 同名 / 同手机微信 = 仅疑似，不自动合并；
 * - 两个强身份字段冲突 = 阻止该行。
 * 预览不写正式数据。
 */
import { describe, it, expect } from "vitest";
import { freshTestDb } from "./helpers.js";
import { createCreator } from "../src/services/creator-service.js";
import { createContact } from "../src/services/contact-service.js";
import { previewImport, type PreviewDTO } from "../src/services/import-service.js";
import { type ParsedSheet, type ParsedCell } from "../src/services/import-parser.js";

type RawRow = { header: string; value: string }[];

function runPreview(db: ReturnType<typeof freshTestDb>["db"], rows: RawRow[], mapping: Record<string, string>): PreviewDTO {
  const headers = Array.from(new Set(rows.flatMap((r) => r.map((x) => x.header))));
  const sheet: ParsedSheet = {
    name: "S",
    headers,
    rows: rows.map((r) =>
      Object.fromEntries(
        headers.map((h) => {
          const found = r.find((x) => x.header === h);
          const cell: ParsedCell = {
            raw: found?.value ?? "",
            rawText: found?.value ?? "",
            note: null,
          };
          return [h, cell];
        }),
      ),
    ),
    rawMatrix: rows,
    warnings: [],
  };
  return previewImport(db, { mapping, sheet });
}

const BASE_MAPPING: Record<string, string> = {
  达人名称: "creator.displayName",
  平台: "account.platform",
  平台ID: "account.platformUserId",
  主页: "account.profileUrl",
  昵称: "account.nickname",
  手机: "contact.phone",
  微信: "contact.wechat",
};

describe("T-07 匹配口径", () => {
  it("同平台稳定 ID 一致 = 确定匹配（puid）", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const a = createCreator(db, {
        displayName: "小红",
        accounts: [{ platform: "xiaohongshu", platformUserId: "xhs_111", nickname: "小红" }],
      });
      const preview = runPreview(
        db,
        [[{ header: "平台", value: "小红书" }, { header: "平台ID", value: "xhs_111" }, { header: "昵称", value: "小红" }]],
        BASE_MAPPING,
      );
      const row = preview.rows[0];
      expect(row.classification).toBe("match");
      expect(row.matchSignal).toBe("puid");
      expect(row.matchedCreatorId).toBe(a.id);
    } finally {
      cleanup();
    }
  });

  it("规范化主页一致 = 高可信匹配（profile_url）", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const c = createCreator(db, {
        displayName: "抖音达人",
        accounts: [{ platform: "douyin", profileUrl: "https://www.douyin.com/user/abc123", nickname: "抖" }],
      });
      const preview = runPreview(
        db,
        [[
          { header: "平台", value: "抖音" },
          { header: "主页", value: "http://douyin.com/user/abc123/" },
          { header: "昵称", value: "抖" },
        ]],
        BASE_MAPPING,
      );
      const row = preview.rows[0];
      expect(row.classification).toBe("match");
      expect(row.matchSignal).toBe("profile_url");
      expect(row.matchedCreatorId).toBe(c.id);
    } finally {
      cleanup();
    }
  });

  it("同名不同人 = 仅疑似，不自动合并，预览不写库", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const existing = createCreator(db, { displayName: "同名达人" });
      const before = (db.prepare("SELECT COUNT(*) c FROM creators").get() as { c: number }).c;
      const preview = runPreview(
        db,
        [[{ header: "达人名称", value: "同名达人" }, { header: "昵称", value: "另一个人" }]],
        BASE_MAPPING,
      );
      const row = preview.rows[0];
      expect(row.classification).toBe("suspected_duplicate");
      expect(row.matchSignal).toBe("name");
      expect(row.matchedCreatorId).toBe(existing.id);
      const after = (db.prepare("SELECT COUNT(*) c FROM creators").get() as { c: number }).c;
      expect(after).toBe(before); // 预览零写入
    } finally {
      cleanup();
    }
  });

  it("同手机/微信 = 可能共用联系人，不据此合并达人", () => {
    const { db, cleanup } = freshTestDb();
    try {
      createContact(db, { name: "王姐", phone: "13900000000", wechat: "wang_demo" });
      const before = (db.prepare("SELECT COUNT(*) c FROM creators").get() as { c: number }).c;
      const preview = runPreview(
        db,
        [[{ header: "达人名称", value: "新人" }, { header: "手机", value: "13900000000" }]],
        BASE_MAPPING,
      );
      const row = preview.rows[0];
      expect(row.classification).toBe("suspected_duplicate");
      expect(row.matchSignal).toBe("contact");
      const after = (db.prepare("SELECT COUNT(*) c FROM creators").get() as { c: number }).c;
      expect(after).toBe(before);
    } finally {
      cleanup();
    }
  });

  it("puid 与主页指向不同达人 = 强身份冲突，阻止该行", () => {
    const { db, cleanup } = freshTestDb();
    try {
      createCreator(db, {
        displayName: "甲",
        accounts: [{ platform: "xiaohongshu", platformUserId: "xhs_111", nickname: "甲" }],
      });
      createCreator(db, {
        displayName: "乙",
        accounts: [{ platform: "xiaohongshu", profileUrl: "https://www.xiaohongshu.com/u/DDDD", nickname: "乙" }],
      });
      const preview = runPreview(
        db,
        [
          [
            { header: "平台", value: "小红书" },
            { header: "平台ID", value: "xhs_111" },
            { header: "主页", value: "https://www.xiaohongshu.com/u/DDDD" },
          ],
        ],
        BASE_MAPPING,
      );
      const row = preview.rows[0];
      expect(row.classification).toBe("error");
      expect(row.errors?.join("；")).toContain("冲突");
    } finally {
      cleanup();
    }
  });
});
