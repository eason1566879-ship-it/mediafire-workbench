import type { AiCreatorAnalysis } from '../../../../server/src/domain/ai-workspace-contracts';
import type { AiWorkspaceDraft, SaveUiDraftInput, UiDraft } from '../../../../server/src/domain/ui-draft-contracts';
import type { LibraryQuery, LibraryResult } from '../../../../server/src/domain/library-contracts';

export function emptyWorkspaceDraft(): AiWorkspaceDraft {
  return { chatText: '', criteria: '', runName: '', creatorIds: [], projectId: '', sourceQuestion: '', sourceUnresolved: [], conversationId: '', tab: 'chat' };
}

export function restoreWorkspaceDraft(saved: AiWorkspaceDraft | null, params: URLSearchParams): AiWorkspaceDraft {
  const value = { ...(saved ?? emptyWorkspaceDraft()) };
  if (params.has('tab')) value.tab = params.get('tab') === 'tagging' ? 'tagging' : 'chat';
  else if(params.get('run'))value.tab='tagging';
  if (params.has('conversation')) value.conversationId = params.get('conversation') ?? '';
  if (params.has('projectId')) value.projectId = params.get('projectId') ?? '';
  if (params.has('creatorIds')) {
    try {
      const ids: unknown = JSON.parse(params.get('creatorIds') ?? '[]');
      if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !id.trim() || id.length > 200)) throw new Error();
      value.creatorIds = [...new Set(ids)];
      if (value.creatorIds.length > 100) throw new Error();
    } catch { throw new Error('带入的名单无效或超过 100 位，请返回资源库缩小选择后重试。原草稿未被覆盖。'); }
  }
  return value;
}

export function workspaceReturnUrl(pathname: string, params: URLSearchParams, draft: AiWorkspaceDraft): string {
  const target = new URLSearchParams(params);
  target.set('tab', draft.tab); target.set('projectId', draft.projectId); target.set('conversation', draft.conversationId);
  // Selection now lives in the durable draft; retaining an old entry URL would replay it on return.
  target.delete('creatorIds');
  return `${pathname}?${target}`;
}

export async function readCreatorNames(creatorIds: string[], query: (input: LibraryQuery) => Promise<LibraryResult>): Promise<Record<string, string>> {
  const names: Record<string, string> = {};
  if (!creatorIds.length) return names;
  let page = 1;
  while (true) {
    const data = await query({ dataset: 'creators', creatorIds, page, pageSize: 100 });
    for (const row of data.items) if (row.creatorId && typeof row.values.displayName === 'string') names[row.creatorId] = row.values.displayName;
    if (creatorIds.every(id => names[id]) || page * 100 >= data.total || !data.items.length) return names;
    page++;
  }
}

export type DraftSaveState = { status: 'saved' | 'pending' | 'saving' | 'error'; error: string; updatedAt: string | null };

/** One writer owns the version. Ambiguous responses retry the same payload before newer edits. */
export class DraftWriter {
  private version = 0;
  private saved = '';
  private latest: AiWorkspaceDraft | undefined;
  private attempt: SaveUiDraftInput | undefined;
  private running: Promise<void> | undefined;
  private failure = '';
  private updatedAt: string | null = null;
  constructor(private save: (input: SaveUiDraftInput) => Promise<UiDraft>, private notify: (state: DraftSaveState) => void = () => {}) {}
  get dirty() { return !!this.attempt || !!this.latest && JSON.stringify(this.latest) !== this.saved; }
  private report(status: DraftSaveState['status']) { this.notify({ status, error: this.failure, updatedAt: this.updatedAt }); }
  load(stored: UiDraft) {
    this.version = stored.version; this.latest = stored.value ?? emptyWorkspaceDraft();
    this.saved = JSON.stringify(this.latest); this.updatedAt = stored.updatedAt; this.failure = ''; this.attempt = undefined;
    this.report('saved');
  }
  update(value: AiWorkspaceDraft) {
    if (this.failure && !this.attempt && JSON.stringify(value) !== JSON.stringify(this.latest)) this.failure = '';
    this.latest = structuredClone(value);
    this.report(this.failure ? 'error' : this.running ? 'saving' : this.dirty ? 'pending' : 'saved');
  }
  flush(): Promise<void> {
    if (this.running) return this.running;
    if (!this.dirty) return Promise.resolve();
    this.failure = ''; this.report('saving');
    this.running = this.drain().finally(() => { this.running = undefined; });
    return this.running;
  }
  private async drain() {
    try {
      while (this.dirty && this.latest) {
        this.attempt ??= { value: structuredClone(this.latest), version: this.version };
        const result = await this.save(this.attempt);
        this.version = result.version; this.saved = JSON.stringify(this.attempt.value); this.updatedAt = result.updatedAt; this.attempt = undefined;
      }
      this.report('saved');
    } catch (error) {
      // Validation was definitively rejected; a corrected value can safely use the same version.
      // Network failures and conflicts retain the exact attempt until retry or explicit reload.
      const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
      if (status === 400 || status === 422) this.attempt = undefined;
      this.failure = error instanceof Error ? error.message : '草稿保存失败，请重试';
      this.report('error'); throw error;
    }
  }
}

export type AnalysisGroup = 'match' | 'not_match' | 'unknown' | 'error' | 'pending';
export function analysisGroup(item: AiCreatorAnalysis, criteriaCount: number): AnalysisGroup {
  if (item.status === 'error' || item.status === 'cancelled') return 'error';
  if (item.status !== 'ready') return 'pending';
  if (item.results.some(result => result.verdict === 'not_match')) return 'not_match';
  if (!criteriaCount || item.results.length !== criteriaCount || item.results.some(result => result.verdict !== 'match')) return 'unknown';
  return 'match';
}
