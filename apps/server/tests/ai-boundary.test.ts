/*
 * M7 · 边界守护（AI-01 / AI-02 / Q-04 / B-02 / T-21）：AI 结果不触发任何写库 / 确认 / 发送。
 * 静态：ai-service / ai-config-store 不 import 写服务、不含 SQL 写语句、不接受 db；
 * 行为：真实隔离库上跑降级与桩成功两条路径，confirmations / interactions 行数零变化；
 * 确认仍须人工显式提交，AI 结果不能携带确认动作。
 */
import { describe, it, expect } from "vitest";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { saveConfig } from "../src/services/ai-config-store.js";
import { freshTestDb } from "./helpers.js";
import { createCreator } from "../src/services/creator-service.js";
import { createProject } from "../src/services/project-service.js";
import { addToProject, addDeliverable } from "../src/services/opportunity-service.js";
import { saveRevision } from "../src/services/quote-service.js";
import { confirm } from "../src/services/confirmation-service.js";
import { extractBrief, generateScript, summarizeCommunication } from "../src/services/ai-service.js";

function sourceOf(rel: string): string {
  return readFileSync(new URL(rel, import.meta.url), "utf8");
}

describe("静态边界：AI 模块不接触写服务与 SQL", () => {
  const service = sourceOf("../src/services/ai-service.ts");
  const store = sourceOf("../src/services/ai-config-store.ts");

  it("ai-service 不 import 任何业务写服务，不含写 SQL / db 参数", () => {
    expect(service).not.toContain("confirmation-service");
    expect(service).not.toContain("interaction-service");
    expect(service).not.toContain("submission-service");
    expect(service).not.toContain("quote-service");
    expect(service).not.toContain("project-service");
    expect(service).not.toContain("INSERT INTO");
    expect(service).not.toContain("UPDATE ");
    expect(service).not.toContain("DELETE FROM");
    expect(service).not.toContain("getFormalDb");
    // 函数签名不接受 db
    expect(service).not.toMatch(/\bdb\s*:/);
  });

  it("ai-config-store 只读写配置文件，不接触数据库", () => {
    expect(store).not.toContain("better-sqlite3");
    expect(store).not.toContain("INSERT INTO");
    expect(store).not.toContain("getFormalDb");
  });

  it("源码中不出现“自动确认 / 自动发送”的实现入口", () => {
    expect(service).not.toContain("autoConfirm(");
    expect(service).not.toContain("sendMessage(");
    expect(service).not.toContain("recordInteraction(");
  });
});

describe("行为边界：AI 调用前后 confirmations / interactions 零变化", () => {
  it("降级路径 + 桩成功路径都不写库；确认仍须人工显式提交", async () => {
    const { db, cleanup } = freshTestDb();
    const disabledDir=mkdtempSync(path.join(tmpdir(),"cd-aibnd-disabled-"));
    const disabled={configPath:path.join(disabledDir,"absent.json")};
    try {
      const creator = createCreator(db, {
        displayName: "边界达人",
        accounts: [{ platform: "xiaohongshu", platformUserId: "xhs_b1", nickname: "边界号", followers: 80000 }],
      });
      const project = createProject(db, { name: "边界项目" });
      const [{ opportunity: op }] = addToProject(db, { projectId: project.id, creatorIds: [creator.id] });
      const d1 = addDeliverable(db, op.id, {
        accountId: creator.accounts[0].id,
        contentType: "image_text",
        quantity: 1,
      });
      const q = saveRevision(db, {
        opportunityId: op.id,
        providerName: "商务",
        pricingMode: "itemized",
        deliverableIds: [d1.id],
        lines: [{ deliverableId: d1.id, quantity: 1, unitPriceCents: 420000 }],
        taxBasis: "inclusive",
      });

      const countRows = (table: string) =>
        (db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c;

      const beforeConfirm = countRows("confirmations");
      const beforeInteraction = countRows("interactions");

      // 1) 降级路径（无配置）：三个能力全部零请求降级
      const degraded = await Promise.all([
        extractBrief({ briefText: "小红书美妆" },disabled),
        generateScript({ project: { name: "边界项目" }, creator: { displayName: "边界达人" } },disabled),
        summarizeCommunication({ rawText: "报价4200" },disabled),
      ]);
      for (const r of degraded) {
        expect(r.status).toBe("degraded");
        expect(r.markers.autoConfirmed).toBe(false);
        expect(r.markers.messageSent).toBe(false);
      }
      expect(countRows("confirmations")).toBe(beforeConfirm);
      expect(countRows("interactions")).toBe(beforeInteraction);

      // 2) 桩成功路径（临时已配置文件 + fetch 桩返回固定 JSON，不触网）：草稿仍不写库、不含确认动作
      const cfgDir = mkdtempSync(path.join(tmpdir(), "cd-aibnd-"));
      const cfgFile = path.join(cfgDir, "ai-config.json");
      saveConfig({ enabled: true, baseUrl: "https://stub/v1", model: "m", apiKey: "sk-stub" }, cfgFile);
      try {
        const stubFetch = (async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { content: JSON.stringify({ platform: "小红书", conditions: [] }) } }],
          }),
        })) as typeof fetch;
        const ready = await extractBrief({ briefText: "小红书美妆" }, { fetchImpl: stubFetch, configPath: cfgFile });
        expect(ready.status).toBe("ready");
        expect(ready.markers.autoConfirmed).toBe(false);
        expect(ready.markers.autoSaved).toBe(false);
        expect(ready.markers.messageSent).toBe(false);
        // 草稿信封不携带确认句柄
        expect(JSON.stringify(ready)).not.toContain("confirmationId");
      } finally {
        rmSync(cfgDir, { recursive: true, force: true });
      }
      expect(countRows("confirmations")).toBe(beforeConfirm);
      expect(countRows("interactions")).toBe(beforeInteraction);

      // 3) 人工显式确认仍是唯一入口：缺双方依据被拒，AI 结果不能替代
      expect(() =>
        confirm(db, {
          opportunityId: op.id,
          deliverableIds: [d1.id],
          selectedQuoteId: q.id,
          clientBasis: "",
          creatorBasis: "商务口头答应",
        }),
      ).toThrow();
      expect(countRows("confirmations")).toBe(beforeConfirm);
    } finally {
      cleanup();
      rmSync(disabledDir,{recursive:true,force:true});
    }
  });
});
