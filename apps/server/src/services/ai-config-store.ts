/*
 * M7 可选 AI 受限配置存储（母文档 AI-02 / L-02 / L-03）。
 *
 * 边界：
 * - 配置独立存放于 data/ai-config.json（data/ 已被 .gitignore 排除），
 *   不进数据库、不进普通备份（备份只打包 sqlite 快照 + manifest）、不进日志、不进错误信息；
 * - 默认关闭；文件缺失 / 损坏时按“未配置”安全降级，绝不抛错阻断主流程；
 * - 密钥仅本机服务读取，对外（HTTP / 日志）只回传掩码；前端可单独清除密钥；
 * - 本模块不 import 任何业务写服务，不接受 db，无写库能力。
 */

import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DATA_DIR } from "../config.js";
import { err } from "../domain/errors.js";
import { nowIso } from "../domain/ids.js";

/** 落盘配置结构（文件内才出现明文密钥；任何对外 DTO 都不含 apiKey 原文）。 */
export interface AiConfig {
  enabled: boolean;
  baseUrl: string;
  model: string;
  apiKey: string;
  updatedAt: string | null;
}

interface SavedProfile extends AiConfig {
  id: string;
  label: string;
  contextWindow: number | null;
}
interface ProfileStore {
  version: 2;
  defaultId: string;
  profiles: SavedProfile[];
}
export interface SaveProfileInput {
  id?: string;
  label: string;
  endpoint: string;
  model: string;
  apiKey?: string;
  enabled?: boolean;
  clearKey?: boolean;
  contextWindow?: number | null;
}

/** 对外状态 DTO：密钥只给掩码，绝不回传原文。 */
export interface AiConfigStatus {
  enabled: boolean;
  /** enabled 且 baseUrl/model/key 齐备才可发起调用；否则视为降级（AI_DISABLED）。 */
  configured: boolean;
  baseUrl: string;
  model: string;
  hasKey: boolean;
  apiKeyMasked: string | null;
  updatedAt: string | null;
}

export interface SaveAiConfigInput {
  enabled?: boolean;
  baseUrl?: string;
  model?: string;
  /** 明文密钥；留空表示保留已保存密钥；配合 clearKey 才会清空。 */
  apiKey?: string;
  /** 单独清除已保存密钥（不清空端点 / 模型）。 */
  clearKey?: boolean;
}

const DEFAULT_CONFIG: AiConfig = {
  enabled: false,
  baseUrl: "",
  model: "",
  apiKey: "",
  updatedAt: null,
};

/**
 * 配置文件路径。测试 / 隔离空间通过参数或环境变量覆盖，绝不触碰正式 data/。
 */
export function resolveConfigPath(override?: string): string {
  if (override) return path.resolve(override);
  const env = process.env.CREATORDESK_AI_CONFIG_PATH;
  return env ? path.resolve(env) : path.join(DATA_DIR, "ai-config.json");
}

/** 密钥掩码：仅留末 4 位，前面用圆点；短密钥整体打码。空值返回 null。 */
export function maskApiKey(key: string | null | undefined): string | null {
  const k = (key ?? "").trim();
  if (!k) return null;
  if (k.length <= 4) return "••••";
  const visible = k.slice(-4);
  const hidden = "•".repeat(Math.min(k.length - 4, 12));
  return `${hidden}${visible}`;
}

const emptyStore = (): ProfileStore => ({ version: 2, defaultId: "", profiles: [] });

/** Reading an existing single-model file never rewrites it. */
function readStore(configPath?: string): ProfileStore {
  const file = resolveConfigPath(configPath);
  if (!existsSync(file)) return emptyStore();
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    if (raw.version === 2) {
      if (!Array.isArray(raw.profiles) || !raw.profiles.every((p: SavedProfile) =>
        p && typeof p.id === "string" && typeof p.label === "string" && typeof p.apiKey === "string" &&
        typeof p.baseUrl === "string" && typeof p.model === "string" && typeof p.enabled === "boolean"
      ) || !raw.profiles.some((p: SavedProfile) => p.id === raw.defaultId)) return emptyStore();
      return raw;
    }
    const legacy: SavedProfile = {
      id: "legacy",
      label: typeof raw.model === "string" && raw.model.trim() ? raw.model.trim() : "默认模型",
      contextWindow: null,
      enabled: raw.enabled === true,
      baseUrl: typeof raw.baseUrl === "string" ? raw.baseUrl.trim() : "",
      model: typeof raw.model === "string" ? raw.model.trim() : "",
      apiKey: typeof raw.apiKey === "string" ? raw.apiKey : "",
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : null,
    };
    return { version: 2, defaultId: legacy.id, profiles: [legacy] };
  } catch {
    return emptyStore();
  }
}

export function resolveAiProfile(configPath?: string, profileId?: string): SavedProfile | undefined {
  const store = readStore(configPath);
  const profile = store.profiles.find(p => p.id === (profileId ?? store.defaultId));
  if (profileId !== undefined && !profile) throw err.notFound("模型配置已不存在，请重新选择");
  return profile;
}

export function loadConfig(configPath?: string): AiConfig {
  return resolveAiProfile(configPath) ?? { ...DEFAULT_CONFIG };
}

