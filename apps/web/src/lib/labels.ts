import type {
  CommunicationStatus,
  ConfirmationStatus,
  ContentType,
  FeedbackStatus,
  Platform,
  PricingMode,
  ProjectStatus,
  QuoteStatus,
  TaxBasis,
} from "./types";

export const platformLabels: Record<Platform, string> = {
  xiaohongshu: "小红书",
  douyin: "抖音",
  weibo: "微博",
  bilibili: "B站",
  wechat: "微信",
};

export const contentTypeLabels: Record<ContentType, string> = {
  image_text: "图文",
  video: "视频",
  live: "直播",
  other: "其他",
};

export const communicationStatusLabels: Record<CommunicationStatus, string> = {
  to_contact: "待联系",
  awaiting_reply: "等待回复",
  in_progress: "沟通中",
  paused: "暂停",
  closed: "已关闭",
};

export const quoteStatusLabels: Record<QuoteStatus, string> = {
  draft: "草稿",
  valid: "有效",
  expired: "已过期",
  withdrawn: "已撤回",
};

export const pricingModeLabels: Record<PricingMode, string> = {
  itemized: "单项明细",
  package: "打包报价",
};

export const taxBasisLabels: Record<TaxBasis, string> = {
  inclusive: "含税",
  exclusive: "不含税",
  unknown: "未知",
};

export const feedbackStatusLabels: Record<FeedbackStatus, string> = {
  pending: "待反馈",
  approved: "通过",
  rejected: "不通过",
  adjustment: "需调整",
};

export const confirmationStatusLabels: Record<ConfirmationStatus, string> = {
  unconfirmed: "未确认",
  confirmed: "已确认",
  revoked: "已撤销",
};

export const projectStatusLabels: Record<ProjectStatus, string> = {
  active: "进行中",
  closed: "已收口",
  archived: "已归档",
};
