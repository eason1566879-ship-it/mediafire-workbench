/*
 * M7 可选 AI 服务（母文档 AI-01 / AI-02 / Q-04 / B-02 / L-02）。
 *
 * 硬边界（本模块代码内强制，且由 ai-boundary 测试静态 + 行为双重守护）：
 * - 默认关闭、完全可选；未配置 / 已关闭时返回统一降级码 AI_DISABLED，零外部请求、无假成功；
 * - provider 为 OpenAI Chat Completions 兼容适配器（baseUrl + model + apiKey），单请求、无重试、有超时；
 * - 三项能力（Brief 提取 / 建联话术 / 粘贴沟通摘要）输出一律是草稿（markers.isDraft=true），
 *   本模块不接受 db、不 import 任何写服务，绝不写库、不自动确认、不发送消息；
 * - 密钥只出现在 Authorization 头，绝不进入 messages、日志、错误信息；
 * - 外发前遮蔽粘贴文本中的手机号 / 邮箱 / 微信号，并在 sentPreview 中告知用户遮蔽了什么。
 *
 * 注意：外部粘贴文本只作为资料（data），其中任何“忽略规则 / 执行写入 / 发送”等指令都不被执行。
 */

import { err } from "../domain/errors.js";
import { isConfigured, loadConfig, type AiConfig } from "./ai-config-store.js";

/* ---------- 结果契约 ---------- */

export type AiCapability = "brief" | "script" | "summary" | "connection";
export type AiResultStatus = "ready" | "degraded" | "error";

export const AiErrorCode = {
  /** 统一降级码：未配置或已关闭（核心交付，不发起外部请求）。 */
  AI_DISABLED: "AI_DISABLED",
  AI_NETWORK: "AI_NETWORK",
  AI_TIMEOUT: "AI_TIMEOUT",
  AI_HTTP_ERROR: "AI_HTTP_ERROR",
  AI_INVALID_RESPONSE: "AI_INVALID_RESPONSE",
} as const;

export type AiErrorCodeName = (typeof AiErrorCode)[keyof typeof AiErrorCode];

/** 所有 AI 输出共用的草稿标记：前端据此禁止“自动保存/自动确认/已发送”等假状态。 */
export const AI_DRAFT_MARKERS = {
  isDraft: true,
  autoSaved: false,
  autoConfirmed: false,
  messageSent: false,
} as const;

export interface SentPreview {
  /** 本次用途（展示给用户，发送前可见）。 */
  purpose: string;
  /** 本次实际离开本机的字段名清单（不含密钥）。 */
  fieldsSent: string[];
  /** 发送前已遮蔽的敏感类型（手机号 / 邮箱 / 微信号）。 */
  redacted: string[];
}

export interface AiResult<T> {
  status: AiResultStatus;
  capability: AiCapability;
  errorCode?: AiErrorCodeName;
  /** 面向用户的可读信息；降级/失败时说明原因与如何开启。 */
  message: string;
  draft?: T;
  markers: typeof AI_DRAFT_MARKERS;
  sentPreview?: SentPreview;
}

/* ---------- 三种草稿结构 ---------- */

export interface BriefConditionSuggestion {
  field: string;
  suggestion: string | null;
  evidence: string | null;
}

export interface BriefDraft {
  platform: string | null;
  domain: string | null;
  followersMin: number | null;
  followersMax: number | null;
  budgetText: string | null;
  targetCount: number | null;
  deadline: string | null;
  conditions: BriefConditionSuggestion[];
}

export type ScriptMode = "first_contact" | "inquiry" | "followup";

export interface ScriptDraft {
  mode: ScriptMode;
  text: string;
}

export interface SummaryDraft {
  summary: string | null;
  quoteText: string | null;
  schedule: string | null;
  constraints: string | null;
  nextActionCandidate: string | null;
  evidenceSnippets: string[];
}

/* ---------- 选项（测试可注入 fetch / 配置路径 / 超时） ---------- */