function profileList(store: ProfileStore) {
  return { defaultId: store.defaultId, profiles: store.profiles.map(p => ({
    id: p.id, label: p.label, endpoint: p.baseUrl, model: p.model, hasKey: !!p.apiKey.trim(),
    enabled: p.enabled, contextWindow: p.contextWindow ?? null,
  })) };
}
export function listAiProfiles(configPath?: string) { return profileList(readStore(configPath)); }

/** 是否具备发起调用的最小条件（开关开 + 端点 + 模型 + 密钥）。 */
export function isConfigured(cfg: AiConfig): boolean {
  return cfg.enabled && !!cfg.baseUrl && !!cfg.model && !!cfg.apiKey.trim();
}

export function toStatus(cfg: AiConfig): AiConfigStatus {
  return {
    enabled: cfg.enabled,
    configured: isConfigured(cfg),
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    hasKey: !!cfg.apiKey.trim(),
    apiKeyMasked: maskApiKey(cfg.apiKey),
    updatedAt: cfg.updatedAt,
  };
}

/**
 * 保存配置。原子写入（临时文件 → 改名），尽力收紧本机文件权限（0600）。
 * 启用时强制校验端点 / 模型 / 密钥；关闭时允许清空。
 */
function writeStore(store: ProfileStore, configPath?: string) {
  const file = resolveConfigPath(configPath);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${randomUUID()}`;
  writeFileSync(tmp, JSON.stringify(store, null, 2), { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    // Windows 上 chmod 仅影响只读位，ACL 由操作系统账号隔离；尽力而为，不阻断。
  }
  renameSync(tmp, file);
}

export function endpointIdentity(endpoint: string): string {
  return endpoint.trim().replace(/\/+$/, "");
}

function checkedText(value: unknown, label: string, limit: number) {
  if (typeof value !== "string" || value.length > limit) throw err.validation(label + "无效");
  return value.trim();
}

function updateProfile(store: ProfileStore, input: SaveProfileInput, configPath?: string) {
  const current = store.profiles.find(p => p.id === input.id);
  if (input.id !== undefined && !current) throw err.notFound("模型配置已不存在，请重新选择");
  const label = checkedText(input.label, "显示名称", 160);
  if (!label) throw err.validation("请填写模型的显示名称");
  const baseUrl = checkedText(input.endpoint, "服务地址", 2048);
  if (baseUrl) {
    let url: URL;
    try { url = new URL(baseUrl); } catch { throw err.validation("baseUrl 必须是有效的 http 或 https 地址"); }
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw err.validation("baseUrl 只支持不含凭据、查询或片段的 http/https 基础地址");
    }
  }
  const model = checkedText(input.model, "模型名称", 256);
  const contextWindow = input.contextWindow === undefined ? current?.contextWindow ?? null : input.contextWindow;
  if (contextWindow !== null && (!Number.isSafeInteger(contextWindow) || contextWindow <= 0)) throw err.validation("上下文窗口须为正整数");
  if (input.enabled !== undefined && typeof input.enabled !== "boolean") throw err.validation("启用状态无效");
  if (input.clearKey !== undefined && typeof input.clearKey !== "boolean") throw err.validation("清除密钥选项无效");
  const enabled = input.enabled ?? current?.enabled ?? true;
  const newKey = input.apiKey === undefined ? "" : checkedText(input.apiKey, "API 密钥", 16384);
  const sameEndpoint = current && endpointIdentity(current.baseUrl) === endpointIdentity(baseUrl);
  if (current?.apiKey && !sameEndpoint && !newKey && !input.clearKey) throw err.validation("服务地址已更改，请输入新地址的密钥或清除原密钥");
  const apiKey = input.clearKey ? "" : newKey || (sameEndpoint ? current.apiKey : "");
  if (enabled && !baseUrl) throw err.validation("启用 AI 需要填写服务端点（baseUrl）");
  if (enabled && !model) throw err.validation("启用 AI 需要填写模型名称");
  if (enabled && !apiKey && !input.clearKey) throw err.validation("启用 AI 需要填写 API 密钥");
  const next: SavedProfile = { id: current?.id ?? randomUUID(), label, baseUrl, model, apiKey, enabled, contextWindow, updatedAt: nowIso() };
  if (current) store.profiles[store.profiles.indexOf(current)] = next;
  else store.profiles.push(next);
  if (!store.defaultId) store.defaultId = next.id;
  writeStore(store, configPath);
  return next;
}

export function saveAiProfile(input: SaveProfileInput, configPath?: string) {
  const store = readStore(configPath);
  updateProfile(store, input, configPath);
  return profileList(store);
}

export function setDefaultAiProfile(id: string, configPath?: string) {
  const store = readStore(configPath);
  if (!store.profiles.some(p => p.id === id)) throw err.notFound("模型配置已不存在，请重新选择");
  store.defaultId = id;
  writeStore(store, configPath);
  return profileList(store);
}

export function saveConfig(input: SaveAiConfigInput, configPath?: string): AiConfigStatus {
  const store = readStore(configPath);
  const current = store.profiles.find(p => p.id === store.defaultId);
  return toStatus(updateProfile(store, {
    id: current?.id,
    label: current?.label || input.model || "默认模型",
    endpoint: input.baseUrl ?? current?.baseUrl ?? "",
    model: input.model ?? current?.model ?? "",
    enabled: input.enabled ?? current?.enabled ?? false,
    apiKey: input.apiKey,
    clearKey: input.clearKey,
  }, configPath));
}
