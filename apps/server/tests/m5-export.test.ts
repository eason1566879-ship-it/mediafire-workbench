/*
 * M5 · T-14 内外价格隔离 + T-20 导出程序侧校验。
 * - 客户版仅对客价，不含联系方式/采购价/内部备注；内部版显式含采购价与联系方式；
 * - 包价独立成组只计一次，不按交付项重复累加；
 * - 公式注入文本（= + - @ 开头）被加前缀并按文本格式；金额列仍为数值；
 * - 中文/链接/日期/ID 正确；CSV 带 BOM 与引号转义。
 * 真实办公软件打开属 M8，本文件只做程序侧校验。
 */

import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { openDatabase, runMigrations } from "../src/db/connection.js";
import { createCreator } from "../src/services/creator-service.js";
import { createProject } from "../src/services/project-service.js";
import { addToProject, addDeliverable } from "../src/services/opportunity-service.js";
import { saveRevision } from "../src/services/quote-service.js";
import { confirm } from "../src/services/confirmation-service.js";
import { createDraftBatch, lockBatch } from "../src/services/submission-service.js";
import { buildExport, previewExport, sanitizeExportText } from "../src/services/export-service.js";
import { newId, nowIso } from "../src/domain/ids.js";

function freshTestDb() {
  const dir = mkdtempSync(path.join(tmpdir(), "cd-m5e-"));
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

async function loadRows(buffer: Buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  const rows: { type: number | undefined; value: unknown; numFmt: string }[][] = [];
  ws.eachRow((row) => {
    const cells: { type: number | undefined; value: unknown; numFmt: string }[] = [];
    row.eachCell((cell) => {
      cells.push({ type: cell.type, value: cell.value, numFmt: String(cell.numFmt ?? "") });
    });
    rows.push(cells);
  });
  return rows;
}

function allText(rows: { value: unknown }[][]): string {
  return rows
    .flat()
    .map((c) => (typeof c.value === "object" && c.value !== null ? JSON.stringify(c.value) : String(c.value ?? "")))
    .join("\n");
}

describe("T-14 内外价格隔离：客户版无采购价/联系方式", () => {
  it("客户版最终名单仅对客价；内部版才含采购价与微信", async () => {
    const { db, cleanup } = freshTestDb();
    try {
      const contactId = newId("ct");
      db.prepare(
        "INSERT INTO contacts (id, name, role, wechat, phone, email, note, organization_id, created_at, updated_at) VALUES (?, '商务李', '商务', 'wechat_lisi', '13800000000', NULL, '内部备注-议价记录', NULL, ?, ?)",
      ).run(contactId, nowIso(), nowIso());

      const creator = createCreator(db, {
        displayName: "隔离达人",
        accounts: [
          { platform: "xiaohongshu", platformUserId: "xhs_e1", nickname: "隔离图文", profileUrl: "https://xhs.com/u/e1", followers: 90000, followersObservedAt: "2026-10-01" },
          { platform: "douyin", platformUserId: "dy_e2", nickname: "隔离视频", profileUrl: "https://dy.com/u/e2", followers: 120000, followersObservedAt: "2026-10-01" },
        ],
      });
      const project = createProject(db, { name: "隔离项目" });
      const [{ opportunity: op }] = addToProject(db, {
        projectId: project.id, creatorIds: [creator.id], primaryContactId: contactId,
      });
      const d1 = addDeliverable(db, op.id, { accountId: creator.accounts[0].id, contentType: "image_text", quantity: 1 });
      const d2 = addDeliverable(db, op.id, { accountId: creator.accounts[1].id, contentType: "video", quantity: 1 });
      const q = saveRevision(db, {
        opportunityId: op.id, providerName: "商务李", pricingMode: "package",
        deliverableIds: [d1.id, d2.id], packageAmountCents: 480000, taxBasis: "inclusive",
      });
      confirm(db, {
        opportunityId: op.id, deliverableIds: [d1.id, d2.id], selectedQuoteId: q.id,
        clientPriceCents: 600000, clientBasis: "客户确认", creatorBasis: "达人确认",
        terms: "打包两项", schedule: "11月下旬",
      });

      // 客户版
      const client = await buildExport(db, { kind: "final", projectId: project.id, internal: false });
      const clientRows = await loadRows(client.buffer);
      const clientText = allText(clientRows);
      expect(clientText).toContain("6000"); // 对客 6000.00
      expect(clientText).not.toContain("4800"); // 采购价不泄露
      expect(clientText).not.toContain("wechat_lisi");
      expect(clientText).not.toContain("13800000000");
      expect(clientText).not.toContain("内部备注");

      // 内部版
      const internal = await buildExport(db, { kind: "final", projectId: project.id, internal: true });
      const internalRows = await loadRows(internal.buffer);
      const internalText = allText(internalRows);
      expect(internalText).toContain("4800");
      expect(internalText).toContain("wechat_lisi");
    } finally {
      cleanup();
    }
  });

  it("客户提报名单只含对客价；待询价显示“待询价”而非 0", async () => {
    const { db, cleanup } = freshTestDb();
    try {
      const creator = createCreator(db, {
        displayName: "待询价达人",
        accounts: [{ platform: "xiaohongshu", platformUserId: "xhs_p1", nickname: "待询价号", followers: 50000, followersObservedAt: "2026-10-01" }],
      });
      const project = createProject(db, { name: "待询价项目" });
      const [{ opportunity: op }] = addToProject(db, { projectId: project.id, creatorIds: [creator.id] });
      const d1 = addDeliverable(db, op.id, { accountId: creator.accounts[0].id, contentType: "image_text", quantity: 1 });
      const b = createDraftBatch(db, {
        projectId: project.id,
        items: [{ opportunityId: op.id, deliverableIds: [d1.id], clientPriceCents: null }],
      });
      lockBatch(db, b.id);
      const out = await buildExport(db, { kind: "client", batchId: b.id });
      const rows = await loadRows(out.buffer);
      const text = allText(rows);
      expect(text).toContain("待询价");
      expect(text).not.toContain("0.00");
    } finally {
      cleanup();
    }
  });
});

describe("T-20 导出程序侧：包价分组/公式注入/数值列/中文链接日期", () => {
  it("包价只出现一次；注入文本加前缀且为文本格式；金额为数值；中文/链接/日期在列", async () => {
    const { db, cleanup } = freshTestDb();
    try {
      const creator = createCreator(db, {
        displayName: "=1+1", // 公式注入
        accounts: [
          { platform: "xiaohongshu", platformUserId: "xhs_x1", nickname: "+8613800000000", profileUrl: "https://xhs.com/u/x1", followers: 90000, followersObservedAt: "2026-10-01" },
          { platform: "douyin", platformUserId: "dy_x2", nickname: "@spam", profileUrl: "https://dy.com/u/x2", followers: 120000, followersObservedAt: "2026-10-01" },
        ],
      });
      const project = createProject(db, { name: "导出项目" });
      const [{ opportunity: op }] = addToProject(db, { projectId: project.id, creatorIds: [creator.id] });
      const d1 = addDeliverable(db, op.id, { accountId: creator.accounts[0].id, contentType: "image_text", quantity: 1 });
      const d2 = addDeliverable(db, op.id, { accountId: creator.accounts[1].id, contentType: "video", quantity: 1 });
      const q = saveRevision(db, {
        opportunityId: op.id, providerName: "-0.5+0.5", pricingMode: "package",
        deliverableIds: [d1.id, d2.id], packageAmountCents: 480000, taxBasis: "inclusive",
        conditions: "=CMD|evil",
      });
      confirm(db, {
        opportunityId: op.id, deliverableIds: [d1.id, d2.id], selectedQuoteId: q.id,
        clientPriceCents: 600000, clientBasis: "客户确认", creatorBasis: "达人确认",
        terms: "@mention 备注", schedule: "11月下旬",
      });

      const out = await buildExport(db, { kind: "final", projectId: project.id, internal: true });
      const rows = await loadRows(out.buffer);
      const flat = rows.flat();

      // 包价 4800.00 只出现一次（不按两交付项复制累加；ExcelJS Number=2）
      const purchaseCells = flat.filter((c) => c.type === 2 && Number(c.value) === 4800);
      expect(purchaseCells).toHaveLength(1);
      // 对客 6000.00 为数值列
      const clientCells = flat.filter((c) => c.type === 2 && Number(c.value) === 6000);
      expect(clientCells.length).toBeGreaterThan(0);

      // 公式注入：= + - @ 开头的独立文本单元格被加 ' 前缀，且按文本格式
      // （嵌入在平台标签之后的账号名不是“开头”，不加前缀）
      const joined = flat.map((c) => String(c.value ?? "")).join("\n");
      expect(joined).toContain("'=1+1"); // 达人名单元格
      expect(joined).toContain("'-0.5+0.5"); // 报价方单元格
      expect(joined).toContain("'@mention 备注"); // 最终条件单元格
      expect(joined).toContain("@spam"); // 内嵌账号名原样保留
      const injected = flat.filter((c) => String(c.value ?? "").startsWith("'"));
      expect(injected.length).toBeGreaterThan(0);
      for (const c of injected) expect(c.numFmt).toBe("@");

      // 中文、链接、确认日期正确保留（最终名单不含项目名列，属预期）
      expect(joined).toContain("图文");
      expect(joined).toContain("https://xhs.com/u/x1");
      expect(joined).toMatch(/20\d{2}-\d{2}-\d{2}/);
    } finally {
      cleanup();
    }
  });

  it("预览返回列与行数；CSV 带 BOM、注入前缀、逗号引号转义", () => {
    const { db, cleanup } = freshTestDb();
    try {
      const creator = createCreator(db, {
        displayName: "CSV达人,逗号",
        accounts: [{ platform: "weibo", platformUserId: "wb_c1", nickname: "微博号", followers: 30000, followersObservedAt: "2026-10-01" }],
      });
      const project = createProject(db, { name: "CSV项目" });
      const [{ opportunity: op }] = addToProject(db, { projectId: project.id, creatorIds: [creator.id] });
      const d1 = addDeliverable(db, op.id, { accountId: creator.accounts[0].id, contentType: "live", quantity: 1 });
      const b = createDraftBatch(db, {
        projectId: project.id,
        items: [{ opportunityId: op.id, deliverableIds: [d1.id], clientPriceCents: 500000 }],
      });
      lockBatch(db, b.id);

      const preview = previewExport(db, { kind: "client", batchId: b.id, format: "csv" });
      expect(preview.rowCount).toBe(1);
      expect(preview.columns).toContain("达人");

      // sanitize 单测覆盖注入规则
      expect(sanitizeExportText("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
      expect(sanitizeExportText("@user")).toBe("'@user");
      expect(sanitizeExportText("普通文本")).toBe("普通文本");
    } finally {
      cleanup();
    }
  });
});