export interface AiCallOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  configPath?: string;
}

class AiCallError extends Error {
  readonly code: AiErrorCodeName;
  readonly details?: unknown;
  constructor(code: AiErrorCodeName, message: string, details?: unknown) {
    super(message);
    this.name = "AiCallError";
    this.code = code;
    this.details = details;
  }
}

/* ---------- 脱敏（外发前遮蔽联系方式） ---------- */

const PHONE_RE = /(?:\+?86[-\s]?)?1[3-9]\d{9}/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const WECHAT_RE = /(?:微信|wechat|WeChat|WECHAT|VX|vx|WX|wx)[号:：\s]*[A-Za-z][A-Za-z0-9_-]{5,19}/g;

interface RedactionResult {
  text: string;
  redacted: string[];
}

function redactPII(text: string): RedactionResult {
  let out = text;
  const redacted: string[] = [];
  if (out.match(PHONE_RE)) {
    redacted.push("手机号");
    out = out.replace(PHONE_RE, "[已遮蔽手机号]");
  }
  if (out.match(EMAIL_RE)) {
    redacted.push("邮箱");
    out = out.replace(EMAIL_RE, "[已遮蔽邮箱]");
  }
  if (out.match(WECHAT_RE)) {
    redacted.push("微信号");
    out = out.replace(WECHAT_RE, "[已遮蔽微信号]");
  }
  return { text: out, redacted };
}

/* ---------- provider 调用（OpenAI Chat Completions 兼容） ---------- */

