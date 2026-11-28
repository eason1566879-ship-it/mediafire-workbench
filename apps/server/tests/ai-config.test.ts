/*
 * M7 · 配置安全（AI-02 / L-02 / L-03）。
 * 配置读写、密钥掩码、清除生效；密钥不进日志 / 普通备份 / 错误信息；损坏文件安全降级。
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import {
  loadConfig,
  saveConfig,
  toStatus,
  maskApiKey,
  resolveConfigPath,
} from "../src/services/ai-config-store.js";
import { createBackup } from "../src/services/backup-service.js";
import { freshTestDb } from "./helpers.js";

function freshConfigFile() {
  const dir = mkdtempSync(path.join(tmpdir(), "cd-aicfg-"));
  const file = path.join(dir, "ai-config.json");
  return { file, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

afterEach(() => vi.restoreAllMocks());

describe("配置读写与掩码", () => {
  it("保存后读回一致；对外状态只给掩码，不回传原文", () => {
    const { file, cleanup } = freshConfigFile();
    try {
      const status = saveConfig(
        { enabled: true, baseUrl: "https://api.example.com/v1", model: "m", apiKey: "sk-secret-abc123456" },
        file,
      );
      expect(status.configured).toBe(true);
      expect(status.hasKey).toBe(true);
      expect(status.apiKeyMasked).not.toBeNull();
      expect(status.apiKeyMasked).not.toContain("secret-abc123456");
      expect(status.apiKeyMasked?.endsWith("3456")).toBe(true);

      const loaded = loadConfig(file);
      expect(loaded.apiKey).toBe("sk-secret-abc123456");
      expect(loaded.enabled).toBe(true);
    } finally {
      cleanup();
    }
  });

  it("maskApiKey 短密钥整体打码，空值返回 null", () => {
    expect(maskApiKey("ab")).toBe("••••");
    expect(maskApiKey("")).toBeNull();
    expect(maskApiKey(null)).toBeNull();
  });

  it("clearKey 只清密钥，保留端点与模型", () => {
    const { file, cleanup } = freshConfigFile();
    try {
      saveConfig({ enabled: true, baseUrl: "https://x/v1", model: "m", apiKey: "sk-a" }, file);
      const status = saveConfig({ clearKey: true }, file);
      expect(status.hasKey).toBe(false);
      expect(status.apiKeyMasked).toBeNull();
      const loaded = loadConfig(file);
      expect(loaded.apiKey).toBe("");
      expect(loaded.baseUrl).toBe("https://x/v1");
      expect(loaded.model).toBe("m");
    } finally {
      cleanup();
    }
  });
});

describe("配置校验", () => {
  it("启用时缺端点/模型/密钥、非法协议均抛 VALIDATION_ERROR，错误信息不含密钥", () => {
    const { file, cleanup } = freshConfigFile();
    try {
      expect(() => saveConfig({ enabled: true }, file)).toThrow(/baseUrl/);
      expect(() =>
        saveConfig({ enabled: true, baseUrl: "ftp://x", model: "m", apiKey: "sk-a" }, file),
      ).toThrow(/http/);
      expect(() =>
        saveConfig({ enabled: true, baseUrl: "https://x/v1", model: "m" }, file),
      ).toThrow(/密钥/);
      expect(() =>
        saveConfig({ enabled: true, baseUrl: "https://x/v1", apiKey: "sk-secret-xyz" }, file),
      ).toThrow(/模型/);
    } finally {
      cleanup();
    }
  });

  it("关闭状态允许保存空端点，不强制密钥", () => {
    const { file, cleanup } = freshConfigFile();
    try {
      const status = saveConfig({ enabled: false }, file);
      expect(status.enabled).toBe(false);
      expect(status.configured).toBe(false);
    } finally {
      cleanup();
    }
  });
});

describe("损坏文件安全降级", () => {
  it("JSON 损坏时 loadConfig 返回关闭默认，不抛错、不打印内容", () => {
    const { file, cleanup } = freshConfigFile();
    try {
      writeFileSync(file, "{ 这不是合法JSON ", "utf8");
      const cfg = loadConfig(file);
      expect(cfg.enabled).toBe(false);
      expect(cfg.apiKey).toBe("");
      expect(toStatus(cfg).configured).toBe(false);
    } finally {
      cleanup();
    }
  });

  it("文件缺失时返回关闭默认", () => {
    const { file, cleanup } = freshConfigFile();
    try {
      expect(existsSync(file)).toBe(false);
      const cfg = loadConfig(file);
      expect(cfg.enabled).toBe(false);
    } finally {
      cleanup();
    }
  });
});

describe("密钥不进日志 / 普通备份 / 错误信息", () => {
  it("保存过程不向 console 打印密钥；校验错误信息不含密钥", () => {
    const { file, cleanup } = freshConfigFile();
    try {
      const logs: string[] = [];
      vi.spyOn(console, "log").mockImplementation((...a) => logs.push(a.join(" ")));
      vi.spyOn(console, "error").mockImplementation((...a) => logs.push(a.join(" ")));
      saveConfig({ enabled: true, baseUrl: "https://x/v1", model: "m", apiKey: "sk-log-secret-999" }, file);
      expect(logs.join("\n")).not.toContain("sk-log-secret-999");

      try {
        saveConfig({ enabled: true, apiKey: "sk-log-secret-999" }, file);
      } catch (e) {
        expect(String(e.message)).not.toContain("sk-log-secret-999");
      }
    } finally {
      cleanup();
    }
  });

  it("普通备份只含数据库快照+清单，不含 ai-config.json 与密钥", () => {
    const { db, cleanup } = freshTestDb();
    const backupDir = mkdtempSync(path.join(tmpdir(), "cd-aibak-"));
    try {
      const manifest = createBackup(db, { backupDir, reason: "test" });
      const zip = new AdmZip(readFileSync(manifest.path));
      const entries = zip.getEntries().map((e) => e.entryName);
      expect(entries).toContain("database.sqlite");
      expect(entries).toContain("manifest.json");
      // 备份包内不出现独立 AI 配置文件
      expect(entries.some((n) => n.includes("ai-config"))).toBe(false);
      const manifestText = zip.readAsText("manifest.json");
      expect(manifestText).not.toContain("sk-");
    } finally {
      cleanup();
      rmSync(backupDir, { recursive: true, force: true });
    }
  });

  it("配置文件位于 data/ 独立位置，不在备份目录内", () => {
    const cfgPath = resolveConfigPath();
    expect(cfgPath.endsWith("ai-config.json")).toBe(true);
    expect(path.dirname(cfgPath)).not.toBe(path.resolve(process.cwd(), "backups"));
  });
});
