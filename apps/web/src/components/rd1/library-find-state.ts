import type { LibraryQuery } from '../../../../server/src/domain/library-contracts';
import type { AiWorkspaceDraft, UiDraft } from '../../../../server/src/domain/ui-draft-contracts';
import type { AiChatPlan } from '../../../../server/src/domain/ai-workspace-contracts';
import { safeResourceReturn } from './resource-return';
import { emptyWorkspaceDraft, type DraftWriter } from './ai-workspace-draft';

/** A changed-and-restored query still invalidates an in-flight answer. */
export class FinderRequestGate {
  private context = ''; private revision = 0; private sequence = 0;
  observe(context: string) { if (context !== this.context) { this.context = context; this.revision++; } }
  begin() { return { revision: this.revision, sequence: ++this.sequence }; }
  accepts(token: { revision: number; sequence: number }) { return token.revision === this.revision && token.sequence === this.sequence; }
  invalidate() { this.sequence++; }
}

export function finderQueryKey(query: LibraryQuery): string {
  return JSON.stringify({ dataset: query.dataset, sourceId: query.sourceId, feishuSheetId:query.feishuSheetId, feishuRowKey:query.feishuRowKey, creatorId: query.creatorId, creatorIds: query.creatorIds === undefined ? undefined : [...query.creatorIds].sort(), q: query.q?.trim() || undefined, filters: query.filters ?? [], match: query.match ?? 'all' });
}

export function assertFinderScope(context: LibraryQuery, query: LibraryQuery, narrowToTagTargets = false) {
  if (query.dataset === 'source' || query.sourceId !== undefined || context.dataset === 'source' || context.sourceId !== undefined)
    throw new Error('这个查询使用了已停用的来源范围。请打开飞书原表或业务资料后重新查找。');
  if(context.feishuSheetId&&(query.dataset!=='feishu'||query.feishuSheetId!==context.feishuSheetId))throw new Error('返回的查询改变了飞书工作表，已保留当前工作表和筛选。');
  if(context.feishuRowKey&&query.feishuRowKey!==context.feishuRowKey)throw new Error('返回的查询改变了指定原表行，已保留当前记录。');
  if (context.creatorId !== undefined && context.creatorId !== query.creatorId) throw new Error('返回的查询改变了指定范围，已保留当前筛选，请重新提问。');
  if (context.creatorIds !== undefined) {
    const allowed = new Set(context.creatorIds);
    if (!query.creatorIds || query.creatorIds.some(id => !allowed.has(id)) ||
        (!narrowToTagTargets && new Set(query.creatorIds).size !== allowed.size)) {
      throw new Error('返回的查询改变了指定名单，已保留当前筛选，请重新提问。');
    }
  }
}

export async function applyFinderReply(gate: FinderRequestGate, token: ReturnType<FinderRequestGate['begin']>, context: LibraryQuery, plan: AiChatPlan, flush: () => Promise<void>, apply: (query: LibraryQuery) => void): Promise<'applied' | 'stale'> {
  if (!gate.accepts(token)) return 'stale';
  assertFinderScope(context, plan.query, !!plan.taggingScope);
  await flush();
  if (!gate.accepts(token)) return 'stale';
  apply(plan.query);
  return 'applied';
}

export function finderReturnUrl(params: URLSearchParams, selected: string[], conversationId = '', messageId = ''): string {
  const target = new URLSearchParams();
  for (const key of ['state', 'view', 'layout', 'projectId', 'savedView', 'feishuSheetId', 'feishuRowKey', 'creatorId', 'q', 'page']) if (params.has(key)) target.set(key, params.get(key)!);
  const listOrigin = safeResourceReturn(params.get('returnTo'), '');
  if (listOrigin) target.set('returnTo', listOrigin);
  if (selected.length) target.set('selectedCreators', JSON.stringify([...new Set(selected)]));
  if (conversationId) target.set('findConversation', conversationId);
  if (messageId) target.set('findMessage', messageId);
  return `/resources${target.size ? `?${target}` : ''}`;
}

export function safeFinderReturn(raw: string | null): string | null {
  if (!raw || /[\\#\r\n]/.test(raw) || !/^\/resources(?:\?|$)/.test(raw)) return null;
  try { const url = new URL(raw, 'http://localhost'); return url.pathname === '/resources' && url.origin === 'http://localhost' ? `${url.pathname}${url.search}` : null; } catch { return null; }
}

export function finderSelection(params: URLSearchParams): string[] {
  try {
    const value: unknown = JSON.parse(params.get('selectedCreators') ?? '[]');
    return Array.isArray(value) && value.length <= 100 && value.every(id => typeof id === 'string' && id.length > 0 && id.length <= 200) ? [...new Set(value)] : [];
  } catch { return []; }
}

export type FinderSource = { question: string; unresolved: string[]; messageId: string };
export function restoreFinderDraft(saved: AiWorkspaceDraft, conversationId?: string): AiWorkspaceDraft {
  // An unsent question belongs to the conversation it was written in.
  return conversationId !== undefined && conversationId !== saved.conversationId
    ? { ...saved, conversationId, chatText: '' }
    : { ...saved };
}

export function loadFinderDraft(stored:UiDraft, conversationId:string|undefined, writer:Pick<DraftWriter,'load'>) {
  writer.load(stored);
  const saved=stored.value??emptyWorkspaceDraft();
  return {saved,visible:restoreFinderDraft(saved,conversationId)};
}

export async function startFinderConversation(
  gate:FinderRequestGate, token:ReturnType<FinderRequestGate['begin']>,
  create:()=>Promise<string>, select:(id:string)=>Promise<void>,
) {
  const id=await create();
  if(!gate.accepts(token))return null;
  await select(id);
  return gate.accepts(token)?id:null;
}

type PickerAction = { type:'open'; ids:string[] } | { type:'remove'; id:string } | { type:'close' };
export function projectPickerSelection(current: string[] | null, action: PickerAction): string[] | null {
  if (action.type === 'open') return [...action.ids];
  if (action.type === 'close') return null;
  return current?.filter(id => id !== action.id) ?? null;
}
export function finderReviewSource(currentAnswer: boolean, source: FinderSource, currentQuestion: string): FinderSource {
  return currentAnswer ? source : { question: currentQuestion.trim(), unresolved: [], messageId: '' };
}
export function reviewDraft(previous: AiWorkspaceDraft, selected: string[], projectId: string, source: FinderSource): AiWorkspaceDraft {
  const creatorIds = [...new Set(selected)], criteria = (source.unresolved.length ? source.unresolved : [source.question]).filter(Boolean).join('\n');
  if (!creatorIds.length || creatorIds.length > 100) throw new Error('请先选择 1–100 位达人，再进入内容复核。');
  if (criteria.length > 10000) throw new Error('待复核条件超过 10000 字，请先缩短问题或减少条件后重试。');
  return { ...previous, creatorIds, projectId, sourceQuestion: source.question, sourceUnresolved: [...source.unresolved], criteria, runName: '', tab: 'tagging' };
}
