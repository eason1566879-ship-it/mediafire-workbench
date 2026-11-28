/*
 * M7 · AI 降级契约（核心交付，AI-02 / T-21）。
 * 未配置 / 已关闭 / 缺密钥时：三能力 + 连接测试全部返回统一降级码 AI_DISABLED，
 * 零外部请求（fetch 桩断言零调用）、不抛未处理异常、无假成功、无草稿落库。
 */
import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  extractBrief,
  generateScript,
  summarizeCommunication,
  testConnection,
} from "../src/services/ai-service.js";

function freshConfigFile(): { path: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "cd-aideg-"));
  return {
    path: path.join(dir, "ai-config.json"),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** 记录调用次数的 fetch 桩；降级路径必须保持 0 次。 */
function zeroFetchStub() {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    throw new Error("不应发起外部请求");
  };
  return { fetchImpl, getCalls: () => calls };
}

describe("AI 降级：未配置（无配置文件）", () => {
  it("三能力 + 连接测试均降级 AI_DISABLED，零外部请求，无假成功", async () => {
    const { path: cfg, cleanup } = freshConfigFile();
    try {
      const stub = zeroFetchStub();
      const opts = { fetchImpl: stub.fetchImpl, configPath: cfg };

      const brief = await extractBrief({ briefText: "小红书美妆种草，预算 5000" }, opts);
      const script = await generateScript(
        { project: { name: "百雀羚项目" }, creator: { displayName: "某达人" } },
        opts,
      );
      const summary = await summarizeCommunication({ rawText: "对方报价 4800，下周锁档" }, opts);
      const conn = await testConnection(opts);

      for (const r of [brief, script, summary, conn]) {
        expect(r.status).toBe("degraded");
        expect(r.errorCode).toBe("AI_DISABLED");
        expect(r.draft).toBeUndefined();
        expect(r.markers.autoSaved).toBe(false);
        expect(r.markers.autoConfirmed).toBe(false);
        expect(r.markers.messageSent).toBe(false);
        expect(r.message).toContain("未配置或已关闭");
      }
      expect(stub.getCalls()).toBe(0);
    } finally {
      cleanup();
    }
  });
});

describe("AI 降级：配置存在但已关闭", () => {
  it("enabled=false 时全部降级，零外部请求", async () => {
    const { path: cfg, cleanup } = freshConfigFile();
    writeFileSync(
      cfg,
      JSON.stringify({ enabled: false, baseUrl: "https://x/v1", model: "m", apiKey: "sk-x", updatedAt: null }),
      "utf8",
    );
    try {
      const stub = zeroFetchStub();
      const opts = { fetchImpl: stub.fetchImpl, configPath: cfg };
      const r = await extractBrief({ briefText: "文本" }, opts);
      expect(r.status).toBe("degraded");
      expect(r.errorCode).toBe("AI_DISABLED");
      expect(stub.getCalls()).toBe(0);
    } finally {
      cleanup();
    }
  });
});

describe("AI 降级：已开启但缺密钥 / 缺端点 / 缺模型", () => {
  const cases: Record<string, Partial<{ enabled: boolean; baseUrl: string; model: string; apiKey: string }>>[] = [
    [{ enabled: true, baseUrl: "https://x/v1", model: "m" }], // 缺 apiKey
    [{ enabled: true, model: "m", apiKey: "sk-x" }], // 缺 baseUrl
    [{ enabled: true, baseUrl: "https://x/v1", apiKey: "sk-x" }], // 缺 model
  ];

  it.each(cases)("缺字段配置 %# → 降级 AI_DISABLED，零请求", async (cfgObj) => {
    const { path: cfg, cleanup } = freshConfigFile();
    writeFileSync(cfg, JSON.stringify({ updatedAt: null, ...cfgObj }), "utf8");
    try {
      const stub = zeroFetchStub();
      const opts = { fetchImpl: stub.fetchImpl, configPath: cfg };
      const r = await summarizeCommunication({ rawText: "报价 3000" }, opts);
      expect(r.status).toBe("degraded");
      expect(r.errorCode).toBe("AI_DISABLED");
      expect(r.draft).toBeUndefined();
      expect(stub.getCalls()).toBe(0);
    } finally {
      cleanup();
    }
  });
});

describe("AI 降级：入参为空走校验错误，不产生降级假成功", () => {
  it("空 Brief / 空文本 / 无背景抛 VALIDATION_ERROR，不发起请求", async () => {
    const { path: cfg, cleanup } = freshConfigFile();
    try {
      const stub = zeroFetchStub();
      const opts = { fetchImpl: stub.fetchImpl, configPath: cfg };
      await expect(extractBrief({ briefText: "   " }, opts)).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
      });
      await expect(summarizeCommunication({ rawText: "" }, opts)).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
      });
      await expect(generateScript({}, opts)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
      expect(stub.getCalls()).toBe(0);
    } finally {
      cleanup();
    }
  });
});
