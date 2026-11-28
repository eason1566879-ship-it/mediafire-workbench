/*
 * Q-01 参考报价：
 * - 导入参考价随提交同事务落 reference_quotes（金额整数分、缺值不转零、税口径归一）；
 * - 详情可读；服务层税口径归一、负数拒绝、NULL 未知放行；
 * - 插入参与事务（回滚即不留）。
 */
import { describe, it, expect } from "vitest";
import { freshTestDb } from "./helpers.js";
import { previewImport, commitImport } from "../src/services/import-service.js";
import { getCreatorDetail } from "../src/services/contact-service.js";
import {
  insertReferenceQuotes,
  listReferenceQuotes,
} from "../src/services/reference-quote-service.js";
import { err } from "../src/domain/errors.js";
import { type ParsedSheet, type ParsedCell } from "../src/services/import-parser.js";

type RawRow = { header: string; value: string }[];

function runPreview(db: any, rows: RawRow[], mapping: Record<string, string>) {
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
  参考报价: "ref.price",
  报价形式: "ref.contentType",
  报价日期: "ref.date",
  报价来源: "ref.source",
};

describe("Q-01 导入参考价同事务落库", () => {
  it("参考报价元→整数分，平台/形式/日期/来源一并落，详情可读", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const p = runPreview(
        db,
        [
          [
            { header: "达人名称", value: "参考价达人" },
            { header: "平台", value: "小红书" },
            { header: "平台ID", value: "xhs_ref1" },
            { header: "参考报价", value: "5000" },
            { header: "报价形式", value: "图文" },
            { header: "报价日期", value: "2026-09-01" },
            { header: "报价来源", value: "MCN 报价单" },
          ],
        ],
        M,
      );
      const r = commitImport(db, { previewId: p.previewId, selectedRowNos: [1], idempotencyKey: "rq-1" });
      expect(r.created).toBe(1);

      const row = db
        .prepare("SELECT * FROM reference_quotes WHERE creator_id IS NOT NULL LIMIT 1")
        .get() as any;
      expect(row.amount_cents).toBe(500000); // 5000 元 → 500000 分
      expect(row.platform).toBe("xiaohongshu");
      expect(row.content_type).toBe("图文");
      expect(row.observed_at).toBe("2026-09-01");
      expect(row.source).toBe("MCN 报价单");
      expect(row.tax_basis).toBeNull(); // 无税口径映射 → NULL，不臆造

      const detail = getCreatorDetail(db, row.creator_id)!;
      expect(detail.referenceQuotes).toHaveLength(1);
      expect(detail.referenceQuotes[0].amountCents).toBe(500000);
    } finally {
      cleanup();
    }
  });

  it("缺金额仅留维度：amount_cents 为 NULL（不转 0），行仍落库", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const p = runPreview(
        db,
        [
          [
            { header: "达人名称", value: "无价达人" },
            { header: "平台", value: "抖音" },
            { header: "报价形式", value: "视频" },
            { header: "报价日期", value: "2026-08-08" },
          ],
        ],
        M,
      );
      commitImport(db, { previewId: p.previewId, selectedRowNos: [1], idempotencyKey: "rq-2" });
      const row = db.prepare("SELECT amount_cents, content_type FROM reference_quotes LIMIT 1").get() as any;
      expect(row.amount_cents).toBeNull();
      expect(row.content_type).toBe("视频");
    } finally {
      cleanup();
    }
  });
});

describe("Q-01 服务层校验", () => {
  it("非法税口径归一为 unknown；NULL 放行；列表按日期倒序", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const created = db.prepare("INSERT INTO creators (id, display_name, asset_status, archived, created_at, updated_at) VALUES ('c1','甲','library',0,?,?)").run(new Date().toISOString(), new Date().toISOString());
      expect(created.changes).toBe(1);
      insertReferenceQuotes(db, [
        { creatorId: "c1", amountCents: 100, observedAt: "2026-01-01", taxBasis: "maybe" as any },
        { creatorId: "c1", amountCents: 200, observedAt: "2026-03-01", taxBasis: null },
      ]);
      const list = listReferenceQuotes(db, "c1");
      expect(list).toHaveLength(2);
      expect(list[0].observedAt).toBe("2026-03-01"); // 新日期在前
      expect(list[0].taxBasis).toBeNull();
      expect(list[1].taxBasis).toBe("unknown"); // 非法 → unknown
    } finally {
      cleanup();
    }
  });

  it("负金额抛错；非整数分抛错", () => {
    const { db, cleanup } = freshTestDb();
    try {
      expect(() =>
        insertReferenceQuotes(db, [{ creatorId: "c1", amountCents: -5 }]),
      ).toThrow();
      expect(() =>
        insertReferenceQuotes(db, [{ creatorId: "c1", amountCents: 123.5 }]),
      ).toThrow();
    } finally {
      cleanup();
    }
  });

  it("插入参与事务：回滚后不留任何参考价", () => {
    const { db, cleanup } = freshTestDb();
    try {
      db.prepare("INSERT INTO creators (id, display_name, asset_status, archived, created_at, updated_at) VALUES ('c1','甲','library',0,?,?)").run(new Date().toISOString(), new Date().toISOString());
      const tx = db.transaction(() => {
        insertReferenceQuotes(db, [{ creatorId: "c1", amountCents: 100 }]);
        throw err.validation("故意回滚");
      });
      expect(() => tx()).toThrow();
      const n = (db.prepare("SELECT COUNT(*) c FROM reference_quotes").get() as any).c;
      expect(n).toBe(0);
    } finally {
      cleanup();
    }
  });
});
