/*
 * 统一错误类型（M2 契约冻结）。
 * 服务层抛出 AppError；HTTP 层按 code 映射状态码，不泄漏内部细节。
 * 区分：校验失败、冲突（唯一约束/身份冲突）、快照锁定、非法确认、范围重叠、幂等重复。
 */

export const ErrorCode = {
  /** 400 请求字段缺失/格式非法/金额负数/枚举越界等校验失败 */
  VALIDATION_ERROR: "VALIDATION_ERROR",
  /** 404 目标记录不存在 */
  NOT_FOUND: "NOT_FOUND",
  /** 409 唯一约束冲突 / 身份冲突（同平台稳定 ID、项目×达人重复等） */
  CONFLICT_UNIQUE: "CONFLICT_UNIQUE",
  /** 409 已锁定快照不可改写（提报批次/确认快照） */
  SNAPSHOT_LOCKED: "SNAPSHOT_LOCKED",
  /** 422 非法确认：包价拆单项、缺税口径/双方依据、选了过期/已撤回报价、新条件偷用旧批准 */
  ILLEGAL_CONFIRM: "ILLEGAL_CONFIRM",
  /** 409 报价/确认范围互相重叠（同一交付项被两个有效选中报价同时计价） */
  SCOPE_OVERLAP: "SCOPE_OVERLAP",
  /** 409 业务状态冲突：归档项目写入、关闭后写、状态不允许当前操作 */
  STATE_CONFLICT: "STATE_CONFLICT",
  FEISHU_EMPTY_REQUIRES_CONFIRMATION: "FEISHU_EMPTY_REQUIRES_CONFIRMATION",
  /** 500 未分类内部错误 */
  INTERNAL: "INTERNAL",
} as const;

export type ErrorCodeName = (typeof ErrorCode)[keyof typeof ErrorCode];

export const ErrorHttpStatus: Record<ErrorCodeName, number> = {
  VALIDATION_ERROR: 400,
  NOT_FOUND: 404,
  CONFLICT_UNIQUE: 409,
  SNAPSHOT_LOCKED: 409,
  ILLEGAL_CONFIRM: 422,
  SCOPE_OVERLAP: 409,
  STATE_CONFLICT: 409,
  FEISHU_EMPTY_REQUIRES_CONFIRMATION: 409,
  INTERNAL: 500,
};

export class AppError extends Error {
  readonly code: ErrorCodeName;
  readonly httpStatus: number;
  readonly details?: unknown;

  constructor(code: ErrorCodeName, message: string, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.httpStatus = ErrorHttpStatus[code];
    this.details = details;
  }
}

/** 便捷构造器 */
export const err = {
  validation: (message: string, details?: unknown) =>
    new AppError(ErrorCode.VALIDATION_ERROR, message, details),
  notFound: (message: string, details?: unknown) =>
    new AppError(ErrorCode.NOT_FOUND, message, details),
  conflict: (message: string, details?: unknown) =>
    new AppError(ErrorCode.CONFLICT_UNIQUE, message, details),
  locked: (message: string, details?: unknown) =>
    new AppError(ErrorCode.SNAPSHOT_LOCKED, message, details),
  illegalConfirm: (message: string, details?: unknown) =>
    new AppError(ErrorCode.ILLEGAL_CONFIRM, message, details),
  scopeOverlap: (message: string, details?: unknown) =>
    new AppError(ErrorCode.SCOPE_OVERLAP, message, details),
  state: (message: string, details?: unknown) =>
    new AppError(ErrorCode.STATE_CONFLICT, message, details),
};
