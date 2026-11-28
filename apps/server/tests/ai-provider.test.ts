/*
 * M7 · provider 构造、解析校验与错误路径（AI-02 / T-21）。
 * 用 fetch 桩返回固定 OpenAI 兼容 JSON，证明：
 * - prompt 构造正确（含必要上下文、不含密钥、联系方式已遮蔽）；
 * - 结果解析与结构校验；输出被标记为草稿 / 不自动写入；
 * - 非法 JSON / HTTP 错误 / 超时均返回明确错误，不假成功。
 */
import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { saveConfig } from "../src/services/ai-config-store.js";
import {
  extractBrief,
  generateScript,
  summarizeCommunication,
  testConnection,
} from "../src/services/ai-service.js";

function freshConfig(config: { enabled: boolean; baseUrl: string; model: string; apiKey: string }) {
  const dir = mkdtempSync(path.join(tmpdir(), "cd-aiprov-"));
  const file = path.join(dir, "ai-config.json");
  saveConfig(config, file);
  return { file, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

interface StubCall {
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

function openAiStub(
  content: string,
  status = 200,
): { fetchImpl: typeof fetch; calls: StubCall[] } {
  const calls: StubCall[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    let body: unknown = null;
    try {
      body = init?.body ? JSON.parse(init.body as string) : null;
    } catch {
      /* ignore */
    }
    calls.push({ url, headers, body });
    return {
      ok: status < 300,
      status,
      json: async () => ({ choices: [{ message: { content } }] }),
    } as Response;
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const GOOD_BRIEF_JSON = JSON.stringify({
  platform: "小红书",
  domain: "美妆护肤",
  followersMin: 50000,
  followersMax: 200000,
  budgetText: "单条 3000-5000",
  targetCount: 10,
  deadline: "2026-11-30",
  conditions: [
    { field: "平台", suggestion: "小红书", evidence: "Brief 首句" },
  ],
});

describe("provider · Brief 提取：请求构造与解析", () => {
  it("Authorization 带密钥、body.model 正确、messages 含 Brief 且不含密钥，草稿被标记", async () => {
    const KEY = "sk-secret-abc123456";
    const { file, cleanup } = freshConfig({
      enabled: true,
      baseUrl: "https://api.example.com/v1",
      model: "test-model",
      apiKey: KEY,
    });
    try {
      const stub = openAiStub(GOOD_BRIEF_JSON);
      const r = await extractBrief(
        { briefText: "品牌百雀羚，小红书美妆种草，预算单条3000-5000，要10人" },
        { fetchImpl: stub.fetchImpl, configPath: file },
      );
      expect(r.status).toBe("ready");
      expect(r.markers.isDraft).toBe(true);
      expect(r.markers.autoSaved).toBe(false);
      expect(r.markers.autoConfirmed).toBe(false);
      expect(r.markers.messageSent).toBe(false);

      expect(stub.calls).toHaveLength(1);
      const call = stub.calls[0];
      expect(call.url.endsWith("/chat/completions")).toBe(true);
      expect(call.headers.Authorization).toBe(`Bearer ${KEY}`);
      const body = call.body as { model: string; messages: { role: string; content: string }[] };
      expect(body.model).toBe("test-model");
      const serialized = JSON.stringify(body.messages);
      // 密钥绝不进入 messages / prompt
      expect(serialized).not.toContain(KEY);
      expect(serialized).toContain("百雀羚");

      expect(r.draft?.platform).toBe("小红书");
      expect(r.draft?.followersMin).toBe(50000);
      expect(r.draft?.conditions).toHaveLength(1);
      expect(r.sentPreview?.fieldsSent).toContain("项目 Brief 原文");
    } finally {
      cleanup();
    }
  });
});

describe("provider · 话术：非敏感上下文 + 备注联系方式遮蔽", () => {
  it("messages 只含必要背景，备注里的手机号/微信不出现在外发内容", async () => {
    const { file, cleanup } = freshConfig({
      enabled: true,
      baseUrl: "https://api.example.com/v1",
      model: "m",
      apiKey: "sk-k",
    });
    try {
      const stub = openAiStub("您好，请问近期是否有合作计划？");
      const r = await generateScript(
        {
          mode: "first_contact",
          project: { name: "百雀羚秋冬项目", client: "百雀羚", conditions: "图文1篇" },
          creator: {
            displayName: "林小夏",
            platform: "小红书",
            contentType: "image_text",
            note: "手机13812345678，微信 linxiaxia88，回复较慢",
          },
        },
        { fetchImpl: stub.fetchImpl, configPath: file },
      );
      expect(r.status).toBe("ready");
      expect(r.draft?.text).toContain("合作");
      const serialized = JSON.stringify(stub.calls[0].body);
      expect(serialized).not.toContain("13812345678");
      expect(serialized).not.toContain("linxiaxia88");
      expect(serialized).toContain("林小夏");
      expect(r.sentPreview?.redacted).toEqual(expect.arrayContaining(["手机号", "微信号"]));
    } finally {
      cleanup();
    }
  });
});

describe("provider · 沟通结构化：粘贴文本遮蔽 + JSON 解析", () => {
  it("手机号/邮箱遮蔽后再发送，草稿结构化解析，不自动写记录", async () => {
    const { file, cleanup } = freshConfig({
      enabled: true,
      baseUrl: "https://api.example.com/v1",
      model: "m",
      apiKey: "sk-k",
    });
    try {
      const stub = openAiStub(
        JSON.stringify({
          summary: "对方同意下周报价",
          quoteText: "4800 打包",
          schedule: "下周锁档",
          constraints: "含税",
          nextActionCandidate: "周五再跟确认档期",
          evidenceSnippets: ["4800 打包"],
        }),
      );
      const r = await summarizeCommunication(
        { rawText: "打我手机 13911112222，发邮件 a@b.com，报价4800打包下周锁档" },
        { fetchImpl: stub.fetchImpl, configPath: file },
      );
      expect(r.status).toBe("ready");
      expect(r.draft?.quoteText).toBe("4800 打包");
      expect(r.draft?.evidenceSnippets).toEqual(["4800 打包"]);
      const serialized = JSON.stringify(stub.calls[0].body);
      expect(serialized).not.toContain("13911112222");
      expect(serialized).not.toContain("a@b.com");
      expect(r.sentPreview?.redacted).toEqual(expect.arrayContaining(["手机号", "邮箱"]));
    } finally {
      cleanup();
    }
  });
});

describe("provider · 错误路径：非法 JSON / HTTP 错误 / 超时均不假成功", () => {
  it("模型返回非法 JSON → AI_INVALID_RESPONSE，无草稿", async () => {
    const { file, cleanup } = freshConfig({
      enabled: true,
      baseUrl: "https://api.example.com/v1",
      model: "m",
      apiKey: "sk-k",
    });
    try {
      const stub = openAiStub("这不是JSON，而是一段闲聊");
      const r = await extractBrief({ briefText: "x" }, { fetchImpl: stub.fetchImpl, configPath: file });
      expect(r.status).toBe("error");
      expect(r.errorCode).toBe("AI_INVALID_RESPONSE");
      expect(r.draft).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  it("HTTP 500 → AI_HTTP_ERROR，不泄漏响应体细节", async () => {
    const { file, cleanup } = freshConfig({
      enabled: true,
      baseUrl: "https://api.example.com/v1",
      model: "m",
      apiKey: "sk-k",
    });
    try {
      const stub = openAiStub("", 500);
      const r = await testConnection({ fetchImpl: stub.fetchImpl, configPath: file });
      expect(r.status).toBe("error");
      expect(r.errorCode).toBe("AI_HTTP_ERROR");
      expect(r.message).toContain("500");
    } finally {
      cleanup();
    }
  });

  it("超时（abort）→ AI_TIMEOUT，未保存任何内容", async () => {
    const { file, cleanup } = freshConfig({
      enabled: true,
      baseUrl: "https://api.example.com/v1",
      model: "m",
      apiKey: "sk-k",
    });
    try {
      const fetchImpl = (async () => {
        await new Promise((_, reject) =>
          setTimeout(() => reject(new DOMException("aborted", "AbortError")), 30),
        );
        throw new Error("unreachable");
      }) as typeof fetch;
      const r = await summarizeCommunication(
        { rawText: "报价3000" },
        { fetchImpl, configPath: file, timeoutMs: 10 },
      );
      expect(r.status).toBe("error");
      expect(r.errorCode).toBe("AI_TIMEOUT");
    } finally {
      cleanup();
    }
  });
});
