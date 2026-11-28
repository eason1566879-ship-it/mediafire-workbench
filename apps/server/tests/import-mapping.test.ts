/*
 * T-04 导入映射与转换（I-02）：
 * - 前导零/文本数字 ID 按文本保留；万/亿/逗号/货币/百分比转换；日期转换；
 * - 转换失败保留原值并列错误，不默零；未知列不静默丢弃。
 */
import { describe, it, expect } from "vitest";
import { freshTestDb } from "./helpers.js";
import {
  parseSmartNumber,
  parseSmartDate,
  normalizePlatform,
  convertField,
  convertRowByMapping,
  parseUploadedFile,
  type ParsedSheet,
  type ParsedCell,
} from "../src/services/import-parser.js";

function cell(raw: unknown): ParsedCell {
  return { raw, rawText: raw === null || raw === undefined ? "" : String(raw), note: null };
}

function makeSheet(headers: string[], rows: string[][]): ParsedSheet {
  return {
    name: "Sheet1",
    headers,
    rows: rows.map((r) =>
      Object.fromEntries(headers.map((h, i) => [h, cell(r[i] ?? "")])),
    ),
    rawMatrix: rows,
    warnings: [],
  };
}

describe("T-04 数字/百分比/货币转换", () => {
  it("12.5万 → 125000；3.2亿 → 3.2e8；千分位 8,500 → 8500；¥5,000 → 5000", () => {
    expect(parseSmartNumber("12.5万").value).toBe(125000);
    expect(parseSmartNumber("3.2亿").value).toBe(320000000);
    expect(parseSmartNumber("8,500").value).toBe(8500);
    expect(parseSmartNumber("¥5,000").value).toBe(5000);
    expect(parseSmartNumber("3.5%").value).toBe(3.5);
  });

  it("非法数字保留原值并给错误，不默零", () => {
    const r = parseSmartNumber("约一万左右");
    expect(r.value).toBeNull();
    expect(r.error).toBeTruthy();
    expect(parseSmartNumber("").value).toBeNull();
  });
});

describe("T-04 日期转换", () => {
  it("中文/ISO/Excel 序列日期都转为 YYYY-MM-DD", () => {
    expect(parseSmartDate("2026年9月15日").value).toBe("2026-09-15");
    expect(parseSmartDate("2026-09-15").value).toBe("2026-09-15");
    const serial = parseSmartDate(46000).value;
    expect(serial).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("无法解析的日期保留原值并给错误", () => {
    const r = parseSmartDate("不是日期");
    expect(r.value).toBeNull();
    expect(r.error).toBeTruthy();
  });
});

describe("T-04 文本保留与平台归一", () => {
  it("前导零平台 ID 按文本保留，不丢零、不变科学计数法", () => {
    const conv = convertField("account.platformUserId", cell("001234"));
    expect(conv.value).toBe("001234");
    expect(conv.rawText).toBe("001234");
  });

  it("手机/微信按文本保留", () => {
    expect(convertField("contact.phone", cell("13800001111")).value).toBe("13800001111");
    expect(convertField("contact.wechat", cell("wx_007")).value).toBe("wx_007");
  });

  it("平台中文归一，无法识别给错误", () => {
    expect(normalizePlatform("小红书").value).toBe("xiaohongshu");
    expect(normalizePlatform("抖音").value).toBe("douyin");
    expect(normalizePlatform("火星").error).toBeTruthy();
  });
});

describe("T-04 行映射与未知列", () => {
  it("映射字段得到转换值；未映射的未知列仍保留在原始矩阵，不静默丢弃", () => {
    const sheet = makeSheet(
      ["达人名称", "粉丝", "备注", "我们自己加的列"],
      [["小夏", "12.5万", "爱旅行", "原始备注内容"]],
    );
    const { values, rawValues, errors } = convertRowByMapping(sheet, 0, {
      达人名称: "creator.displayName",
      粉丝: "account.followers",
    });
    expect(values["creator.displayName"]).toBe("小夏");
    expect(values["account.followers"]).toBe(125000);
    expect(errors).toHaveLength(0);
    // 未知列没有被映射进 values，但原始矩阵里还在
    expect(values["我们自己加的列"]).toBeUndefined();
    expect(sheet.rows[0]["我们自己加的列"].rawText).toBe("原始备注内容");
    expect(rawValues["creator.displayName"]).toBe("小夏");
  });

  it("错误日期行：转换错误进入 errors，原值保留", () => {
    const sheet = makeSheet(["达人名称", "粉丝日期"], [["某人", "明年"], ["另一人", "2026-05-01"]]);
    const r1 = convertRowByMapping(sheet, 0, { 粉丝日期: "account.followersObservedAt" });
    expect(r1.errors.length).toBeGreaterThan(0);
    expect(r1.rawValues["account.followersObservedAt"]).toBe("明年");
    const r2 = convertRowByMapping(sheet, 1, { 粉丝日期: "account.followersObservedAt" });
    expect(r2.errors).toHaveLength(0);
    expect(r2.values["account.followersObservedAt"]).toBe("2026-05-01");
  });
});

describe("T-04 文件格式", () => {
  it("旧 .xls 明确提示另存，不暗中解析", async () => {
    const { db, cleanup } = freshTestDb();
    try {
      await expect(
        parseUploadedFile(Buffer.from("fake"), "old.xls"),
      ).rejects.toThrow(/另存|xlsx/);
      expect(db.prepare("SELECT COUNT(*) c FROM creators").get()).toBeTruthy();
    } finally {
      cleanup();
    }
  });

  it("UTF-8 CSV 可解析为工作表", async () => {
    const csv = "达人名称,粉丝\n小夏,12.5万\n";
    const wb = await parseUploadedFile(Buffer.from(csv, "utf-8"), "list.csv");
    expect(wb.sheets).toHaveLength(1);
    expect(wb.sheets[0].rawMatrix.length).toBe(2);
  });
});
