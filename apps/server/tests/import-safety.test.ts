/*
 * T-05/T-06 导入安全（I-05）：
 * - 取消/不提交不改正式数据；同幂等键重复提交只落一次；同文件重导无半写入无重复；
 * - 旧日期指标不覆盖较新指标；空单元格不清空；冲突 ID 行被阻止。
 */
import { describe, it, expect } from "vitest";
import { freshTestDb } from "./helpers.js";
import { createCreator } from "../src/services/creator-service.js";
import {
  previewImport,
  commitImport,
  type PreviewDTO,
} from "../src/services/import-service.js";
import { type ParsedSheet, type ParsedCell } from "../src/services/import-parser.js";

type RawRow = { header: string; value: string }[];

function runPreview(db: any, rows: RawRow[], mapping: Record<string, string>): PreviewDTO {
  const headers = Array.from(new Set(rows.flatMap((r) => r.map((x) => x.header))));
  const sheet: ParsedSheet = {
    name: "S",
    headers,
    rows: rows.map((r) =>
      Object.fromEntries(
        headers.map((h) => {
          const found = r.find((x) => x.header === h);
          const cell: ParsedCell = { raw: found?.value ?? "", rawText: found?.value ?? "", note: null };
          return [h, cell];
        }),
      ),
    ),
    rawMatrix: rows,
    warnings: [],
  };
  return previewImport(db, { mapping, sheet });
}

const M: Record<string, string> = {
  达人名称: "creator.displayName",
  平台: "account.platform",
  平台ID: "account.platformUserId",
  主页: "account.profileUrl",
  昵称: "account.nickname",
  粉丝: "account.followers",
  粉丝日期: "account.followersObservedAt",
  微信: "contact.wechat",
  备注: "creator.note",
};

function count(db: any, sql: string): number {
  return (db.prepare(sql).get() as { c: number }).c;
}

describe("T-05 预览/取消不写正式数据", () => {
  it("只预览不提交：creators/accounts/import_batches 均为空", () => {
    const { db, cleanup } = freshTestDb();
    try {
      runPreview(db, [[{ header: "达人名称", value: "新人" }, { header: "平台", value: "小红书" }]], M);
      expect(count(db, "SELECT COUNT(*) c FROM creators")).toBe(0);
      expect(count(db, "SELECT COUNT(*) c FROM platform_accounts")).toBe(0);
      expect(count(db, "SELECT COUNT(*) c FROM import_batches")).toBe(0);
    } finally {
      cleanup();
    }
  });
});

describe("T-05 幂等提交", () => {
  it("同幂等键提交两次：只创建一次，第二次回放", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const p = runPreview(
        db,
        [[{ header: "达人名称", value: "新人甲" }, { header: "平台", value: "小红书" }, { header: "平台ID", value: "xhs_new1" }]],
        M,
      );
      const r1 = commitImport(db, { previewId: p.previewId, selectedRowNos: [1], idempotencyKey: "k-1" });
      expect(r1.created).toBe(1);
      expect(count(db, "SELECT COUNT(*) c FROM creators")).toBe(1);

      // 第二次：预览缓存已清空，幂等键直接回放，不再写
      const r2 = commitImport(db, { previewId: "stale", selectedRowNos: [1], idempotencyKey: "k-1" });
      expect(r2.created).toBe(1);
      expect(count(db, "SELECT COUNT(*) c FROM creators")).toBe(1);
      expect(count(db, "SELECT COUNT(*) c FROM platform_accounts")).toBe(1);
    } finally {
      cleanup();
    }
  });
});

describe("T-06 同文件重导无重复", () => {
  it("第二次导入同一行：匹配既有主体，不新增达人/账号", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const rows: RawRow[] = [
        [{ header: "达人名称", value: "重导达人" }, { header: "平台", value: "小红书" }, { header: "平台ID", value: "xhs_dup" }],
      ];
      const p1 = runPreview(db, rows, M);
      commitImport(db, { previewId: p1.previewId, selectedRowNos: [1], idempotencyKey: "re-1" });
      expect(count(db, "SELECT COUNT(*) c FROM creators")).toBe(1);

      const p2 = runPreview(db, rows, M);
      expect(p2.rows[0].classification).toBe("match");
      const r2 = commitImport(db, { previewId: p2.previewId, selectedRowNos: [1], idempotencyKey: "re-2" });
      expect(r2.created).toBe(0);
      expect(count(db, "SELECT COUNT(*) c FROM creators")).toBe(1);
      expect(count(db, "SELECT COUNT(*) c FROM platform_accounts")).toBe(1);
    } finally {
      cleanup();
    }
  });
});

describe("T-06 仅补空 / 旧日期不覆盖 / 空值不清空", () => {
  it("旧日期粉丝不覆盖较新粉丝；空昵称不清空已有昵称", () => {
    const { db, cleanup } = freshTestDb();
    try {
      createCreator(db, {
        displayName: "老达人",
        accounts: [
          {
            platform: "xiaohongshu",
            platformUserId: "xhs_old",
            nickname: "已有昵称",
            followers: 100000,
            followersObservedAt: "2026-09-01",
          },
        ],
      });
      const p = runPreview(
        db,
        [
          [
            { header: "平台", value: "小红书" },
            { header: "平台ID", value: "xhs_old" },
            { header: "昵称", value: "" },
            { header: "粉丝", value: "50000" },
            { header: "粉丝日期", value: "2025-01-01" },
          ],
        ],
        M,
      );
      expect(p.rows[0].classification).toBe("match");
      commitImport(db, { previewId: p.previewId, selectedRowNos: [1], idempotencyKey: "safe-1" });

      const acct = db
        .prepare("SELECT nickname, followers, followers_observed_at FROM platform_accounts WHERE platform_user_id = 'xhs_old'")
        .get() as { nickname: string; followers: number; followers_observed_at: string };
      expect(acct.nickname).toBe("已有昵称"); // 空值不清空
      expect(acct.followers).toBe(100000); // 旧日期不覆盖较新指标
      expect(acct.followers_observed_at).toBe("2026-09-01");
    } finally {
      cleanup();
    }
  });

  it("强身份冲突行被阻止，不写入任何主体", () => {
    const { db, cleanup } = freshTestDb();
    try {
      createCreator(db, {
        displayName: "甲",
        accounts: [{ platform: "xiaohongshu", platformUserId: "xhs_a", nickname: "甲" }],
      });
      createCreator(db, {
        displayName: "乙",
        accounts: [{ platform: "xiaohongshu", profileUrl: "https://xhs.com/u/bbb", nickname: "乙" }],
      });
      const p = runPreview(
        db,
        [
          [
            { header: "平台", value: "小红书" },
            { header: "平台ID", value: "xhs_a" },
            { header: "主页", value: "https://xhs.com/u/bbb" },
          ],
        ],
        M,
      );
      expect(p.rows[0].classification).toBe("error");
      const r = commitImport(db, { previewId: p.previewId, selectedRowNos: [1], idempotencyKey: "conflict-1" });
      expect(r.created).toBe(0);
      expect(r.errors).toHaveLength(1);
      expect(count(db, "SELECT COUNT(*) c FROM creators")).toBe(2);
    } finally {
      cleanup();
    }
  });
});
