/*
 * CreatorDesk 领域类型（CREATORDESK_SPEC v1.1 · M-01 / S-01 / Q-01）
 * M1 视觉样板用：与隔离 fixture 配套。M2 起由后端 DTO 对齐为唯一契约。
 */

export type Platform =
  | "xiaohongshu"
  | "douyin"
  | "weibo"
  | "bilibili"
  | "wechat";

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

export type FeedbackStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "adjustment";

export type ConfirmationStatus = "unconfirmed" | "confirmed" | "revoked";

export type ActionStatus = "todo" | "done" | "cancelled";

export type AssetStatus = "library" | "temporary";

export type ProjectStatus = "active" | "closed" | "archived";

export interface PlatformAccount {
  id: string;
  platform: Platform;
  /** 平台稳定用户 ID，如有；文本保留，含前导零 */
  platformUserId?: string;
  profileUrl?: string;
  nickname: string;
  /** 粉丝数；缺值为 null，绝不能转成 0 */
  followers?: number | null;
  /** 指标观察日期 */
  followersObservedAt?: string | null;
}

export interface Contact {
  id: string;
  name: string;
  /** 角色：本人 / 经纪 / 商务 等 */
  role?: string;
  wechat?: string;
  phone?: string;
  email?: string;
  note?: string;
  organizationId?: string;
}

export interface Organization {
  id: string;
  name: string;
  /** MCN / 经纪 / 代理商务 */
  type?: string;
  note?: string;
}

export interface Relationship {
  id: string;
  contactId: string;
  creatorId: string;
  role: string;
  channel?: string;
  accountId?: string;
  active: boolean;
}

export interface ReferencePrice {
  platform: Platform;
  contentType: ContentType;
  amount: number;
  date: string;
  source: string;
  taxBasis: TaxBasis;
}

export interface Creator {
  id: string;
  displayName: string;
  type?: "individual" | "team" | "studio";
  aliases?: string[];
  tags?: string[];
  note?: string;
  source?: string;
  assetStatus: AssetStatus;
  accounts: PlatformAccount[];
  contactIds?: string[];
  organizationIds?: string[];
  referencePrice?: ReferencePrice;
}

export interface Project {
  id: string;
  name: string;
  client?: string;
  platforms?: Platform[];
  brief?: string;
  totalBudget?: number;
  perCreatorBudgetMin?: number;
  perCreatorBudgetMax?: number;
  targetCreatorCount?: number;
  deadline?: string;
  status: ProjectStatus;
}

export interface Deliverable {
  id: string;
  accountId: string;
  contentType: ContentType;
  /** 正整数；数量不等于达人数量 */
  quantity: number;
  intendedSchedule?: string;
  conditions?: string;
}

export interface QuoteLine {
  deliverableId: string;
  quantity: number;
  unitPrice: number;
  lineAmount: number;
}

export interface QuoteRevision {
  id: string;
  revisionNo: number;
  providerName: string;
  providerContactId?: string;
  pricingMode: PricingMode;
  /** 单项明细 */
  lines?: QuoteLine[];
  /** 打包总价（只计一次） */
  packageAmount?: number;
  deliverableIds: string[];
  currency: "CNY";
  taxBasis: TaxBasis;
  validUntil?: string;
  status: QuoteStatus;
  conditions?: string;
  createdAt: string;
}

export interface Interaction {
  id: string;
  time: string;
  channel: string;
  contactId?: string;
  summary: string;
  excerpt?: string;
}

export interface NextAction {
  id: string;
  text: string;
  dueAt?: string | null;
  status: ActionStatus;
  updatedAt?: string;
}

export interface SubmissionItem {
  id: string;
  opportunityId: string;
  deliverableIds: string[];
  /** 对客展示价；打包范围只在整体上记一次，不拆到每个交付项 */
  clientPrice?: number | null;
  feedback: FeedbackStatus;
  feedbackNote?: string;
  /** 逐项反馈：允许同一达人某交付项通过、另一项不通过/调整 */
  deliverableFeedback?: Record<
    string,
    { feedback: FeedbackStatus; note?: string }
  >;
}

export interface SubmissionBatch {
  id: string;
  projectId: string;
  name: string;
  createdAt: string;
  status: "draft" | "locked" | "submitted";
  submittedAt?: string;
  items: SubmissionItem[];
}

export interface Confirmation {
  id: string;
  opportunityId: string;
  deliverableIds: string[];
  selectedQuoteId: string;
  clientPrice?: number;
  clientBasis?: string;
  creatorBasis?: string;
  schedule?: string;
  terms?: string;
  status: ConfirmationStatus;
  createdAt: string;
  revokedAt?: string;
  revokeReason?: string;
}

export interface Opportunity {
  id: string;
  projectId: string;
  creatorId: string;
  primaryContactId?: string;
  communicationStatus: CommunicationStatus;
  note?: string;
  deliverables: Deliverable[];
  quotes: QuoteRevision[];
  interactions: Interaction[];
  nextAction?: NextAction;
  confirmations: Confirmation[];
}
