/*
 * CreatorDesk 服务端权威领域类型 / DTO（M2 契约冻结）
 * 与 apps/web/src/lib/types.ts（M1 视觉基线）枚举与字段语义一一对应；
 * 服务内部金额一律用“整数分”（*Cents），HTTP 边界再换算为元，避免浮点错账。
 * 母文档：CREATORDESK_SPEC v1.1 第 4–8 节（M-01～M-04、S-01、Q-01～Q-04、B-01、H-03）。
 */

export type Platform = "xiaohongshu" | "douyin" | "weibo" | "bilibili" | "wechat";
export type ContentType = "image_text" | "video" | "live" | "other";
export type CommunicationStatus =
  | "to_contact"
  | "awaiting_reply"
  | "in_progress"
  | "paused"
  | "closed";
export type QuoteStatus = "draft" | "valid" | "expired" | "withdrawn";
export type PricingMode = "itemized" | "package";
export type TaxBasis = "inclusive" | "exclusive" | "unknown";
export type FeedbackStatus = "pending" | "approved" | "rejected" | "adjustment";
export type ConfirmationStatus = "confirmed" | "revoked";
export type ActionStatus = "todo" | "done" | "cancelled";
export type AssetStatus = "library" | "temporary";
export type ProjectStatus = "active" | "closed" | "archived";
export type BatchStatus = "draft" | "locked" | "submitted";
export type CreatorType = "individual" | "team" | "studio";

/* ---------- 达人主体与平台账号 ---------- */

export interface PlatformAccountDTO {
  id: string;
  platform: Platform;
  /** 平台稳定用户 ID；缺省为 null（文本保留，含前导零） */
  platformUserId: string | null;
  profileUrl: string | null;
  nickname: string;
  /** 粉丝量；缺省为 null，绝不转 0 */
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
}

/* ---------- 联系人 / 机构 / 关系 ---------- */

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

export interface OrganizationDTO {
  id: string;
  name: string;
  type: string | null;
  note: string | null;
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

/* ---------- 项目 / 机会 / 交付项 ---------- */

export interface ProjectDTO {
  id: string;
  name: string;
  client: string | null;
  platforms: Platform[];
  brief: string | null;
  /** 整数分；null = 未知，明确 0 才是 0 */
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

/* ---------- 报价轮次 ---------- */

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
  lines: QuoteLineDTO[];
  /** 打包总价（整数分），只计一次；itemized 时为 null */
  packageAmountCents: number | null;
  deliverableIds: string[];
  currency: "CNY";
  taxBasis: TaxBasis;
  validUntil: string | null;
  status: QuoteStatus;
  conditions: string | null;
  createdAt: string;
}

/* ---------- 沟通 / 下一步 ---------- */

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

/* ---------- 提报批次 / 条目（锁定快照） ---------- */

export interface SubmissionItemSnapshot {
  /** 锁定时达人显示名、账号昵称/平台/主页/粉丝+数据日期，锁定后不随当前资料漂移 */
  creatorDisplayName: string;
  accountNicknames: string[];
  scope: { deliverableId: string; contentType: ContentType; quantity: number }[];
  clientPriceCents: number | null;
}

export interface SubmissionItemDTO {
  id: string;
  batchId: string;
  opportunityId: string;
  deliverableIds: string[];
  clientPriceCents: number | null;
  feedback: FeedbackStatus;
  feedbackNote: string | null;
  deliverableFeedback: Record<string, { feedback: FeedbackStatus; note: string | null }>;
  snapshot: SubmissionItemSnapshot | null;
}

export interface SubmissionBatchDTO {
  id: string;
  projectId: string;
  name: string;
  status: BatchStatus;
  createdAt: string;
  submittedAt: string | null;
  items: SubmissionItemDTO[];
}

/* ---------- 合作确认（锁定快照） ---------- */

export interface ConfirmationSnapshot {
  creatorDisplayName: string;
  scope: { deliverableId: string; contentType: ContentType; quantity: number }[];
  selectedQuoteId: string;
  purchaseTotalCents: number;
  clientPriceCents: number | null;
  taxBasis: TaxBasis;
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
  status: ConfirmationStatus;
  createdAt: string;
  revokedAt: string | null;
  revokeReason: string | null;
  snapshot: ConfirmationSnapshot | null;
}

/** 确认合计结果（T-25 精确口径） */
export interface ConfirmationSummary {
  confirmationId: string;
  creatorCount: number;
  deliverableCount: number;
  /** 采购合计（整数分）；包价只计一次 */
  purchaseTotalCents: number;
  /** 对客合计（整数分）；null = 待询价 */
  clientTotalCents: number | null;
}
