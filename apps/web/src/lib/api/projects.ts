/*
 * M4 项目建联 / 沟通 / 下一步 / 工作台 API 封装（W2 所有）。
 * 类型与服务端 DTO 对齐：金额一律整数分（*Cents），HTTP 边界不做浮点换算。
 * 所有请求经公共 client，禁止页面自行 fetch。
 */
import { api as rawApi } from "./client";

/* client 不自动补 /api 前缀，此处统一拼接（仅 M4 使用）。 */
const api = {
  get: <T>(p: string) => rawApi.get<T>("/api" + p),
  post: <T>(p: string, body?: unknown) => rawApi.post<T>("/api" + p, body),
  put: <T>(p: string, body?: unknown) => rawApi.put<T>("/api" + p, body),
  del: <T>(p: string) => rawApi.del<T>("/api" + p),
};

export type Platform = "xiaohongshu" | "douyin" | "weibo" | "bilibili" | "wechat";
export type ContentType = "image_text" | "video" | "live" | "other";
export type CommunicationStatus =
  | "to_contact"
  | "awaiting_reply"
  | "in_progress"
  | "paused"
  | "closed";
export type ProjectStatus = "active" | "closed" | "archived";
export type ActionStatus = "todo" | "done" | "cancelled";
export type ConfirmationSummary = "unconfirmed" | "partial" | "confirmed";

export interface PlatformAccount {
  id: string;
  platform: Platform;
  platformUserId: string | null;
  profileUrl: string | null;
  nickname: string;
  followers: number | null;
  followersObservedAt: string | null;
}

export interface CreatorSummary {
  id: string;
  displayName: string;
  assetStatus: "library" | "temporary";
  source: string | null;
  archived: boolean;
  accounts: PlatformAccount[];
}

export interface ProjectDTO {
  id: string;
  name: string;
  client: string | null;
  platforms: Platform[];
  brief: string | null;
  totalBudgetCents: number | null;
  perCreatorBudgetMinCents: number | null;
  perCreatorBudgetMaxCents: number | null;
  targetCreatorCount: number | null;
  deadline: string | null;
  status: ProjectStatus;
}

export interface DeliverableDTO {
  id: string;
  opportunityId: string;
  accountId: string | null;
  contentType: ContentType;
  quantity: number;
  intendedSchedule: string | null;
  conditions: string | null;
  locked: boolean;
}

export interface OpportunityDTO {
  id: string;
  projectId: string;
  creatorId: string;
  primaryContactId: string | null;
  communicationStatus: CommunicationStatus;
  note: string | null;
  deliverables: DeliverableDTO[];
}

export interface InteractionDTO {
  id: string;
  creatorId: string;
  opportunityId: string | null;
  contactId: string | null;
  time: string;
  channel: string | null;
  summary: string;
  excerpt: string | null;
}

export interface NextActionDTO {
  id: string;
  opportunityId: string;
  text: string;
  dueAt: string | null;
  status: ActionStatus;
  updatedAt: string;
}

export interface QuoteRevisionDTO {
  id: string;
  opportunityId: string;
  revisionNo: number;
  providerName: string;
  providerContactId: string | null;
  pricingMode: "itemized" | "package";
  lines: { deliverableId: string; quantity: number; unitPriceCents: number; lineAmountCents: number }[];
  packageAmountCents: number | null;
  deliverableIds: string[];
  taxBasis: "inclusive" | "exclusive" | "unknown";
  validUntil: string | null;
  status: "draft" | "valid" | "expired" | "withdrawn";
  conditions: string | null;
  createdAt: string;
}

export interface ConfirmationDTO {
  id: string;
  opportunityId: string;
  deliverableIds: string[];
  selectedQuoteId: string;
  clientPriceCents: number | null;
  clientBasis: string | null;
  creatorBasis: string | null;
  schedule: string | null;
  terms: string | null;
  status: "confirmed" | "revoked";
  createdAt: string;
  revokedAt: string | null;
  revokeReason: string | null;
}

export interface ContactDTO {
  id: string;
  name: string;
  role: string | null;
  wechat: string | null;
  phone: string | null;
  email: string | null;
  note: string | null;
  organizationId: string | null;
}

export interface OverviewOpportunity {
  opportunityId: string;
  projectId: string;
  creatorId: string;
  creatorName: string;
  communicationStatus: CommunicationStatus;
  note: string | null;
  deliverables: DeliverableDTO[];
  confirmationSummary: ConfirmationSummary;
  confirmedDeliverableIds: string[];
  validQuoteCount: number;
  latestValidQuoteCents: number | null;
  latestValidQuotePackage: boolean;
  openAction: NextActionDTO | null;
}

export interface ProjectOverview {
  project: ProjectDTO;
  counts: {
    candidate: number;
    followUp: number;
    validQuote: number;
    confirmedCreator: number;
    partial: number;
    closed: number;
  };
  opportunities: OverviewOpportunity[];
}

export interface ArchivePreview {
  projectId: string;
  openActions: {
    actionId: string;
    text: string;
    dueAt: string | null;
    opportunityId: string;
    creatorName: string;
  }[];
  opportunityCount: number;
  validConfirmationCount: number;
}

export interface WorkbenchActionItem {
  actionId: string;
  opportunityId: string;
  projectId: string;
  projectName: string;
  creatorId: string;
  creatorName: string;
  communicationStatus: CommunicationStatus;
  text: string;
  dueAt: string | null;
  bucket: "overdue" | "today" | "unscheduled" | "upcoming";
}

export interface ActiveProjectBrief {
  projectId: string;
  name: string;
  client: string | null;
  deadline: string | null;
  opportunityCount: number;
  openActionCount: number;
}

