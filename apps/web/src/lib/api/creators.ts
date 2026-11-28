/*
 * M3 达人资产 / 合并 / 自定义字段 API 封装（W1 所有）。
 * 类型与服务端 DTO 对齐；金额整数分；页面只经这里访问 /api。
 */
import { api as rawApi } from "./client";

/* client 不自动补 /api 前缀，此处统一拼接（与 M4 封装一致）。 */
const api = {
  get: <T>(p: string) => rawApi.get<T>("/api" + p),
  post: <T>(p: string, body?: unknown) => rawApi.post<T>("/api" + p, body),
  put: <T>(p: string, body?: unknown) => rawApi.put<T>("/api" + p, body),
  del: <T>(p: string) => rawApi.del<T>("/api" + p),
};

export type Platform = "xiaohongshu" | "douyin" | "weibo" | "bilibili" | "wechat";
export type CreatorType = "individual" | "team" | "studio";
export type AssetStatus = "library" | "temporary";

export interface PlatformAccountDTO {
  id: string;
  platform: Platform;
  platformUserId: string | null;
  profileUrl: string | null;
  nickname: string;
  followers: number | null;
  followersObservedAt: string | null;
}

export interface CreatorDTO {
  id: string;
  displayName: string;
  type: CreatorType | null;
  aliases: string[];
  tags: string[];
  note: string | null;
  source: string | null;
  assetStatus: AssetStatus;
  archived: boolean;
  accounts: PlatformAccountDTO[];
  createdAt: string;
  updatedAt: string;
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
  createdAt: string;
  updatedAt: string;
}

