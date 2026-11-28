import { describe, expect, it, vi } from 'vitest';
import { FinderRequestGate, applyFinderReply, assertFinderScope, finderQueryKey, finderReturnUrl, safeFinderReturn, reviewDraft, finderSelection, restoreFinderDraft, loadFinderDraft, startFinderConversation, projectPickerSelection, finderReviewSource } from './library-find-state';
import { DraftWriter, emptyWorkspaceDraft } from './ai-workspace-draft';
import type { SaveUiDraftInput } from '../../../../server/src/domain/ui-draft-contracts';
import type { LibraryQuery } from '../../../../server/src/domain/library-contracts';

describe('same-table natural language finder', () => {
  it('only narrows an explicit roster when locating tagging targets',()=>{
    const context:LibraryQuery={dataset:'creators',creatorIds:['a','b']};
    expect(()=>assertFinderScope(context,{...context,creatorIds:['b']},true)).not.toThrow();
    expect(()=>assertFinderScope(context,{...context,creatorIds:['b']})).toThrow('指定名单');
    expect(()=>assertFinderScope(context,{dataset:'creators'},true)).toThrow('指定名单');
    expect(()=>assertFinderScope({...context,creatorIds:[]},context,true)).toThrow('指定名单');
  });
  it('keeps the originating Feishu worksheet in query history, returned plans and settings links',()=>{
    const query:LibraryQuery={dataset:'feishu',feishuSheetId:'reviews'};
    expect(finderQueryKey(query)).not.toBe(finderQueryKey({...query,feishuSheetId:'creators'}));
    expect(()=>assertFinderScope(query,{...query,q:'好评'})).not.toThrow();
    for(const changed of [{dataset:'feishu'},{dataset:'feishu',feishuSheetId:'creators'},{dataset:'review',feishuSheetId:'reviews'}] as LibraryQuery[]){
      expect(()=>assertFinderScope(query,changed)).toThrow('改变了飞书工作表');
    }
    const back=finderReturnUrl(new URLSearchParams({view:'feishu',feishuSheetId:'reviews'}),[]);
    expect(new URL(back,'https://example.test').searchParams.get('feishuSheetId')).toBe('reviews');
    const scoped={...query,feishuRowKey:'row-a'};
    expect(finderQueryKey(scoped)).not.toBe(finderQueryKey(query));
    expect(()=>assertFinderScope(scoped,query)).toThrow('指定原表行');
    expect(()=>assertFinderScope(scoped,{...scoped,q:'好评'})).not.toThrow();
    expect(finderReturnUrl(new URLSearchParams({feishuSheetId:'reviews',feishuRowKey:'row-a'}),[])).toContain('feishuRowKey=row-a');
  });
  it('viewing a linked conversation then closing preserves the saved unfinished question', async () => {
    const previous = {...emptyWorkspaceDraft(),conversationId:'a',chatText:'unfinished A',criteria:'review',creatorIds:['one']};
    const save=vi.fn(async(input:SaveUiDraftInput)=>({key:'ai-workspace' as const,value:input.value,version:3,updatedAt:null}));
    const writer=new DraftWriter(save,()=>{});
    const {saved,visible}=loadFinderDraft({key:'ai-workspace',value:previous,version:2,updatedAt:null},'b',writer);
    expect(visible).toMatchObject({conversationId:'b',chatText:'',criteria:'review'});
    expect(writer.dirty).toBe(false);
    await writer.flush();
    expect(save).not.toHaveBeenCalled();
    expect(restoreFinderDraft(saved,'a').chatText).toBe('unfinished A');
    writer.update({...visible,chatText:'edited B'});
    await writer.flush();
    expect(save).toHaveBeenCalledWith({version:2,value:{...previous,conversationId:'b',chatText:'edited B'}});
  });
  it('closing while a new conversation is being created never adopts its ID for a later message', async () => {
    const gate=new FinderRequestGate(), select=vi.fn(async()=>{});
    let resolve!:(id:string)=>void;
    const result=startFinderConversation(gate,gate.begin(),()=>new Promise<string>(done=>{resolve=done;}),select);
    gate.invalidate();
    resolve('late-id');
    await expect(result).resolves.toBeNull();
    expect(select).not.toHaveBeenCalled();
  });
  it('keeps project-picker removals local to the action and restores all list selections on reopening', () => {
    const pageSelection=['first-page','second-page','filtered-out'];
    const open=()=>projectPickerSelection(null,{type:'open',ids:pageSelection});
    const reviewed=projectPickerSelection(open(),{type:'remove',id:'second-page'});
    expect(reviewed).toEqual(['first-page','filtered-out']);
    expect(projectPickerSelection(reviewed,{type:'close'})).toBeNull();
    expect(pageSelection).toEqual(['first-page','second-page','filtered-out']);
    expect(open()).toEqual(pageSelection);
  });
  it('rejects a late plan after manual conditions change and change back', () => {
    const gate = new FinderRequestGate(); gate.observe('original'); const request = gate.begin();
    gate.observe('edited'); gate.observe('original');
    expect(gate.accepts(request)).toBe(false);
    const current = gate.begin(); expect(gate.accepts(current)).toBe(true);
    gate.begin(); expect(gate.accepts(current)).toBe(false);
  });
  it('keeps explicit empty lists and rejects plans for retired source scopes', () => {
    const context: LibraryQuery = { dataset: 'creators', creatorIds: [] };
    expect(() => assertFinderScope(context, { dataset: 'case', creatorIds: [] })).not.toThrow();
    expect(() => assertFinderScope(context, { dataset: 'case' })).toThrow('指定名单');
    expect(() => assertFinderScope(context, { dataset: 'case', sourceId: 'old', creatorIds: [] })).toThrow('已停用');
    expect(() => assertFinderScope(context, { dataset: 'source', creatorIds: [] })).toThrow('已停用');
    expect(() => assertFinderScope({...context,sourceId:'old'},context)).toThrow('已停用');
  });
  it('does not apply a valid reply if conditions change while the draft is flushing', async () => {
    const gate = new FinderRequestGate(); gate.observe('first'); const token = gate.begin();
    let finish!: () => void; const writes = new Promise<void>(resolve => { finish = resolve; });
    const applied: LibraryQuery[] = [];
    const applying = applyFinderReply(gate, token, { dataset: 'creators' }, { query: { dataset: 'creators', filters: [{ field: 'followers', op: 'gte', value: '50000' }] }, explanation: 'parsed', unresolved: [] }, () => writes, query => { applied.push(query); });
    gate.observe('manual-change'); finish();
    expect(await applying).toBe('stale'); expect(applied).toEqual([]);
  });
  it('applies only the returned plan and preserves an explicitly empty result range', async () => {
    const gate = new FinderRequestGate(); const token = gate.begin();
    const context: LibraryQuery = { dataset: 'creators', creatorIds: [], q: 'old text' }, query: LibraryQuery = { dataset: 'cooperation', creatorIds: [], filters: [{ field: 'title', op: 'contains', value: '旅行' }] };
    const applied: LibraryQuery[] = [];
    expect(await applyFinderReply(gate, token, context, { query, explanation: 'new', unresolved: [] }, async () => {}, value => { applied.push(value); })).toBe('applied');
    expect(applied).toEqual([query]); expect(applied[0].q).toBeUndefined();
  });
  it('hides the old explanation after condition changes but not after paging or sorting', () => {
    const query: LibraryQuery = { dataset: 'creators', filters: [{ field: 'followers', op: 'gte', value: '50000' }] };
    expect(finderQueryKey(query)).toBe(finderQueryKey({ ...query, page: 2, pageSize: 100, sort: { field: 'displayName', direction: 'asc' } }));
    expect(finderQueryKey(query)).not.toBe(finderQueryKey({ ...query, creatorIds: [] }));
    expect(finderQueryKey(query)).not.toBe(finderQueryKey({ ...query, filters: [] }));
  });
  it('returns to the same manual query, project and selection without including an unsent question', () => {
    const params = new URLSearchParams({ state: JSON.stringify({ query: { dataset: 'creators', q: '杭州' }, columns: ['displayName'] }), projectId: 'project-1', layout: 'overview', question: 'private unsent text', returnTo: 'https://evil.test' });
    const target = finderReturnUrl(params, ['creator-1'], 'chat-1', 'reply-1');
    const url = new URL(target, 'http://localhost');
    expect(url.pathname).toBe('/resources'); expect(url.searchParams.get('state')).toBe(params.get('state'));
    expect(url.searchParams.get('projectId')).toBe('project-1'); expect(url.searchParams.get('findConversation')).toBe('chat-1');
    expect(url.searchParams.get('selectedCreators')).toBe('["creator-1"]'); expect(target).not.toContain('private'); expect(target).not.toContain('evil');
  });
  it('only accepts resource finder return paths', () => {
    expect(safeFinderReturn('/resources?projectId=p')).toBe('/resources?projectId=p');
    for (const bad of ['//evil.test/resources', '/resources/ai', '/resources\\evil', 'https://evil.test/resources', '/resources#bad']) expect(safeFinderReturn(bad)).toBeNull();
  });
  it('restores and validates the explicit selected list separately from query scope', () => {
    expect(finderSelection(new URLSearchParams({ selectedCreators: '["a","a","b"]' }))).toEqual(['a', 'b']);
    expect(finderSelection(new URLSearchParams({ selectedCreators: '[]', projectCreator: 'old' }))).toEqual([]);
    expect(finderSelection(new URLSearchParams({ selectedCreators: '[42]' }))).toEqual([]);
    expect(finderSelection(new URLSearchParams({ selectedCreators: JSON.stringify(Array.from({ length: 101 }, (_, n) => String(n))) }))).toEqual([]);
  });
  it('prepares review with source question, unresolved conditions, project and explicit list', () => {
    const previous = { ...emptyWorkspaceDraft(), chatText: 'find creators', criteria: 'old task', conversationId: 'chat-1' };
    const draft = reviewDraft(previous, ['a', 'a', 'b'], 'project-1', { question: 'find creators', unresolved: ['曾去过加拿大'], messageId: 'reply-1' });
    expect(draft).toMatchObject({ chatText: 'find creators', sourceQuestion: 'find creators', sourceUnresolved: ['曾去过加拿大'], criteria: '曾去过加拿大', projectId: 'project-1', creatorIds: ['a', 'b'], conversationId: 'chat-1', tab: 'tagging' });
    expect(previous.criteria).toBe('old task');
  });
  it('opening the finder preserves an unfinished review project and criteria', () => {
    const previous = { ...emptyWorkspaceDraft(), projectId: 'existing-review-project', criteria: 'review criterion', creatorIds: ['old-creator'], sourceQuestion: 'old review', conversationId: 'old-chat' };
    expect(restoreFinderDraft(previous)).toEqual(previous);
    expect(restoreFinderDraft(previous, 'new-chat')).toEqual({ ...previous, conversationId: 'new-chat' });
    expect(reviewDraft(previous, ['new-creator'], '', { question: 'new review', unresolved: [], messageId: '' }).projectId).toBe('');
  });
  it('never transfers old unresolved conditions when the explanation is not applied', () => {
    const previous = { question: 'old question', unresolved: ['old unresolved condition'], messageId: 'old-reply' };
    expect(finderReviewSource(false, previous, '  current question  ')).toEqual({ question: 'current question', unresolved: [], messageId: '' });
    expect(finderReviewSource(false, previous, '')).toEqual({ question: '', unresolved: [], messageId: '' });
    expect(finderReviewSource(true, previous, 'new unsent question')).toEqual(previous);
  });
});