export interface WorkbenchDTO {
  overdue: WorkbenchActionItem[];
  today: WorkbenchActionItem[];
  unscheduled: WorkbenchActionItem[];
  upcoming: WorkbenchActionItem[];
  activeProjects: ActiveProjectBrief[];
}

/* ---------- 项目 ---------- */

export const projectsApi = {
  list: () => api.get<ProjectDTO[]>("/projects"),
  get: (id: string) => api.get<ProjectDTO>(`/projects/${id}`),
  create: (body: {
    name: string;
    client?: string | null;
    platforms?: Platform[];
    brief?: string | null;
    totalBudgetYuan?: number | null;
    perCreatorBudgetMinYuan?: number | null;
    perCreatorBudgetMaxYuan?: number | null;
    targetCreatorCount?: number | null;
    deadline?: string | null;
  }) => api.post<ProjectDTO>("/projects", body),
  updateProfile: (id: string, body: Record<string, unknown>) =>
    api.put<ProjectDTO>(`/projects/${id}/profile`, body),
  archivePreview: (id: string) => api.get<ArchivePreview>(`/projects/${id}/archive-preview`),
  archive: (id: string) => api.post<ProjectDTO>(`/projects/${id}/archive`),
  restore: (id: string) => api.post<ProjectDTO>(`/projects/${id}/restore`),
  overview: (id: string) => api.get<ProjectOverview>(`/projects/${id}/overview`),
};

/* ---------- 机会 / 加入 ---------- */

export const opportunitiesApi = {
  list: (projectId: string) => api.get<OpportunityDTO[]>(`/projects/${projectId}/opportunities`),
  get: (id: string) => api.get<OpportunityDTO>(`/opportunities/${id}`),
  addCreators: (projectId: string, creatorIds: string[]) =>
    api.post<{ opportunity: OpportunityDTO; created: boolean }[]>(`/projects/${projectId}/opportunities`, {
      creatorIds,
    }),
  addExternal: (
    projectId: string,
    body: {
      displayName: string;
      platform?: Platform | null;
      profileUrl?: string | null;
      nickname?: string | null;
      source?: string | null;
    },
  ) =>
    api.post<{ creator: CreatorSummary; opportunity: OpportunityDTO; created: boolean }>(
      `/projects/${projectId}/external-creators`,
      body,
    ),
  setStatus: (id: string, status: CommunicationStatus) =>
    api.post<OpportunityDTO>(`/opportunities/${id}/communication-status`, { status }),
  close: (id: string, reason: string) =>
    api.post<{ opportunity: OpportunityDTO; interactionId: string }>(`/opportunities/${id}/close`, {
      reason,
    }),
  reopen: (id: string, status?: CommunicationStatus, note?: string) =>
    api.post<OpportunityDTO>(`/opportunities/${id}/reopen`, { status, note }),
  interactions: (oppId: string) => api.get<InteractionDTO[]>(`/opportunities/${oppId}/interactions`),
  recordInteraction: (
    oppId: string,
    body: { contactId?: string | null; channel?: string | null; summary: string; excerpt?: string | null },
  ) => api.post<InteractionDTO>(`/opportunities/${oppId}/interactions-record`, body),
  contacts: (oppId: string) => api.get<ContactDTO[]>(`/opportunities/${oppId}/contacts`),
  quotes: (oppId: string) => api.get<QuoteRevisionDTO[]>(`/opportunities/${oppId}/quotes`),
  confirmations: (oppId: string) => api.get<ConfirmationDTO[]>(`/opportunities/${oppId}/confirmations`),
};

/* ---------- 交付项草稿 ---------- */

export const deliverablesApi = {
  add: (oppId: string, draft: {
    accountId?: string | null;
    contentType: ContentType;
    quantity: number;
    intendedSchedule?: string | null;
    conditions?: string | null;
  }) => api.post<DeliverableDTO>(`/opportunities/${oppId}/deliverables`, draft),
  update: (id: string, patch: Partial<{
    accountId: string | null;
    contentType: ContentType;
    quantity: number;
    intendedSchedule: string | null;
    conditions: string | null;
  }>) => api.put<DeliverableDTO>(`/deliverables/${id}`, patch),
  remove: (id: string) => api.del<void>(`/deliverables/${id}`),
};

/* ---------- 下一步 ---------- */

export const actionsApi = {
  list: (oppId: string) => api.get<NextActionDTO[]>(`/opportunities/${oppId}/actions`),
  set: (body: { opportunityId: string; text: string; dueAt?: string | null }) =>
    api.post<NextActionDTO>(`/opportunities/${body.opportunityId}/next-actions`, body),
  complete: (
    actionId: string,
    next?: { opportunityId: string; text: string; dueAt?: string | null },
  ) =>
    api.post<{ completed: NextActionDTO; nextAction: NextActionDTO | null }>(
      `/actions/${actionId}/complete`,
      next ? { next } : {},
    ),
  reschedule: (actionId: string, patch: { text?: string; dueAt?: string | null }) =>
    api.post<NextActionDTO>(`/actions/${actionId}/reschedule`, patch),
  cancel: (actionId: string) => api.post<NextActionDTO>(`/actions/${actionId}/cancel`),
};

/* ---------- 工作台 / 达人库 ---------- */

export const workbenchApi = {
  get: (projectId?: string | null) =>
    api.get<WorkbenchDTO>(projectId ? `/workbench?projectId=${encodeURIComponent(projectId)}` : "/workbench"),
};

export const creatorsApi = {
  list: () => api.get<CreatorSummary[]>("/creators"),
  get: (id: string) => api.get<CreatorSummary>(`/creators/${id}`),
};
