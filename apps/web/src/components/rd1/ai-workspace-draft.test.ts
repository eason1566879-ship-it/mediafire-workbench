import { describe, expect, it } from 'vitest';
import { analysisGroup, DraftWriter, emptyWorkspaceDraft, readCreatorNames, restoreWorkspaceDraft, workspaceReturnUrl } from './ai-workspace-draft';
import type { AiCreatorAnalysis } from '../../../../server/src/domain/ai-workspace-contracts';
import type { AiWorkspaceDraft, UiDraft } from '../../../../server/src/domain/ui-draft-contracts';
import type { LibraryResult } from '../../../../server/src/domain/library-contracts';

const stored = (value: AiWorkspaceDraft | null, version = 0): UiDraft => ({ key: 'ai-workspace', value, version, updatedAt: null });
const task = (chatText: string) => ({ ...emptyWorkspaceDraft(), chatText });
function deferred<T>() { let resolve!: (v: T) => void; let reject!: (reason: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }

describe('AI workspace durable task', () => {
  it('opens a direct run link in the analysis tab without overriding an explicitly requested tab',()=>{
    const draft=emptyWorkspaceDraft();
    expect(restoreWorkspaceDraft(draft,new URLSearchParams({run:'existing'})).tab).toBe('tagging');
    expect(restoreWorkspaceDraft(draft,new URLSearchParams({run:'existing',tab:'chat'})).tab).toBe('chat');
  });
  it('restores saved input but gives a newly supplied URL list and project precedence', () => {
    const previous = { ...task('原问题'), creatorIds: ['old'], criteria: '孩子 3–6 岁', projectId: 'old-project', tab: 'tagging' as const };
    expect(restoreWorkspaceDraft(previous, new URLSearchParams('creatorIds=%5B%22new%22%5D&projectId=new-project'))).toEqual({ ...previous, creatorIds: ['new'], projectId: 'new-project' });
    expect(restoreWorkspaceDraft(previous, new URLSearchParams())).toEqual(previous);
  });
  it('honors an explicit empty selection instead of reviving the old list', () => {
    expect(restoreWorkspaceDraft({ ...task('问题'), creatorIds: ['old'] }, new URLSearchParams('creatorIds=[]')).creatorIds).toEqual([]);
  });
  it('rejects a malformed incoming list without modifying the saved task', () => {
    const previous = { ...task('问题'), creatorIds: ['saved'] };
    expect(() => restoreWorkspaceDraft(previous, new URLSearchParams('creatorIds=%5B1%5D'))).toThrow('原草稿未被覆盖');
    expect(previous.creatorIds).toEqual(['saved']);
  });
  it('returns to the latest task and run without replaying an old URL selection', () => {
    const current = { ...task('latest question'), creatorIds: ['latest'], projectId: '', conversationId: 'chat-new', tab: 'tagging' as const };
    const target = workspaceReturnUrl('/resources/ai', new URLSearchParams('creatorIds=["old"]&projectId=old-project&run=run-current&conversation=chat-old'), current);
    const url = new URL(target, 'http://localhost');
    expect(url.pathname).toBe('/resources/ai'); expect(url.searchParams.get('run')).toBe('run-current');
    expect(url.searchParams.has('creatorIds')).toBe(false);
    expect(restoreWorkspaceDraft(current, url.searchParams)).toEqual(current);
  });
  it('serializes writes and drains edits made while an earlier save is in flight', async () => {
    const first = deferred<UiDraft>(); const calls: {value: AiWorkspaceDraft; version: number}[] = [];
    const writer = new DraftWriter(async input => { calls.push(input); return calls.length === 1 ? first.promise : stored(input.value, 2); });
    writer.load(stored(null)); writer.update(task('first')); const flush = writer.flush();
    writer.update(task('latest')); expect(calls).toHaveLength(1); expect(writer.dirty).toBe(true);
    first.resolve(stored(task('first'), 1)); await flush;
    expect(calls.map(call => [call.value.chatText, call.version])).toEqual([['first', 0], ['latest', 1]]);
    expect(writer.dirty).toBe(false);
  });
  it('retries the exact ambiguous write before sending newer input', async () => {
    const calls: {value: AiWorkspaceDraft; version: number}[] = [];
    const writer = new DraftWriter(async input => { calls.push(input); if (calls.length === 1) throw new Error('网络中断'); return stored(input.value, calls.length - 1); });
    writer.load(stored(null)); writer.update(task('may-have-saved'));
    await expect(writer.flush()).rejects.toThrow('网络中断'); writer.update(task('newer')); await writer.flush();
    expect(calls.map(call => [call.value.chatText, call.version])).toEqual([['may-have-saved', 0], ['may-have-saved', 0], ['newer', 1]]);
    expect(writer.dirty).toBe(false);
  });
  it('keeps local changes unsaved on a version conflict and never advances the version', async () => {
    const versions: number[] = [];
    const writer = new DraftWriter(async input => { versions.push(input.version); throw new Error('草稿已在其他页面更新'); });
    writer.load(stored(task('saved'), 3)); writer.update(task('local'));
    await expect(writer.flush()).rejects.toThrow('其他页面'); expect(writer.dirty).toBe(true);
    await expect(writer.flush()).rejects.toThrow(); expect(versions).toEqual([3, 3]);
  });
  it('allows correcting a definitely rejected draft without replaying the invalid payload', async () => {
    const calls: string[] = [];
    const writer = new DraftWriter(async input => { calls.push(input.value.chatText); if (calls.length === 1) throw Object.assign(new Error('文字过长'), { status: 400 }); return stored(input.value, 1); });
    writer.load(stored(null)); writer.update(task('invalid'));
    await expect(writer.flush()).rejects.toThrow('文字过长'); writer.update(task('corrected')); await writer.flush();
    expect(calls).toEqual(['invalid', 'corrected']); expect(writer.dirty).toBe(false);
  });
  it('resolves a conflict only after explicitly loading the other saved version', async () => {
    const calls: { value: AiWorkspaceDraft; version: number }[] = [];
    const writer = new DraftWriter(async input => { calls.push(input); if (input.version < 5) throw Object.assign(new Error('冲突'), { status: 409 }); return stored(input.value, 6); });
    writer.load(stored(task('old'), 3)); writer.update(task('local'));
    await expect(writer.flush()).rejects.toThrow('冲突'); writer.update(task('still-local'));
    await expect(writer.flush()).rejects.toThrow('冲突'); expect(calls[1].value.chatText).toBe('local');
    writer.load(stored(task('other-page'), 5)); writer.update(task('reviewed')); await writer.flush();
    expect(calls[2]).toEqual({ value: task('reviewed'), version: 5 }); expect(writer.dirty).toBe(false);
  });
});

describe('selected creator names', () => {
  const pageResult = (total: number, items: LibraryResult['items']): LibraryResult => ({ total, items, columns: [], totalBeforeFilter: total, page: 1, pageSize: 100, sources: [], grain: '每账号一行' });
  it('continues the same scoped query when many accounts place another creator on a later page', async () => {
    const pages: number[] = [];
    const result = await readCreatorNames(['a', 'b'], async query => {
      pages.push(query.page!); expect(query.creatorIds).toEqual(['a', 'b']);
      return pageResult(101, query.page === 1 ? Array.from({ length: 100 }, (_, index) => ({ id: `a-${index}`, creatorId: 'a', values: { displayName: '达人 A' } })) : [{ id: 'b', creatorId: 'b', values: { displayName: '达人 B' } }]);
    });
    expect(pages).toEqual([1, 2]); expect(result).toEqual({ a: '达人 A', b: '达人 B' });
  });
  it('uses one scoped request when all selected names are already present', async () => {
    let calls = 0;
    const result = await readCreatorNames(['a'], async () => { calls++; return pageResult(150, [{ id: 'a-1', creatorId: 'a', values: { displayName: '达人 A' } }]); });
    expect(calls).toBe(1); expect(result).toEqual({ a: '达人 A' });
  });
});

describe('analysis result shortlist groups', () => {
  const item = (status: AiCreatorAnalysis['status'], verdicts: string[]) => ({ status, results: verdicts.map(verdict => ({ verdict })) } as AiCreatorAnalysis);
  it('requires every condition to be matched and never promotes missing evidence', () => {
    expect(analysisGroup(item('ready', ['match', 'match']), 2)).toBe('match');
    expect(analysisGroup(item('ready', ['match', 'unknown']), 2)).toBe('unknown');
    expect(analysisGroup(item('ready', ['match']), 2)).toBe('unknown');
    expect(analysisGroup(item('ready', []), 0)).toBe('unknown');
    expect(analysisGroup(item('ready', ['unknown', 'not_match']), 2)).toBe('not_match');
    expect(analysisGroup(item('error', ['match']), 1)).toBe('error');
    expect(analysisGroup(item('running', []), 2)).toBe('pending');
  });
});