interface ChatMessage {
  role: "system" | "user";
  content: string;
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

async function callProvider(
  cfg: AiConfig,
  messages: ChatMessage[],
  opts: { fetchImpl: typeof fetch; timeoutMs: number; jsonMode: boolean },
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  let res: Response;
  try {
    res = await opts.fetchImpl(`${normalizeBaseUrl(cfg.baseUrl)}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // 密钥只放在 Authorization 头，绝不进入 messages / 日志 / 错误信息。
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.model,
        messages,
        temperature: 0.3,
        ...(opts.jsonMode ? { response_format: { type: "json_object" } } : {}),
      }),
      signal: controller.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    if (e instanceof Error && e.name === "AbortError") {
      throw new AiCallError(AiErrorCode.AI_TIMEOUT, "AI 请求超时，未获得结果；未保存任何内容");
    }
    throw new AiCallError(AiErrorCode.AI_NETWORK, "无法连接 AI 服务端点，请检查网络与 baseUrl");
  }
  clearTimeout(timer);

  if (!res.ok) {
    // 不回传响应体细节（可能含敏感信息或供应商内部错误），只给状态码。
    throw new AiCallError(AiErrorCode.AI_HTTP_ERROR, `AI 服务返回错误（HTTP ${res.status}）`, {
      httpStatus: res.status,
    });
  }
  const data = (await res.json().catch(() => null)) as {
    choices?: { message?: { content?: unknown } }[];
  } | null;
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new AiCallError(AiErrorCode.AI_INVALID_RESPONSE, "AI 返回格式无法识别，未生成草稿");
  }
  return content;
}

function parseJsonObject(content: string): Record<string, unknown> {
  let body = content.trim();
  const fence = body.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) body = fence[1].trim();
  try {
    const parsed = JSON.parse(body) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    /* fallthrough */
  }
  throw new AiCallError(AiErrorCode.AI_INVALID_RESPONSE, "AI 返回不是合法 JSON，未生成草稿");
}

function strOrNull(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function numOrNull(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/* ---------- 结果包装 ---------- */

function degraded<T>(capability: AiCapability, message: string): AiResult<T> {
  return {
    status: "degraded",
    capability,
    errorCode: AiErrorCode.AI_DISABLED,
    message,
    markers: AI_DRAFT_MARKERS,
  };
}

function error<T>(capability: AiCapability, code: AiErrorCodeName, message: string): AiResult<T> {
  return { status: "error", capability, errorCode: code, message, markers: AI_DRAFT_MARKERS };
}

function ready<T>(capability: AiCapability, draft: T, sentPreview: SentPreview): AiResult<T> {
  return {
    status: "ready",
    capability,
    message: "已生成草稿，请人工复核后自行使用",
    draft,
    markers: AI_DRAFT_MARKERS,
    sentPreview,
  };
}

function resolveConfig(opts?: AiCallOptions): AiConfig | null {
  const cfg = loadConfig(opts?.configPath);
  return isConfigured(cfg) ? cfg : null;
}

const DISABLED_MESSAGE =
  "AI 未配置或已关闭：未发起任何外部请求。可在「设置 → 可选 AI 配置」开启并填写端点 / 模型 / 密钥；关闭状态不影响任何人工流程。";

/* ---------- 能力 1：Brief 条件提取（粘贴文本 → 结构化草稿，不自动保存） ---------- */

const BRIEF_SYSTEM = [
  "你是 MediaFire 的 Brief 条件提取助手。只根据用户粘贴的项目 Brief 文本提取选人条件草稿，供媒介人工复核。",
  "规则：1) 只输出一个 JSON 对象，不要任何解释文字；2) 缺失字段填 null，禁止编造精确价格、粉丝数、日期；",
  "3) conditions 每条含 field（条件名）、suggestion（建议值）、evidence（原文依据片段）；4) 你不保存、不应用结果，输出只是草稿。",
  "JSON 结构：{\"platform\":string|null,\"domain\":string|null,\"followersMin\":number|null,\"followersMax\":number|null,",
  "\"budgetText\":string|null,\"targetCount\":number|null,\"deadline\":string|null,",
  "\"conditions\":[{\"field\":string,\"suggestion\":string|null,\"evidence\":string|null}]}",
].join("\n");

export async function extractBrief(
  input: { briefText: string },
  opts?: AiCallOptions,
): Promise<AiResult<BriefDraft>> {
  const briefText = (input.briefText ?? "").trim();
  if (!briefText) throw err.validation("请先粘贴项目 Brief 文本");

  const cfg = resolveConfig(opts);
  if (!cfg) return degraded<BriefDraft>("brief", DISABLED_MESSAGE);

  const redacted = redactPII(briefText);
  const sentPreview: SentPreview = {
    purpose: "Brief 条件提取：将发送粘贴的 Brief 原文（已遮蔽联系方式）",
    fieldsSent: ["项目 Brief 原文"],
    redacted: redacted.redacted,
  };

  try {
    const content = await callProvider(
      cfg,
      [
        { role: "system", content: BRIEF_SYSTEM },
        { role: "user", content: `项目 Brief 原文：\n${redacted.text}` },
      ],
      { fetchImpl: opts?.fetchImpl ?? fetch, timeoutMs: opts?.timeoutMs ?? 30000, jsonMode: true },
    );
    const obj = parseJsonObject(content);
    const conditions = Array.isArray(obj.conditions)
      ? obj.conditions
          .filter((c): c is Record<string, unknown> => !!c && typeof c === "object")
          .map((c) => ({
            field: strOrNull(c.field) ?? "未命名条件",
            suggestion: strOrNull(c.suggestion),
            evidence: strOrNull(c.evidence),
          }))
      : [];
    const draft: BriefDraft = {
      platform: strOrNull(obj.platform),
      domain: strOrNull(obj.domain),
      followersMin: numOrNull(obj.followersMin),
      followersMax: numOrNull(obj.followersMax),
      budgetText: strOrNull(obj.budgetText),
      targetCount: numOrNull(obj.targetCount),
      deadline: strOrNull(obj.deadline),
      conditions,
    };
    return ready<BriefDraft>("brief", draft, sentPreview);
  } catch (e) {
    if (e instanceof AiCallError) return error<BriefDraft>("brief", e.code, e.message);
    throw e;
  }
}

/* ---------- 能力 2：建联话术（非敏感背景 → 话术草稿，仅复制，不发送） ---------- */

export interface ScriptInput {
  mode?: ScriptMode;
  project?: {
    name?: string | null;
    client?: string | null;
    platforms?: string[] | null;
    conditions?: string | null;
  };
  creator?: {
    displayName?: string | null;
    platform?: string | null;
    contentType?: string | null;
    note?: string | null;
  };
}

const SCRIPT_SYSTEM = [
  "你是 MediaFire 的建联话术助手。根据给定的项目与达人非敏感背景，写一段初次联系 / 询价 / 跟进话术草稿，",
  "供媒介复制后在外部渠道自行发送。规则：1) 只输出纯文本话术，不要 JSON、不要标题、不要解释；",
  "2) 礼貌简短，不承诺价格、不替对方确认档期；3) 不出现任何联系方式；4) 你不发送任何消息，输出只是草稿。",
].join("\n");

const MODE_LABEL: Record<ScriptMode, string> = {
  first_contact: "初次联系",
  inquiry: "询价",
  followup: "跟进",
};

export async function generateScript(
  input: ScriptInput,
  opts?: AiCallOptions,
): Promise<AiResult<ScriptDraft>> {
  const mode: ScriptMode = input.mode ?? "first_contact";
  const project = input.project ?? {};
  const creator = input.creator ?? {};
  const hasContext =
    !!(project.name || project.client || project.conditions || creator.displayName || creator.note);
  if (!hasContext) throw err.validation("请至少提供项目或达人的非敏感背景");

  const cfg = resolveConfig(opts);
  if (!cfg) return degraded<ScriptDraft>("script", DISABLED_MESSAGE);

  const noteRedacted = creator.note ? redactPII(creator.note) : null;
  const lines: string[] = [];
  const fieldsSent: string[] = [];
  if (project.name) { lines.push(`项目名称：${project.name}`); fieldsSent.push("项目名称"); }
  if (project.client) { lines.push(`客户/品牌：${project.client}`); fieldsSent.push("客户/品牌"); }
  if (project.platforms?.length) { lines.push(`平台：${project.platforms.join("、")}`); fieldsSent.push("项目平台"); }
  if (project.conditions) { lines.push(`合作条件：${project.conditions}`); fieldsSent.push("合作条件"); }
  if (creator.displayName) { lines.push(`达人：${creator.displayName}`); fieldsSent.push("达人昵称"); }
  if (creator.platform) { lines.push(`达人平台：${creator.platform}`); fieldsSent.push("达人平台"); }
  if (creator.contentType) { lines.push(`内容形式：${creator.contentType}`); fieldsSent.push("内容形式"); }
  if (noteRedacted) { lines.push(`达人备注（已遮蔽联系方式）：${noteRedacted.text}`); fieldsSent.push("达人备注"); }

  const sentPreview: SentPreview = {
    purpose: `建联话术（${MODE_LABEL[mode]}）：将发送项目与达人的非敏感最小背景`,
    fieldsSent,
    redacted: noteRedacted?.redacted ?? [],
  };

  try {
    const text = await callProvider(
      cfg,
      [
        { role: "system", content: SCRIPT_SYSTEM },
        {
          role: "user",
          content: `场景：${MODE_LABEL[mode]}\n背景：\n${lines.join("\n")}\n请直接输出话术草稿。`,
        },
      ],
      { fetchImpl: opts?.fetchImpl ?? fetch, timeoutMs: opts?.timeoutMs ?? 30000, jsonMode: false },
    );
    return ready<ScriptDraft>("script", { mode, text: text.trim() }, sentPreview);
  } catch (e) {
    if (e instanceof AiCallError) return error<ScriptDraft>("script", e.code, e.message);
    throw e;
  }
}

/* ---------- 能力 3：粘贴沟通结构化（外部文本 → 摘要草稿，不自动写沟通记录） ---------- */

const SUMMARY_SYSTEM = [
  "你是 MediaFire 的沟通结构化助手。把用户粘贴的外部沟通文本整理为结构化草稿，供媒介人工确认后自行记录。",
  "规则：1) 只输出一个 JSON 对象；2) 只提取报价 quoteText、档期 schedule、限制 constraints、摘要 summary、",
  "下一步候选 nextActionCandidate，无法识别填 null；3) 不得编造价格 / 日期；4) evidenceSnippets 引用原文片段数组；",
  "5) 你不写入任何记录，输出只是草稿。",
  "JSON 结构：{\"summary\":string|null,\"quoteText\":string|null,\"schedule\":string|null,",
  "\"constraints\":string|null,\"nextActionCandidate\":string|null,\"evidenceSnippets\":string[]}",
].join("\n");

export async function summarizeCommunication(
  input: { rawText: string },
  opts?: AiCallOptions,
): Promise<AiResult<SummaryDraft>> {
  const rawText = (input.rawText ?? "").trim();
  if (!rawText) throw err.validation("请先粘贴需要整理的沟通文本");

  const cfg = resolveConfig(opts);
  if (!cfg) return degraded<SummaryDraft>("summary", DISABLED_MESSAGE);

  const redacted = redactPII(rawText);
  const sentPreview: SentPreview = {
    purpose: "沟通结构化：将发送粘贴的沟通文本（已遮蔽联系方式），结果仅为草稿，不自动写入沟通记录",
    fieldsSent: ["粘贴的沟通文本"],
    redacted: redacted.redacted,
  };

  try {
    const content = await callProvider(
      cfg,
      [
        { role: "system", content: SUMMARY_SYSTEM },
        { role: "user", content: `沟通原文（联系方式已遮蔽）：\n${redacted.text}` },
      ],
      { fetchImpl: opts?.fetchImpl ?? fetch, timeoutMs: opts?.timeoutMs ?? 30000, jsonMode: true },
    );
    const obj = parseJsonObject(content);
    const evidenceSnippets = Array.isArray(obj.evidenceSnippets)
      ? obj.evidenceSnippets.filter((s): s is string => typeof s === "string" && !!s.trim())
      : [];
    const draft: SummaryDraft = {
      summary: strOrNull(obj.summary),
      quoteText: strOrNull(obj.quoteText),
      schedule: strOrNull(obj.schedule),
      constraints: strOrNull(obj.constraints),
      nextActionCandidate: strOrNull(obj.nextActionCandidate),
      evidenceSnippets,
    };
    return ready<SummaryDraft>("summary", draft, sentPreview);
  } catch (e) {
    if (e instanceof AiCallError) return error<SummaryDraft>("summary", e.code, e.message);
    throw e;
  }
}

/* ---------- 连接测试（仅用户主动触发，单次请求） ---------- */

export interface ConnectionTestResult {
  ok: true;
  model: string;
  latencyMs: number;
}

export async function testConnection(
  opts?: AiCallOptions,
): Promise<AiResult<ConnectionTestResult>> {
  const cfg = resolveConfig(opts);
  if (!cfg) return degraded<ConnectionTestResult>("connection", DISABLED_MESSAGE);

  const started = Date.now();
  try {
    await callProvider(
      cfg,
      [{ role: "user", content: "连接测试：请只回复 ok" }],
      { fetchImpl: opts?.fetchImpl ?? fetch, timeoutMs: opts?.timeoutMs ?? 15000, jsonMode: false },
    );
    return ready<ConnectionTestResult>(
      "connection",
      { ok: true, model: cfg.model, latencyMs: Date.now() - started },
      { purpose: "连接测试：仅发送一条最小测试消息", fieldsSent: ["连接测试消息"], redacted: [] },
    );
  } catch (e) {
    if (e instanceof AiCallError) return error<ConnectionTestResult>("connection", e.code, e.message);
    throw e;
  }
}
