/*
 * M7 可选 AI API 封装（M7 所有）。
 * 全部经公共 client；AI 结果一律是草稿信封（markers.isDraft），本层不做任何自动保存/确认/发送。
 * 后端契约见 apps/server/src/services/ai-service.ts。
 */
import { api } from "./client";

/* ---------- 配置状态（密钥仅掩码，绝不回传原文） ---------- */

export interface AiConfigStatus {
  enabled: boolean;
  configured: boolean;
  baseUrl: string;
  model: string;
  hasKey: boolean;
  apiKeyMasked: string | null;
  updatedAt: string | null;
}

export interface SaveAiConfigBody {
  enabled?: boolean;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  clearKey?: boolean;
}

/* ---------- 通用结果信封 ---------- */

export type AiResultStatus = "ready" | "degraded" | "error";

export interface AiSentPreview {
  purpose: string;
  fieldsSent: string[];
  redacted: string[];
}

export interface AiDraftMarkers {
  isDraft: true;
  autoSaved: false;
  autoConfirmed: false;
  messageSent: false;
}

export interface AiResult<T> {
  status: AiResultStatus;
  capability: "brief" | "script" | "summary" | "connection";
  errorCode?: string;
  message: string;
  draft?: T;
  markers: AiDraftMarkers;
  sentPreview?: AiSentPreview;
}

/* ---------- 三种草稿结构（与服务端对齐） ---------- */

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

export interface ConnectionTestResult {
  ok: true;
  model: string;
  latencyMs: number;
}

export interface ScriptRequest {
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

export const aiApi = {
  status: () => api.get<AiConfigStatus>("/ai/status"),
  saveConfig: (body: SaveAiConfigBody) => api.post<AiConfigStatus>("/ai/config", body),
  testConnection: () => api.post<AiResult<ConnectionTestResult>>("/ai/test-connection"),
  extractBrief: (briefText: string) =>
    api.post<AiResult<BriefDraft>>("/ai/extract-brief", { briefText }),
  script: (body: ScriptRequest) => api.post<AiResult<ScriptDraft>>("/ai/script", body),
  summarize: (rawText: string) => api.post<AiResult<SummaryDraft>>("/ai/summarize", { rawText }),
};