export interface OrganizationDTO {
  id: string;
  name: string;
  type: string | null;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RelationshipDTO {
  id: string;
  contactId: string | null;
  organizationId: string | null;
  creatorId: string;
  role: string;
  channel: string | null;
  accountId: string | null;
  active: boolean;
}

export interface CreatorContactRef {
  relationshipId: string;
  active: boolean;
  role: string;
  channel: string | null;
  accountId: string | null;
  contact: ContactDTO | null;
  organization: OrganizationDTO | null;
}

export interface CreatorHistoryItem {
  opportunityId: string;
  projectId: string;
  projectName: string;
  communicationStatus: string;
  latestQuoteCents: number | null;
  latestQuoteLabel: string | null;
  confirmed: boolean;
  clientPriceCents: number | null;
  createdAt: string;
}

export interface ReferenceQuoteDTO {
  id: string;
  creatorId: string;
  platform: string | null;
  contentType: string | null;
  amountCents: number | null;
  observedAt: string | null;
  source: string | null;
  taxBasis: "inclusive" | "exclusive" | "unknown" | null;
  createdAt: string;
}

export interface CreatorDetailDTO extends CreatorDTO {
  contacts: CreatorContactRef[];
  history: CreatorHistoryItem[];
  /** 历史参考价（Q-01）：非永久报价，不自动成为本次成交价 */
  referenceQuotes: ReferenceQuoteDTO[];
}

/* ---------- 达人主体 ---------- */

export const creatorsApi = {
  list: () => api.get<CreatorDTO[]>("/creators"),
  get: (id: string) => api.get<CreatorDTO>(`/creators/${id}`),
  detail: (id: string) => api.get<CreatorDetailDTO>(`/creators/${id}/detail`),
  create: (body: {
    displayName: string;
    type?: CreatorType | null;
    aliases?: string[];
    tags?: string[];
    note?: string | null;
    source?: string | null;
    assetStatus?: AssetStatus;
    accounts?: Partial<PlatformAccountDTO>[];
  }) => api.post<CreatorDTO>("/creators", body),
  update: (id: string, body: Record<string, unknown>) => api.put<CreatorDTO>(`/creators/${id}`, body),
  promote: (id: string) => api.post<CreatorDTO>(`/creators/${id}/promote`),
  addAccount: (id: string, body: Partial<PlatformAccountDTO>) =>
    api.post<PlatformAccountDTO>(`/creators/${id}/accounts`, body),
};

/* ---------- 联系人 / 机构 / 关系 ---------- */

export const contactsApi = {
  list: () => api.get<ContactDTO[]>("/contacts"),
  create: (body: Partial<ContactDTO>) => api.post<ContactDTO>("/contacts", body),
  update: (id: string, body: Partial<ContactDTO>) => api.put<ContactDTO>(`/contacts/${id}`, body),
  remove: (id: string) => api.del<void>(`/contacts/${id}`),
};

export const organizationsApi = {
  list: () => api.get<OrganizationDTO[]>("/organizations"),
  create: (body: Partial<OrganizationDTO>) => api.post<OrganizationDTO>("/organizations", body),
  update: (id: string, body: Partial<OrganizationDTO>) =>
    api.put<OrganizationDTO>(`/organizations/${id}`, body),
  remove: (id: string) => api.del<void>(`/organizations/${id}`),
};

export const relationshipsApi = {
  link: (body: {
    creatorId: string;
    contactId?: string | null;
    organizationId?: string | null;
    role: string;
    channel?: string | null;
    accountId?: string | null;
  }) => api.post<RelationshipDTO>("/relationships", body),
  deactivate: (id: string) => api.del<RelationshipDTO>(`/relationships/${id}`),
};

/* ---------- 自定义字段 ---------- */

export type CustomFieldType =
  | "text"
  | "number"
  | "date"
  | "single_select"
  | "multi_select"
  | "boolean";
export type CustomFieldEntity = "creator" | "account" | "opportunity";

export interface CustomFieldDefinitionDTO {
  id: string;
  entityType: CustomFieldEntity;
  displayName: string;
  fieldType: CustomFieldType;
  options: string[];
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export const customFieldsApi = {
  list: (entityType?: CustomFieldEntity) =>
    api.get<CustomFieldDefinitionDTO[]>(
      entityType ? `/custom-fields?entityType=${entityType}` : "/custom-fields",
    ),
  create: (body: {
    entityType: CustomFieldEntity;
    displayName: string;
    fieldType: CustomFieldType;
    options?: string[];
  }) => api.post<CustomFieldDefinitionDTO>("/custom-fields", body),
  rename: (id: string, displayName: string) =>
    api.put<CustomFieldDefinitionDTO>(`/custom-fields/${id}`, { displayName }),
  changeType: (id: string, fieldType: CustomFieldType, options?: string[]) =>
    api.put<CustomFieldDefinitionDTO>(`/custom-fields/${id}`, { fieldType, options }),
  deactivate: (id: string) =>
    api.put<CustomFieldDefinitionDTO>(`/custom-fields/${id}`, { active: false }),
};

/* ---------- 合并 ---------- */

export interface MergeConflictItem {
  field: string;
  label: string;
  targetValue: unknown;
  sourceValue: unknown;
  chosen: "target" | "source" | null;
}

export interface MergePreviewDTO {
  targetCreatorId: string;
  sourceCreatorId: string;
  target: CreatorDTO;
  source: CreatorDTO;
  accounts: { target: number; source: number };
  contacts: number;
  projectRefs: { projectId: string; opportunityId: string; side: "target" | "source" }[];
  conflicts: MergeConflictItem[];
}

export const mergeApi = {
  preview: (targetId: string, sourceCreatorId: string) =>
    api.post<MergePreviewDTO>(`/creators/${targetId}/merge/preview`, { sourceCreatorId }),
  commit: (
    targetId: string,
    body: {
      sourceCreatorId: string;
      conflictChoices: { field: string; chosen: "target" | "source" }[];
      idempotencyKey?: string;
    },
  ) => api.post<{ targetCreatorId: string; mergedSourceCreatorId: string; redirects: Record<string, string> }>(
    `/creators/${targetId}/merge`,
    body,
  ),
};
