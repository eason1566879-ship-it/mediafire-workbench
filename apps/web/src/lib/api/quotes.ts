/*
 * M5 报价 / 提报 / 确认 / 导出 API 层（仅本模块对接后端，金额单位：分）。
 * 复用公共 client；页面不自行拼 fetch。
 */
import { api as rawApi, postForBlob as rawPostForBlob } from "./client.js";

/** 本模块统一在 /api 下调用（与既有 api 包装约定一致）。 */
const api = {
  get: <T>(p: string) => rawApi.get<T>(`/api${p}`),
  post: <T>(p: string, body?: unknown) => rawApi.post<T>(`/api${p}`, body),
};

/* ---------- DTO（与后端 domain/types、服务返回对齐） ---------- */

export type Platform = "xiaohongshu" | "douyin" | "weibo" | "bilibili" | "wechat";
export type ContentType = "image_text" | "video" | "live" | "other";
export type PricingMode = "itemized" | "package";
export type TaxBasis = "inclusive" | "exclusive" | "unknown";
export type QuoteStatus = "draft" | "valid" | "expired" | "withdrawn";
export type BatchStatus = "draft" | "locked" | "submitted" | "feedback";
export type FeedbackStatus = "pending" | "approved" | "rejected" | "adjustment";

export interface AccountDTO {
  id: string;
  platform: Platform;
  platformUserId: string;
  nickname: string | null;
  profileUrl: string | null;
  followers: number | null;
  followersObservedAt: string | null;
  createdAt: string;
}

export interface CreatorDTO {
  id: string;
  displayName: string;
  bio: string | null;
  status: string;
  accounts: AccountDTO[];
}

export interface DeliverableDTO {
  id: string;
  opportunityId: string;
  accountId: string | null;
  contentType: ContentType;
  quantity: number;
  status: string;
  createdAt: string;
}

export interface OpportunityDTO {
  id: string;
  projectId: string;
  creatorId: string;
  name: string;
  status: string;
  deliverables: DeliverableDTO[];
  primaryContactId: string | null;
  createdAt: string;
}

export interface ProjectDTO {
  id: string;
  name: string;
  status: string;
  createdAt: string;
}

export interface QuoteLineDTO {
  deliverableId: string;
  quantity: number;
  unitPriceCents: number;
  lineAmountCents: number;
}

export interface QuoteRevisionDTO {
  id: string;
  opportunityId: string;
  revisionNo: number;
  providerName: string;
  providerContactId: string | null;
  pricingMode: PricingMode;
  deliverableIds: string[];
  lines: QuoteLineDTO[];
  packageAmountCents: number | null;
  taxBasis: TaxBasis;
  validUntil: string | null;
  conditions: string | null;
  status: QuoteStatus;
  createdAt: string;
}

export interface SnapshotScope {
  deliverableId: string;
  contentType: ContentType;
  quantity: number;
}

export interface BatchSnapshot {
  creatorDisplayName: string | null;
  accountNicknames: string[];
  scope: SnapshotScope[];
  clientPriceCents: number | null;
}

export interface DeliverableFeedback {
  feedback: FeedbackStatus;
  note: string | null;
}

export interface SubmissionItemDTO {
  id: string;
  opportunityId: string;
  deliverableIds: string[];
  clientPriceCents: number | null;
  feedback: FeedbackStatus;
  feedbackNote: string | null;
  deliverableFeedback: Record<string, DeliverableFeedback>;
  snapshot: BatchSnapshot | null;
}

export interface SubmissionBatchDTO {
  id: string;
  projectId: string;
  name: string;
  status: BatchStatus;
  items: SubmissionItemDTO[];
  createdAt: string;
  submittedAt: string | null;
}

export interface ConfirmationSnapshot {
  creatorDisplayName: string | null;
  accountNicknames: string[];
  scope: SnapshotScope[];
  purchaseTotalCents: number;
  clientPriceCents: number | null;
}

export interface ConfirmationDTO {
  id: string;
  opportunityId: string;
  deliverableIds: string[];
  selectedQuoteId: string;
  clientPriceCents: number | null;
  clientBasis: string;
  creatorBasis: string;
  schedule: string | null;
  terms: string | null;
  status: "confirmed" | "revoked";
  createdAt: string;
  revokedAt: string | null;
  revokeReason: string | null;
  snapshot: ConfirmationSnapshot | null;
}

/* ---------- 金额工具（分 ↔ 元） ---------- */

/** 元输入字符串 → 分；空/非法 → null（待询价，不自动转 0）。 */
export function yuanToCents(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return NaN;
  return Math.round(n * 100);
}

export function formatCents(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return "待询价";
  return `¥${(cents / 100).toFixed(2)}`;
}

/* ---------- 读 ---------- */

export const getProject = (projectId: string) => api.get<ProjectDTO>(`/projects/${projectId}`);
export const listOpportunities = (projectId: string) =>
  api.get<OpportunityDTO[]>(`/projects/${projectId}/opportunities`);
