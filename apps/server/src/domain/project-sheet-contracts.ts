export const projectSheetFieldLabels = {
  name: "达人昵称", profile: "账号主页", accountId: "平台账号 ID", recordId: "业务记录 ID",
  submitted: "提交日期", brand: "品牌反馈", brandNote: "品牌备注", accept: "达人是否可接",
  confirmed: "二核确认合作", review: "审稿进度", schedule: "初定档期", publishedAt: "发布时间",
  publishedUrl: "发布链接", quote: "平台报价", fee: "平台服务费", settlement: "结算价", format: "笔记形式"
} as const;
export type ProjectSheetField = keyof typeof projectSheetFieldLabels;
export type ProjectSheetMapping = {
  fields: Partial<Record<ProjectSheetField, string>>;
  oneMeansYes?: Partial<Record<"brand" | "confirmed", boolean>>;
};
export type ProjectSheetScope = {field: string; value: string};
export type ProjectSheetRow = {
  key: string; sourceId: string; projectId: string; projectName: string; sheetTitle: string; rowNo: number;
  sourceUrl: string; creatorId: string | null; name: string; status: string; schedule: string | null;
  publishedAt: string | null; attention: string[]; values: Record<string, string>;
};
export type ProjectSheetSource = {
  id: string; projectId: string; projectName: string; url: string; sheetId: string; sheetTitle: string; workbookTitle?: string | null;
  headers: string[]; mapping: ProjectSheetMapping; scope: ProjectSheetScope | null;
  syncedAt: string; lastAttemptAt: string | null; lastError: string | null; version: number;
};
export type ProjectSheetChange = {
  sourceId: string; projectId: string; name: string; key: string; kind: "added" | "updated" | "removed";
  fields: string[]; at: string; creatorId?: string | null;
};
export type ProjectSheetView = {sources: ProjectSheetSource[]; rows: ProjectSheetRow[]; changes: ProjectSheetChange[]};
export type ProjectSheetInput = {url: string; sheetId?: string; mapping?: ProjectSheetMapping; scope?: ProjectSheetScope | null};
export type ProjectSheetPreview = {
  sheets: {id: string; title: string}[]; sheetId: string; headers: string[]; mapping: ProjectSheetMapping;
  scope: ProjectSheetScope | null; warnings: string[]; total: number; rows: ProjectSheetRow[];
};

export function projectSheetCellUnavailable(value: string) {
  return value === "飞书未返回此值" || value === "图片（见飞书原行）";
}
