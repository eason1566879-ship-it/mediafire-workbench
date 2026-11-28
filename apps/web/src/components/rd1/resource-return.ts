import { safeTaskReturn } from './task-return';

export function safeResourceReturn(raw: string | null, fallback = '/resources'): string {
  if (!raw || !safeTaskReturn(raw)) return fallback;
  const path = raw.split('?')[0];
  return path === '/resources' || path === '/assistant' || /^\/projects\/[\w-]+$/.test(path) ? raw : fallback;
}

export function withResourceReturn(destination: string, returnTo: string): string {
  return destination + (destination.includes('?') ? '&' : '?') + new URLSearchParams({ returnTo: safeResourceReturn(returnTo) });
}

export function legacyIntakeTarget(params: URLSearchParams): string {
  const projectId = params.get('projectId');
  if (!projectId || !/^[\w-]{1,200}$/.test(projectId)) return '/resources?view=feishu';
  const project = '/projects/' + projectId;
  const origin = safeResourceReturn(params.get('returnTo'), '');
  const returnTo = new URL(origin.split('?')[0] === project ? origin : project, 'http://localhost');
  returnTo.searchParams.delete('batchId');
  returnTo.searchParams.delete('intake');
  returnTo.searchParams.set('tab', 'roster');
  return '/resources?' + new URLSearchParams({view: 'creators', projectId, returnTo: returnTo.pathname + returnTo.search});
}

export function resourceReturnLabel(target: string): string {
  if (target.split('?')[0] === '/assistant') return '返回 AI 工作台';
  return target.startsWith('/projects/') ? '返回项目名单' : '返回资源列表';
}

export function feishuCreatorRowsUrl(creatorId: string, sheetId: string, returnTo: string): string {
  return withResourceReturn('/resources?' + new URLSearchParams({view:'feishu', creatorId, feishuSheetId:sheetId}), returnTo);
}

export function detailJoinUrl(creatorId: string, returnTo: string): string {
  const origin = new URL(safeResourceReturn(returnTo), 'http://localhost');
  const projectId = origin.pathname.startsWith('/projects/') ? origin.pathname.slice('/projects/'.length) : origin.searchParams.get('projectId');
  const params = new URLSearchParams({ projectCreator: creatorId, returnTo: origin.pathname + origin.search });
  if (projectId) params.set('projectId', projectId);
  return '/resources?' + params;
}

export type CandidateReceipt = { creatorIds: string[]; addedCount: number; existingCount: number };

export function candidateReceiptUrl(projectId: string, receipt: CandidateReceipt): string {
  const params = new URLSearchParams({
    tab: 'roster', addedCreators: JSON.stringify(receipt.creatorIds),
    addedCount: String(receipt.addedCount), existingCount: String(receipt.existingCount),
  });
  return `/projects/${encodeURIComponent(projectId)}?${params}`;
}