export const listCreators = () => api.get<CreatorDTO[]>("/creators");
export const listQuotes = (opportunityId: string) =>
  api.get<QuoteRevisionDTO[]>(`/opportunities/${opportunityId}/quotes`);
export const listConfirmations = (opportunityId: string) =>
  api.get<ConfirmationDTO[]>(`/opportunities/${opportunityId}/confirmations`);
export const listBatches = (projectId: string) =>
  api.get<SubmissionBatchDTO[]>(`/projects/${projectId}/batches`);

/* ---------- 报价 ---------- */

export interface SaveQuotePayload {
  opportunityId: string;
  providerName: string;
  providerContactId?: string | null;
  pricingMode: PricingMode;
  deliverableIds: string[];
  lines?: { deliverableId: string; quantity: number; unitPriceCents: number }[];
  packageAmountCents?: number | null;
  taxBasis: TaxBasis;
  validUntil?: string | null;
  conditions?: string | null;
  status?: QuoteStatus;
}

export const saveQuote = (payload: SaveQuotePayload) =>
  api.post<QuoteRevisionDTO>("/quotes", payload);

export const setQuoteStatus = (quoteId: string, status: "withdrawn" | "expired") =>
  api.post<QuoteRevisionDTO>(`/quotes/${quoteId}/status`, { status });

/* ---------- 提报批次 ---------- */

export interface CreateBatchPayload {
  name?: string;
  items: { opportunityId: string; deliverableIds: string[]; clientPriceCents?: number | null }[];
}

export const createBatch = (projectId: string, payload: CreateBatchPayload) =>
  api.post<SubmissionBatchDTO>("/batches", { projectId, ...payload });
export const lockBatch = (batchId: string) =>
  api.post<SubmissionBatchDTO>(`/batches/${batchId}/lock`);
export const markBatchSubmitted = (batchId: string) =>
  api.post<SubmissionBatchDTO>(`/batches/${batchId}/submit`);
export const recordItemFeedback = (
  itemId: string,
  payload: {
    feedback: FeedbackStatus;
    feedbackNote?: string;
    perDeliverable?: Record<string, { feedback: FeedbackStatus; note?: string }>;
  },
) => api.post<SubmissionItemDTO>(`/batches/items/${itemId}/feedback`, payload);
export const cloneBatch = (batchId: string, payload: { name?: string } = {}) =>
  api.post<SubmissionBatchDTO>(`/batches/${batchId}/clone`, payload);

/* ---------- 确认 ---------- */

export interface ConfirmPayload {
  opportunityId: string;
  deliverableIds: string[];
  selectedQuoteId: string;
  clientPriceCents?: number | null;
  clientBasis: string;
  creatorBasis: string;
  schedule?: string | null;
  terms?: string | null;
}

export interface ReadyResult {
  ok: boolean;
  errors: string[];
}

export const validateReady = (payload: ConfirmPayload) =>
  api.post<ReadyResult>("/confirmations/validate", payload);
export const confirmDeal = (payload: ConfirmPayload) =>
  api.post<{ confirmationId: string } & Record<string, unknown>>("/confirmations", payload);
export const revokeDeal = (confirmationId: string, reason: string) =>
  api.post(`/confirmations/${confirmationId}/revoke`, { reason });

/* ---------- 导出 ---------- */

export interface ExportPreviewResult {
  kind: "client" | "final";
  format: "xlsx" | "csv";
  internal: boolean;
  columns: string[];
  rowCount: number;
  notes: string[];
}

export const previewExport = (payload: Record<string, unknown>) =>
  api.post<ExportPreviewResult>("/exports/preview", payload);

export async function downloadExport(
  kind: "client" | "final",
  payload: Record<string, unknown>,
  fallbackName: string,
): Promise<void> {
  const blob = await rawPostForBlob(
    `/api${kind === "client" ? "/exports/client-list" : "/exports/final-list"}`,
    payload,
  );
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fallbackName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/* ---------- 展示映射 ---------- */

export const platformLabel: Record<Platform, string> = {
  xiaohongshu: "小红书",
  douyin: "抖音",
  weibo: "微博",
  bilibili: "B站",
  wechat: "微信",
};

export const contentTypeLabel: Record<ContentType, string> = {
  image_text: "图文",
  video: "视频",
  live: "直播",
  other: "其他",
};

export const pricingModeLabel: Record<PricingMode, string> = {
  itemized: "单项明细",
  package: "打包报价",
};

export const taxBasisLabel: Record<TaxBasis, string> = {
  inclusive: "含税",
  exclusive: "不含税",
  unknown: "税口径未知",
};

export const quoteStatusLabel: Record<QuoteStatus, string> = {
  draft: "草稿",
  valid: "有效",
  expired: "已过期",
  withdrawn: "已撤回",
};

export const batchStatusLabel: Record<BatchStatus, string> = {
  draft: "草稿",
  locked: "已锁定",
  submitted: "已提报",
  feedback: "已反馈",
};

export const feedbackLabel: Record<FeedbackStatus, string> = {
  pending: "待反馈",
  approved: "通过",
  rejected: "不通过",
  adjustment: "需调整",
};
