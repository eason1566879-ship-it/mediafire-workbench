import { useEffect, useRef, useState, type SetStateAction } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { rd1, type Page, type ProjectDTO } from '@/lib/rd1-api';
import type { AiAnalysisRun, AiCreatorAnalysis, AiEvidence, AiWorkspaceStatus } from '../../../../server/src/domain/ai-workspace-contracts';
import type { LibraryQuery, LibraryResult, LibraryValue } from '../../../../server/src/domain/library-contracts';
import type { AiWorkspaceDraft, UiDraft } from '../../../../server/src/domain/ui-draft-contracts';
import { analysisGroup, DraftWriter, emptyWorkspaceDraft, readCreatorNames, restoreWorkspaceDraft, workspaceReturnUrl, type AnalysisGroup, type DraftSaveState } from './ai-workspace-draft';
import { ErrorNotice, Field, Select, useMutationKey } from './resource-detail';
import { useNavigationSave } from './projects-page';
import { finderReturnUrl, safeFinderReturn } from './library-find-state';
import { tagDictionaryGuidance } from './tag-dictionary-copy';
import {pendingAiTask,resumeAiTaskId,taskPollInterval} from './content-review-state';
import {AiHistoryNav,conditionHistoryQuery} from './ai-history-nav';
import {resourceTaskReturn,safeTaskReturn,taskReturnLabel} from './task-return';

const panel = 'min-w-0 rounded-lg border bg-white p-4';
const statuses: Record<string, string> = { queued: '排队中', running: '分析中', completed: '已结束', cancelled: '已取消', ready: '分析完成', error: '失败' };
const verdicts = { match: '符合', not_match: '不符合', unknown: '待核实' };
function value(v: LibraryValue | undefined) { return v == null || v === '' ? '—' : Array.isArray(v) ? v.join('、') : String(v); }
function safeUrl(raw: unknown) { try { const u = new URL(String(raw)); return ['https:', 'http:'].includes(u.protocol) ? u.href : undefined; } catch { return undefined; } }
function time(raw: string) { const date = new Date(raw); return Number.isNaN(date.valueOf()) ? raw : date.toLocaleString('zh-CN'); }
async function queryLibrary(query: LibraryQuery, signal?: AbortSignal): Promise<LibraryResult> {
  const response = await fetch('/api/rd1/library/query', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(query), signal });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error?.message ?? '读取达人失败，请重试');
  return body.data;
}

function EvidenceList({ items }: { items: AiEvidence[] }) {
  if (!items.length) return <p className="text-xs text-muted-foreground">没有读取到可核实的笔记内容。可补充笔记后重新分析。</p>;
  return <div className="grid gap-3">{items.map(item => <article key={item.id} className="rounded-md border p-3 text-xs">
    <p className="font-medium">{item.title || '未填写标题'} · {item.source === 'manual' ? '人工补充' : '公开页面'}</p>
    <p className="mt-1 text-muted-foreground">发布日期：{item.publishedAt || '未知'} · 收录：{time(item.capturedAt)}</p>
    {safeUrl(item.url) && <a className="mt-1 block break-all text-primary hover:underline" href={safeUrl(item.url)} target="_blank" rel="noreferrer">打开原笔记</a>}
    <p className="mt-2 max-h-56 overflow-y-auto whitespace-pre-wrap break-words">{item.text}</p>
  </article>)}</div>;
}

export function AnalysisCard({ item, onUpdated, onEvidence, selected, onSelect, group }: { item: AiCreatorAnalysis; onUpdated: (item: AiCreatorAnalysis) => void; onEvidence: (creatorId: string) => void; selected: boolean; onSelect: (selected: boolean) => void; group: AnalysisGroup }) {
  const eligible = item.eligibleSuggestedTags ?? [];
  const choices = [...new Set([...item.acceptedTags, ...eligible])];
  const readOnlySuggestions = item.suggestedTags.filter(tag => !choices.includes(tag));
  const [selectedTags, setTags] = useState(item.acceptedTags.length ? item.acceptedTags : eligible);
  const tags = selectedTags.filter(tag => choices.includes(tag));
  const changed = tags.length !== item.acceptedTags.length || tags.some(tag => !item.acceptedTags.includes(tag));
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const feedbackRef = useRef<HTMLDivElement>(null);
  const key = useMutationKey(JSON.stringify([item.id, item.version, tags]));
  const clearKey = useMutationKey(JSON.stringify([item.id, item.version, 'clear']));
  useEffect(() => setTags(item.acceptedTags.length ? item.acceptedTags : item.eligibleSuggestedTags ?? []), [item.id, item.version]);
  useEffect(() => { if (error) { feedbackRef.current?.focus(); feedbackRef.current?.scrollIntoView({ block: 'nearest' }); } }, [error]);
  async function accept(clear = false) {
    if (busy || (clear ? !item.acceptedTags.length : !changed)) return;
    setBusy(true); setError('');
    try { onUpdated(await rd1<AiCreatorAnalysis>(`/ai-workspace/analyses/${item.id}/accept`, { tags: clear ? [] : tags, version: item.version, idempotencyKey: clear ? clearKey : key })); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <article className="rounded-lg border bg-white p-4">
    <div className="flex flex-wrap items-center justify-between gap-2"><div className="flex items-center gap-2"><input type="checkbox" aria-label={`将 ${item.creatorName} 加入本次候选名单`} checked={selected} onChange={e => onSelect(e.target.checked)} /><Link className="font-semibold text-primary" to={`/resources/${item.creatorId}`}>{item.creatorName}</Link></div><span className="text-xs text-muted-foreground">{({ ...verdicts, error: '失败 / 已取消', pending: '待完成' })[group]} · {statuses[item.status]} · 记录更新于 {time(item.updatedAt)}</span></div>
    <ErrorNotice error={item.error ?? ''} />
    <p className="my-3 whitespace-pre-wrap text-xs text-slate-700">本次证据覆盖：{item.coverage || '尚未读取内容'}</p>
    <div className="grid gap-2">{item.results.map((result, i) => <div key={i} className="rounded-md bg-muted/30 p-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2"><strong className="break-words">{result.criterion}</strong><span className={`shrink-0 rounded px-2 py-0.5 text-xs ${result.verdict === 'match' ? 'bg-green-50 text-green-800' : result.verdict === 'not_match' ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-800'}`}>{verdicts[result.verdict]}</span></div>
      <p className="mt-2 whitespace-pre-wrap break-words">{result.reason}</p>
      {result.evidence.map((e, n) => <blockquote key={`${e.id}-${n}`} className="mt-2 border-l-2 pl-3 text-xs text-muted-foreground"><p className="whitespace-pre-wrap break-words">{e.quote}</p>{safeUrl(e.url) && <a href={safeUrl(e.url)} className="text-primary" target="_blank" rel="noreferrer">查看引用笔记</a>}</blockquote>)}
    </div>)}</div>
    {item.status === 'ready' && <div className="mt-3 grid gap-2 border-t pt-3">
      {!!choices.length && <><p className="text-xs">复核后选择要保留或采用的标签</p><div className="flex flex-wrap gap-3">{choices.map(tag => <label key={tag} className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={tags.includes(tag)} disabled={busy} onChange={e => setTags(old => e.target.checked ? [...old, tag] : old.filter(t => t !== tag))} />{tag}{!eligible.includes(tag) && <small className="text-muted-foreground">已采用，撤销后不可重新采用</small>}</label>)}</div></>}
      {!!readOnlySuggestions.length && <p className="text-xs text-muted-foreground">原建议（仅查看） · {readOnlySuggestions.join('、')}</p>}
      {!choices.length && !readOnlySuggestions.length && <p className="text-xs text-muted-foreground">暂无可采用的标签。</p>}
      {!!item.acceptedTags.length && <p className="text-xs text-muted-foreground">本次已采用 · {item.acceptedTags.join('、')}</p>}
      <div ref={feedbackRef} tabIndex={-1} className="rounded-md focus:outline-primary"><ErrorNotice error={error} /></div>
      <div className="flex flex-wrap gap-2">{changed && <Button size="sm" disabled={busy} onClick={() => accept()}>{busy ? '正在保存…' : !tags.length ? '撤销本次采用' : item.acceptedTags.length ? '保存所选标签' : '采用所选标签'}</Button>}
        {!changed && !!item.acceptedTags.length && <Button size="sm" variant="outline" disabled={busy} onClick={() => accept(true)}>撤销本次采用</Button>}
      </div>
    </div>}
    <div className="mt-3 flex flex-wrap items-start gap-3"><details className="min-w-0 flex-1"><summary className="cursor-pointer text-xs text-primary">查看分析依据（{item.evidence.length}）</summary><div className="mt-3"><EvidenceList items={item.evidence} /></div></details><Button size="sm" variant="outline" onClick={() => onEvidence(item.creatorId)}>补充笔记内容</Button></div>
  </article>;
}

export function AiWorkspacePage() {
  const [params] = useSearchParams();
  return params.get('history') === '1' ? <ConditionHistoryPage/> : <AnalysisWorkspace/>;
}

function ConditionHistoryPage() {
  const [params] = useSearchParams();
  const projectId = params.get('projectId') ?? '';
  const origin = safeTaskReturn(params.get('returnTo') ?? '') ?? '/resources';
  const runs = useQuery({...conditionHistoryQuery(projectId), retry: false, refetchOnMount:'always',
    refetchInterval:q=>taskPollInterval(!!q.state.data?.some(run=>pendingAiTask(run.status)),q.state.error)});
  const analysisUrl = (id: string) => '/resources/ai?' + new URLSearchParams({tab:'tagging',projectId,returnTo:origin,run:id});
  return <div className="mx-auto max-w-6xl space-y-5 p-5 md:p-7">
    <Link className="text-sm text-muted-foreground hover:text-primary" to={origin}>{taskReturnLabel(origin)}</Link>
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold">项目条件分析记录</h1>
      <Button asChild variant="outline"><Link to={analysisUrl('')}>新建条件分析</Link></Button>
    </header>
    <AiHistoryNav current="analysis" origin={origin} projectId={projectId}/>
    <section aria-label="条件分析任务" className="divide-y rounded-lg border bg-card">
      {runs.isError ? <div className="p-4" role="alert">{runs.error.message} <Button variant="ghost" onClick={()=>void runs.refetch()}>重新读取记录</Button></div>
        : runs.isPending ? <p role="status" className="p-4 text-sm">正在读取项目条件分析记录…</p>
        : !runs.data.length ? <p className="p-4 text-sm text-muted-foreground">还没有项目条件分析记录。</p>
        : runs.data.map(run=><Link key={run.id} to={analysisUrl(run.id)} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm hover:bg-muted">
          <span className="font-medium">{run.name}</span>
          <span className="text-muted-foreground">{time(run.createdAt)} · {run.creatorIds.length} 位达人 · {statuses[run.status]}</span>
        </Link>)}
    </section>
  </div>;
}

function AnalysisWorkspace() {
  const [params, setParams] = useSearchParams();
  const location = useLocation(), navigate = useNavigate();
  const [draft, setDraft] = useState<AiWorkspaceDraft>(emptyWorkspaceDraft);
  const draftRef = useRef(draft), paramsRef = useRef(params), replaceFromSaved = useRef(false); paramsRef.current = params;
  const [draftLoaded, setDraftLoaded] = useState(false), [draftLoadError, setDraftLoadError] = useState(''), [loadAttempt, setLoadAttempt] = useState(0);
  const [draftSave, setDraftSave] = useState<DraftSaveState>({ status: 'saved', error: '', updatedAt: null });
  const writerRef = useRef<DraftWriter | null>(null);
  if (!writerRef.current) writerRef.current = new DraftWriter(input => rd1<UiDraft>('/ui-drafts/ai-workspace', input, 'PUT'), setDraftSave);
  const writer = writerRef.current;
  const { criteria, runName, projectId, sourceQuestion, sourceUnresolved, conversationId, tab, creatorIds: selected } = draft;
  function updateDraft(changes: Partial<AiWorkspaceDraft>) {
    const next = { ...draftRef.current, ...changes }; draftRef.current = next; setDraft(next); writer.update(next);
  }
  function updateField<K extends keyof AiWorkspaceDraft>(key: K, input: SetStateAction<AiWorkspaceDraft[K]>) {
    const value = typeof input === 'function' ? (input as (previous: AiWorkspaceDraft[K]) => AiWorkspaceDraft[K])(draftRef.current[key]) : input;
    updateDraft({ [key]: value });
  }
  const setCriteria = (value: string) => updateField('criteria', value), setRunName = (value: string) => updateField('runName', value);
  const setSelected = (input: SetStateAction<string[]>) => {
    const value = typeof input === 'function' ? input(draftRef.current.creatorIds) : input;
    if (value.length > 100) { setCreatorError('每次最多选择 100 位达人，请先移除部分名单再选择。'); return; }
    updateField('creatorIds', value);
  };
  const [status, setStatus] = useState<AiWorkspaceStatus>(), [error, setError] = useState(''), [notice, setNotice] = useState(''), [refresh, setRefresh] = useState(0);
  const [tagConsent, setTagConsent] = useState(false), [retryConsent, setRetryConsent] = useState(false), [busy, setBusy] = useState('');
  const [names, setNames] = useState<Record<string, string>>({});
  const [search, setSearch] = useState(''), [activeSearch, setActiveSearch] = useState(''), [page, setPage] = useState(1), [creators, setCreators] = useState<LibraryResult>(), [creatorLoading, setCreatorLoading] = useState(false), [creatorError, setCreatorError] = useState('');
  const [projects, setProjects] = useState<ProjectDTO[]>([]);
  const [project, setProject] = useState<ProjectDTO>();
  const cache=useQueryClient(),mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const [shortlist, setShortlist] = useState<string[]>([]), [resultFilter, setResultFilter] = useState<AnalysisGroup | 'all'>('all'), [candidateConsent, setCandidateConsent] = useState(false), [candidateError, setCandidateError] = useState('');
  const [actionError, setActionError] = useState<{ area: 'chat' | 'tagging' | 'results'; message: string }>();
  const chatActionRef = useRef<HTMLDivElement>(null), tagActionRef = useRef<HTMLDivElement>(null), resultActionRef = useRef<HTMLDivElement>(null);
  const [evidenceCreator, setEvidenceCreator] = useState(''), [evidence, setEvidence] = useState<AiEvidence[]>([]), [evidenceError, setEvidenceError] = useState(''), [evidenceLoading, setEvidenceLoading] = useState(false);
  const [noteTitle, setNoteTitle] = useState(''), [noteUrl, setNoteUrl] = useState(''), [noteText, setNoteText] = useState(''), [noteDate, setNoteDate] = useState('');
  const runId = params.get('run') ?? '';
  const runsQuery=useQuery({...conditionHistoryQuery(projectId),enabled:draftLoaded&&tab==='tagging',retry:false,refetchOnMount:'always',refetchInterval:q=>taskPollInterval(!!q.state.data?.some(r=>pendingAiTask(r.status)),q.state.error)});
  const runs=runsQuery.data??[],runQuery=useQuery({queryKey:['analysis-run',runId],queryFn:()=>rd1<AiAnalysisRun>(`/ai-workspace/runs/${encodeURIComponent(runId)}`),enabled:!!runId&&tab==='tagging',retry:false,refetchOnMount:'always',refetchInterval:q=>taskPollInterval(pendingAiTask(q.state.data?.status),q.state.error)});
  const run=runQuery.data,runLoading=!!runId&&runQuery.isLoading;
  const finderReturn = safeFinderReturn(params.get('returnTo'));
  const finderDestination = resourceTaskReturn(finderReturn ?? finderReturnUrl(new URLSearchParams(projectId ? { projectId } : {}), [], conversationId),true);
  const [runNonce, setRunNonce] = useState(() => crypto.randomUUID());
  const runKey = useMutationKey(JSON.stringify([runName, projectId, selected, criteria, runNonce]));
  const evidenceKey = useMutationKey(JSON.stringify([evidenceCreator, noteTitle, noteUrl, noteText, noteDate]));
  const candidateProjectId = run?.projectId || projectId;
  const candidateProject = projects.find(p => p.id === candidateProjectId);
  const candidateKey = useMutationKey(JSON.stringify([runId, candidateProjectId, shortlist]));
  const ready = !!status?.enabled && !!status?.configured;
  const selectedSignature = JSON.stringify(selected);
  function changeParams(changes: Record<string, string | undefined>) {
    const next = new URLSearchParams(paramsRef.current);
    for (const [key, val] of Object.entries(changes)) { if (val !== undefined) next.set(key, val); else next.delete(key); }
    const value = restoreWorkspaceDraft(draftRef.current, next);
    if ('conversation' in changes) value.conversationId = changes.conversation ?? '';
    if ('projectId' in changes) value.projectId = changes.projectId ?? '';
    updateDraft(value); next.delete('creatorIds'); paramsRef.current = next; setParams(next);
  }
  function failAction(area: 'chat' | 'tagging' | 'results', message: string) { setActionError({ area, message }); }
  function requireModel() { if (!ready) { failAction('tagging', '请先配置并启用 AI 服务，然后刷新配置。'); return false; } if (!tagConsent) { failAction('tagging', '请先勾选本次发送同意，再开始 AI 处理。'); return false; } return true; }
  async function configure() {
    try { await writer.flush(); navigate(`/settings?tab=ai&returnTo=${encodeURIComponent(workspaceReturnUrl(location.pathname, paramsRef.current, draftRef.current))}`); }
    catch (e) { failAction(tab, `草稿尚未保存，已留在当前任务。${(e as Error).message}`); }
  }
  function reloadSavedDraft() {
    if (!window.confirm('重新读取会替换本页未保存的输入。请先复制需要保留的文字；是否载入本机已保存草稿？')) return;
    replaceFromSaved.current = true; setDraftLoaded(false); setTagConsent(false); setRetryConsent(false); setLoadAttempt(value => value + 1);
  }
  async function clearTask() {
    if (!window.confirm('清空当前未完成任务的输入和名单？已保存的对话、分析任务和标签会保留。')) return;
    updateDraft(emptyWorkspaceDraft()); setTagConsent(false); setShortlist([]); setActionError(undefined); setNotice('');
    const next = new URLSearchParams(); next.set('tab', 'chat'); next.set('projectId', ''); next.set('conversation', ''); if (finderReturn) next.set('returnTo', finderReturn); paramsRef.current = next; setParams(next, { replace: true });
    try { await writer.flush(); } catch (e) { failAction('chat', `清空尚未保存。${(e as Error).message}`); }
  }
  useEffect(() => {
    let active = true; setDraftLoadError('');
    rd1<UiDraft>('/ui-drafts/ai-workspace').then(stored => {
      if (!active) return;
      const restored = restoreWorkspaceDraft(stored.value, replaceFromSaved.current ? new URLSearchParams() : paramsRef.current);
      replaceFromSaved.current = false;
      writer.load(stored); draftRef.current = restored; setDraft(restored); writer.update(restored); setDraftLoaded(true);
      const next = new URLSearchParams(paramsRef.current); if(next.has('creatorIds')&&!next.has('run'))next.set('run','');next.delete('creatorIds'); next.set('tab', restored.tab); next.set('conversation', restored.conversationId); next.set('projectId', restored.projectId);
      paramsRef.current = next; setParams(next, { replace: true });
    }).catch(e => { if (active) setDraftLoadError(e.message); });
    return () => { active = false; };
  }, [loadAttempt]);
  useEffect(() => {
    if (!draftLoaded) return;
    try {
      const next = restoreWorkspaceDraft(draftRef.current, params);
      if (JSON.stringify(next) !== JSON.stringify(draftRef.current)) updateDraft(next);
      if (params.has('creatorIds')) { const clean = new URLSearchParams(params); if(!clean.has('run'))clean.set('run','');clean.delete('creatorIds'); paramsRef.current = clean; setParams(clean, { replace: true }); }
    } catch (e) { setError((e as Error).message); }
  }, [location.search, draftLoaded]);
  useEffect(() => {
    if (!draftLoaded || draftSave.status !== 'pending') return;
    const timer = setTimeout(() => { void writer.flush().catch(() => {}); }, 450);
    return () => clearTimeout(timer);
  }, [draft, draftLoaded, draftSave.status]);
  useNavigationSave(draftLoaded && writer.dirty, () => writer.flush(), error => failAction(tab, `离开前保存草稿失败，输入仍保留。${error.message}`));
  useEffect(() => { if (actionError) { const target = actionError.area === 'chat' ? chatActionRef : actionError.area === 'tagging' ? tagActionRef : resultActionRef; target.current?.focus(); target.current?.scrollIntoView({ block: 'nearest' }); } }, [actionError]);
  useEffect(() => { setShortlist([]); setCandidateConsent(false); setCandidateError(''); setResultFilter('all'); setRetryConsent(false); }, [runId]);
  useEffect(() => setTagConsent(false), [selectedSignature, criteria, projectId]);
  useEffect(() => setCandidateConsent(false), [JSON.stringify(shortlist), candidateProjectId]);
  function reloadRuns(){return cache.invalidateQueries({queryKey:['analysis-runs']});}
  useEffect(() => { let active = true; rd1<AiWorkspaceStatus>('/ai-workspace/status').then(data => { if (active) setStatus(data); }).catch(e => { if (active) setError(e.message); }); return () => { active = false; }; }, [refresh]);
  useEffect(() => { rd1<ProjectDTO[] | Page<ProjectDTO>>('/projects?pageSize=100').then(data => setProjects(Array.isArray(data) ? data : data.items)).catch(e => setError(e.message)); }, []);
  useEffect(()=>{
    if(!draftLoaded||tab!=='tagging'||params.has('run')||params.has('creatorIds')||runsQuery.isFetching||!runsQuery.data)return;
    const id=resumeAiTaskId(runsQuery.data);
    if(id)setParams(old=>{const next=new URLSearchParams(old);next.set('run',id);return next;},{replace:true});
  },[draftLoaded,tab,params,runsQuery.isFetching,runsQuery.data,setParams]);
  useEffect(() => { let active = true; setProject(undefined); if (projectId) rd1<ProjectDTO>(`/projects/${encodeURIComponent(projectId)}`).then(data => { if (active) setProject(data); }).catch(e => { if (active) setError(e.message); }); return () => { active = false; }; }, [projectId]);
  useEffect(()=>{if(run&&!pendingAiTask(run.status))void reloadRuns();},[run?.id,run?.status]);
  useEffect(() => {
    if (tab !== 'tagging') return;
    const controller = new AbortController(); setCreatorLoading(true); setCreatorError(''); setCreators(undefined);
    queryLibrary({ dataset: 'creators', q: activeSearch, page, pageSize: 100 }, controller.signal).then(data => { setCreators(data); setNames(old => ({ ...old, ...Object.fromEntries(data.items.filter(row => row.creatorId).map(row => [row.creatorId!, value(row.values.displayName)])) })); }).catch(e => { if (!controller.signal.aborted) setCreatorError(e.message); }).finally(() => { if (!controller.signal.aborted) setCreatorLoading(false); }); return () => controller.abort();
  }, [tab, activeSearch, page, refresh]);
  useEffect(() => { const controller = new AbortController(); const missing = selected.filter(id => !names[id]); if (missing.length) void readCreatorNames(missing, query => queryLibrary(query, controller.signal)).then(found => { if (!controller.signal.aborted) setNames(old => ({ ...old, ...Object.fromEntries(missing.map(id => [id, found[id] ?? '原档案已合并或暂不可用'])) })); }).catch(e => { if (!controller.signal.aborted) setCreatorError(`读取所选名单失败：${e.message}`); }); return () => controller.abort(); }, [selectedSignature, refresh]);
  useEffect(() => { let active = true; setEvidence([]); setEvidenceError(''); if (!evidenceCreator) return; setEvidenceLoading(true); rd1<AiEvidence[]>(`/ai-workspace/evidence/${encodeURIComponent(evidenceCreator)}`).then(data => { if (active) setEvidence(data); }).catch(e => { if (active) setEvidenceError(e.message); }).finally(() => { if (active) setEvidenceLoading(false); }); return () => { active = false; }; }, [evidenceCreator]);
  async function startRun() {
    if(startReasons.length){failAction('tagging',startReasons.join('；'));return;}
    if(!requireModel()||busy)return;
    const origin=paramsRef.current.toString();
    setBusy('run');setActionError(undefined);
    try{
      await writer.flush();
      const created=await rd1<AiAnalysisRun>('/ai-workspace/runs',{name:runName.trim()||'达人内容分析',projectId:projectId||undefined,creatorIds:selected,criteria:conditions,consent:true,idempotencyKey:runKey});
      cache.setQueryData(['analysis-run',created.id],created);void reloadRuns();
      if(!mounted.current||paramsRef.current.toString()!==origin)return;
      changeParams({run:created.id});setRunNonce(crypto.randomUUID());setTagConsent(false);
      setNotice('分析任务已保存。离开后仍会逐位分析，可在任务记录查看进度和结果。');
    }catch(e){if(mounted.current)failAction('tagging',(e as Error).message);}
    finally{if(mounted.current)setBusy('');}
  }
  async function runAction(action:'cancel'|'retry') {
    if(!run||busy)return;
    if(action==='retry'&&(!ready||!retryConsent)){failAction('results','请先配置 AI 服务，并确认重试此历史任务的发送范围。');return;}
    setBusy(action);setActionError(undefined);
    try{
      const saved=await rd1<AiAnalysisRun>(`/ai-workspace/runs/${encodeURIComponent(run.id)}/${action}`,action==='retry'?{consent:true}:{});
      const key=['analysis-run',run.id];
      await cache.cancelQueries({queryKey:key,exact:true});cache.setQueryData(key,saved);
      void cache.invalidateQueries({queryKey:key,exact:true});void reloadRuns();
      if(mounted.current)setRetryConsent(false);
    }catch(e){if(mounted.current)failAction('results',(e as Error).message);}
    finally{if(mounted.current)setBusy('');}
  }
  function openEvidence(id: string) { setEvidenceCreator(id); setNoteTitle(''); setNoteUrl(''); setNoteText(''); setNoteDate(''); }
  function closeEvidence() { if (busy === 'evidence') return; if ((noteTitle || noteUrl || noteText || noteDate) && !window.confirm('补充的笔记尚未保存，确定关闭吗？')) return; setEvidenceCreator(''); }
  async function saveEvidence() { setBusy('evidence'); setEvidenceError(''); try { const saved = await rd1<AiEvidence>('/ai-workspace/evidence', { creatorId: evidenceCreator, title: noteTitle.trim(), url: noteUrl.trim(), text: noteText.trim(), publishedAt: noteDate || undefined, idempotencyKey: evidenceKey }); setEvidence(old => [saved, ...old.filter(item => item.id !== saved.id)]); setNoteTitle(''); setNoteUrl(''); setNoteText(''); setNoteDate(''); setNotice('笔记内容已保存在本地，可重新分析此达人。'); } catch (e) { setEvidenceError((e as Error).message); } finally { setBusy(''); } }
  function reuseRun() { if (!run) return; updateDraft({ creatorIds: run.creatorIds, criteria: run.criteria.join('\n'), projectId: run.projectId ?? '', runName: `${run.name.slice(0, 85)} · 再次分析`, sourceQuestion: '', sourceUnresolved: [] }); setTagConsent(false); setRunNonce(crypto.randomUUID()); changeParams({projectId: run.projectId ?? undefined}); setNotice('已带入历史名单和条件。补充或调整内容后点击“开始分析”，将保存为新的任务，旧结果保留。'); }
  async function useProjectCreators() { if (!projectId) return; setBusy('project'); setActionError(undefined); try { const rows = await rd1<{creatorId: string; creatorName: string}[]>(`/projects/${encodeURIComponent(projectId)}/cooperations`); const ids = [...new Set(rows.map(r => r.creatorId))]; const merged = [...new Set([...draftRef.current.creatorIds, ...ids])]; if (merged.length > 100) { failAction('tagging', `合并后有 ${merged.length} 位达人，超过每次 100 位上限。请从名单中分批选择；当前选择已保留。`); return; } setSelected(merged); setNames(old => ({...old, ...Object.fromEntries(rows.map(r => [r.creatorId, r.creatorName]))})); setNotice(ids.length ? `已加入本项目 ${ids.length} 位达人，重复达人已合并。` : '本项目还没有候选达人。'); } catch (e) { failAction('tagging', (e as Error).message); } finally { setBusy(''); } }
  async function addCandidates() {
    if (!candidateProjectId || !shortlist.length || !candidateConsent) return;
    setBusy('candidates'); setCandidateError('');
    try { await writer.flush(); await rd1(`/projects/${encodeURIComponent(candidateProjectId)}/candidates`, { creatorIds: shortlist, idempotencyKey: candidateKey }); setNotice(`已将 ${shortlist.length} 位达人加入项目候选；已有候选会复用。`); setCandidateConsent(false); }
    catch (e) { setCandidateError((e as Error).message); resultActionRef.current?.focus(); resultActionRef.current?.scrollIntoView({ block: 'nearest' }); } finally { setBusy(''); }
  }
  const conditions = criteria.split('\n').map(s => s.trim()).filter(Boolean);
  const modelReason = !status ? '正在读取 AI 配置' : !ready ? '请先配置并启用 AI 服务' : '';
  const startReasons = [modelReason, !selected.length ? '请先选择达人' : selected.length > 100 ? '名单最多 100 位' : '', !conditions.length ? '请填写分析条件' : conditions.length > 15 || conditions.some(c => c.length > 300) ? '最多 15 个条件，每条不超过 300 字' : new Set(conditions).size !== conditions.length ? '请合并重复的分析条件' : '', projectId && (!project || project.status === 'archived') ? '请等待项目读取，或选择未归档项目' : '', !tagConsent ? '请核对条件并勾选本次发送同意' : ''].filter(Boolean);
  const groupNames: Record<AnalysisGroup | 'all', string> = { all: '全部', match: '全部条件符合', not_match: '存在不符合', unknown: '待核实', error: '失败 / 取消', pending: '待完成' };
  const visibleResults = run?.items?.filter(item => resultFilter === 'all' || analysisGroup(item, run.criteria.length) === resultFilter) ?? [];
  const creatorRows = [...new Map((creators?.items ?? []).filter(row => row.creatorId).map(row => [row.creatorId!, row])).values()];
  return <div className="rd-page grid min-w-0 gap-4">
    <header className="flex flex-wrap items-center justify-between gap-3"><div><p className="text-[10px] tracking-[.18em] text-muted-foreground">CONTENT REVIEW</p><h1 className="mt-1 text-[27px] font-semibold">内容复核与标签</h1><p className="mt-1 text-xs text-muted-foreground">按自定义条件复核已读取的内容，每个结论保留依据。历史结果不代表近期内容已核验。</p></div><Button variant="outline" asChild><Link to={finderDestination}>{finderReturn ? '返回本次找人' : '返回资源库找人'}</Link></Button></header>
    <div className={`${panel} grid gap-2 text-xs`}><div className="flex flex-wrap items-center justify-between gap-3"><p role="status">{!draftLoaded ? draftLoadError ? '草稿未能读取，暂不可编辑' : '正在恢复上次任务…' : draftSave.status === 'saving' ? '正在保存任务草稿…' : draftSave.status === 'pending' ? '任务输入待保存…' : draftSave.status === 'error' ? '任务草稿尚未保存' : draftSave.updatedAt ? `任务草稿已保存 · ${time(draftSave.updatedAt)}` : '输入后自动保存任务草稿'}</p><Button size="sm" variant="ghost" disabled={!draftLoaded || !!busy || draftSave.status === 'saving'} onClick={clearTask}>清空当前任务</Button></div><p className="text-slate-600">问题、条件、项目和名单保存在本机。刷新或返回可继续；外发同意需每次重新确认。</p><ErrorNotice error={draftLoadError} retry={() => setLoadAttempt(v => v + 1)} /><ErrorNotice error={draftSave.error} retry={() => { void writer.flush().catch(() => {}); }} />{draftLoaded && draftSave.status === 'error' && <Button size="sm" variant="outline" onClick={reloadSavedDraft}>核对后载入已保存草稿</Button>}</div>
    <div className={`${panel} flex flex-wrap items-center justify-between gap-3 text-xs`}><div><strong>{status ? ready ? `AI 已配置 · ${status.model}` : 'AI 尚未启用或未配置完整' : '正在读取 AI 配置…'}</strong><p className="mt-1 text-slate-600">{ready ? '已配置不代表本次任务已验证。模型只提供建议，采用标签需人工复核。' : '可查看历史记录、选择达人和补充笔记；开始 AI 处理前需配置模型。'}</p></div><div className="flex gap-2"><Button size="sm" variant="outline" disabled={!draftLoaded || !!busy} onClick={configure}>保存任务并设置 AI</Button><Button size="sm" variant="ghost" onClick={() => { setError(''); setRefresh(v => v + 1); }}>刷新配置</Button></div></div>
    <fieldset disabled={!draftLoaded} className="grid min-w-0 gap-4">
    <nav className="flex gap-5 border-b" aria-label="AI 工作区"><Link className="border-b-2 border-transparent px-1 py-3 text-sm text-primary" to={finderDestination}>资源库找人</Link><button className={`border-b-2 px-1 py-3 text-sm ${tab === 'tagging' ? 'border-primary font-semibold text-primary' : 'border-transparent text-muted-foreground'}`} onClick={() => changeParams({ tab: 'tagging' })}>达人内容复核与标签</button></nav>
    <ErrorNotice error={error} />{notice && <div role="status" className="flex items-center justify-between gap-2 rounded-md bg-blue-50 p-3 text-xs"><span>{notice}</span><button className="shrink-0 text-primary" onClick={() => setNotice('')}>关闭提示</button></div>}
    {tab === 'chat' ? <section className={`${panel} grid gap-3`}><h2 className="font-semibold">在资源库继续找人</h2><p className="text-sm text-slate-600">自然语言要求、手动筛选和结果表格已放在同一页。已保存的问题和历史对话可继续使用。</p><div ref={chatActionRef} tabIndex={-1}><ErrorNotice error={actionError?.area === 'chat' ? actionError.message : ''}/></div><Button asChild><Link to={finderDestination}>带着问题返回资源库</Link></Button></section> : <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(320px,420px)_minmax(0,1fr)]"><div className="grid min-w-0 content-start gap-4"><section className={`${panel} grid gap-3`}><h2 className="font-semibold">1. 选择要分析的达人</h2><form className="flex gap-2" onSubmit={e => { e.preventDefault(); setActiveSearch(search.trim()); setPage(1); }}><Input aria-label="搜索待分析达人" placeholder="搜索昵称、账号或其他字段" value={search} onChange={e => setSearch(e.target.value)} /><Button type="submit" variant="outline">搜索</Button></form><ErrorNotice error={creatorError} retry={() => setRefresh(v => v + 1)} />{creatorLoading ? <p role="status" className="py-4 text-xs text-muted-foreground">正在读取达人…</p> : <><div className="flex items-center justify-between text-xs"><label className="flex items-center gap-2"><input aria-label="选择本页达人" type="checkbox" disabled={!creatorRows.length} checked={!!creatorRows.length && creatorRows.every(r => selected.includes(r.creatorId!))} onChange={e => setSelected(old => e.target.checked ? [...new Set([...old, ...creatorRows.map(r => r.creatorId!)])] : old.filter(id => !creatorRows.some(r => r.creatorId === id)))} />选择本页达人</label><span className="text-muted-foreground">账号行按达人去重</span></div><div className="max-h-64 divide-y overflow-y-auto rounded-md border">{creatorRows.map(row => <div key={row.creatorId} className="flex items-center gap-2 p-2 text-xs"><label className="flex min-w-0 flex-1 items-center gap-2"><input aria-label={`选择 ${value(row.values.displayName)}`} type="checkbox" checked={selected.includes(row.creatorId!)} onChange={e => setSelected(old => e.target.checked ? [...new Set([...old, row.creatorId!])] : old.filter(id => id !== row.creatorId))} /><span className="truncate">{value(row.values.displayName)}</span></label><button className="shrink-0 text-primary" onClick={() => openEvidence(row.creatorId!)}>补充笔记</button></div>)}{!creatorRows.length && <p className="p-4 text-center text-xs text-muted-foreground">{activeSearch ? '没有匹配的达人，请调整搜索。' : '暂无达人。请先同步飞书资源表，或在资源库手动新增达人。'}</p>}</div><div className="flex items-center justify-between gap-2 text-xs"><span>第 {page} / {Math.max(1, Math.ceil((creators?.total ?? 0) / 100))} 页</span><div className="flex gap-2"><Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>上一页</Button><Button size="sm" variant="outline" disabled={!creators || page * 100 >= creators.total} onClick={() => setPage(p => p + 1)}>下一页</Button></div></div></>}
      <div className="rounded-md bg-blue-50 p-3 text-xs"><div className="flex justify-between"><strong>已选 {selected.length} 位达人（跨页保留）</strong><button className="text-primary" onClick={() => setSelected([])}>清空</button></div>{!!selected.length && <div className="mt-2 flex max-h-32 flex-wrap gap-2 overflow-y-auto">{selected.map(id => <button key={id} title="移除此达人" className="rounded border bg-white px-2 py-1" onClick={() => setSelected(old => old.filter(v => v !== id))}>{names[id] ?? '正在读取昵称…'} ×</button>)}</div>}</div>
    </section><section className={`${panel} grid gap-3`}>
      <h2 className="font-semibold">2. 核对本次分析条件</h2>
      {(sourceQuestion || sourceUnresolved.length > 0) && <div className="grid gap-2 rounded-md border border-blue-200 bg-blue-50 p-3 text-xs"><strong>从找人任务带入，请核对后开始</strong><p className="whitespace-pre-wrap break-words">原问题：{sourceQuestion || '未记录'}</p>{!!sourceUnresolved.length && <div><p>底表尚未核实：</p><ul className="mt-1 list-inside list-disc">{sourceUnresolved.map((condition, i) => <li key={i}>{condition}</li>)}</ul></div>}<p>下方条件可编辑。查库结果只是候选，内容不足仍会标为待核实。当前按自定义条件核验，尚不包含 Skill 专属规则或完整视频核验。</p></div>}
      <Field label="关联项目（可选）"><Select disabled={!!busy} value={projectId} onChange={e => changeParams({ projectId: e.target.value,run:undefined })}><option value="">不关联项目</option>{projects.map(p => <option key={p.id} value={p.id} disabled={p.status === 'archived'}>{p.name}{p.status === 'archived' ? '（已归档）' : ''}</option>)}</Select></Field>
      <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={!project?.brief || !!busy} onClick={() => { setCriteria(project?.brief ?? ''); setNotice('已带入项目需求，请将要核验的条件整理为每行一个后开始分析。'); }}>带入项目需求</Button><Button size="sm" variant="outline" disabled={!projectId || !!busy} onClick={useProjectCreators}>选择本项目候选达人</Button></div>
      <Field label="任务名称"><Input disabled={!!busy} value={runName} maxLength={100} onChange={e => setRunName(e.target.value)} placeholder="例如：A 项目宝妈初筛" /></Field>
      <Field label="分析条件（每行一个）"><Textarea disabled={!!busy} rows={5} maxLength={10000} value={criteria} onChange={e => setCriteria(e.target.value)} placeholder={'30 岁以上的职场宝妈\n孩子年龄 3–6 岁'} /></Field>
      <p className="text-xs text-muted-foreground">条件可自由填写。{tagDictionaryGuidance}</p>
      <div className="flex flex-wrap gap-2 text-xs">{[['宝妈需求', '30 岁以上的职场宝妈\n孩子年龄 3–6 岁'], ['护肤运动需求', '年龄 25 岁以上\n混合偏干肤质\n经常参与户外运动'], ['加拿大经历', '曾在加拿大旅游或留学']].map(([label, text]) => <button key={label} disabled={!!busy} className="rounded border px-2 py-1 text-primary" onClick={() => setCriteria(text)}>{label}</button>)}</div>
      <p className="text-xs text-slate-600">每次最多 100 位达人、15 个条件，每条不超过 300 字。</p>
      <p className="text-xs text-slate-600">{status?.contentNotice || '尝试读取所选达人的公开主页内容；登录限制、不可访问或内容不足时标为待核实，可人工补充笔记后重试。'} 只分析实际读取的文本，不凭外貌猜年龄或经历。每位达人的实际来源与限制会列在结果中。</p>
      <label className="flex items-start gap-2 text-xs text-slate-700"><input type="checkbox" className="mt-0.5" checked={tagConsent} onChange={e => setTagConsent(e.target.checked)} /><span>我已核对上述名单与条件，同意将分析条件及所选达人的公开笔记／人工补充内容发送给设置中的 AI 服务。不会发送商务联系方式或整库资料。</span></label>
      <div ref={tagActionRef} tabIndex={-1} className="grid gap-2 rounded-md focus:outline-primary"><ErrorNotice error={actionError?.area === 'tagging' ? actionError.message : ''} />{!!startReasons.length && <p className="text-xs text-slate-700">{startReasons.join('；')}。</p>}<div className="flex flex-wrap gap-2">{!ready && <Button variant="outline" disabled={!!busy || !draftLoaded} onClick={configure}>保存任务并配置 AI</Button>}<Button disabled={!!busy || !draftLoaded || !!startReasons.length} onClick={startRun}>{busy === 'run' ? '正在创建任务…' : `开始分析 ${selected.length} 位达人`}</Button></div></div>
    </section></div>
    <div className="grid min-w-0 content-start gap-4"><section className={`${panel} grid gap-3`}>
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">项目条件分析记录</h2><Button size="sm" variant="ghost" onClick={() => { void runsQuery.refetch();if(runId)void runQuery.refetch(); }}>刷新结果</Button></div>
      <AiHistoryNav current="analysis" origin={finderReturn??finderDestination} projectId={projectId}/>
      <Select aria-label="项目条件分析任务" value={runId} onChange={e => changeParams({ run: e.target.value })}><option value="">选择项目条件分析任务</option>{runId && !runs.some(r => r.id === runId) && <option value={runId}>{run?.name ?? '当前任务'}</option>}{runs.map(r => <option key={r.id} value={r.id}>{r.name} · {time(r.createdAt)} · {r.creatorIds.length} 人 · {statuses[r.status]}</option>)}</Select>
      {runsQuery.error&&<ErrorNotice error={runsQuery.error.message} retry={()=>void runsQuery.refetch()}/>}
      {runId&&runQuery.error&&<ErrorNotice error={runQuery.error.message} retry={()=>void runQuery.refetch()}/>}
      {runLoading && <p role="status" className="text-sm text-muted-foreground">正在读取分析结果…</p>}
      {!runId && <div className="grid gap-2 py-10 text-center"><p className="text-sm">{runs.length?'选择一项任务查看分析结果。':'还没有项目条件分析记录。'}</p><p className="text-xs text-muted-foreground">任务、条件、证据和复核标签都会保存，可随时回来查看。</p></div>}
      <div ref={resultActionRef} tabIndex={-1} className="grid gap-3 rounded-md focus:outline-primary"><ErrorNotice error={actionError?.area === 'results' ? actionError.message : ''} />
      {run && <>
        <div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="font-medium">{run.name}</h3><p className="mt-1 text-xs text-slate-600">{statuses[run.status]} · {run.items?.filter(i => ['ready', 'error', 'cancelled'].includes(i.status)).length ?? 0} / {run.creatorIds.length} 人已处理{pendingAiTask(run.status) && ' · 离开后继续分析'}</p></div><div className="flex flex-wrap gap-2">{['queued', 'running'].includes(run.status) ? <Button size="sm" variant="outline" disabled={!!busy} onClick={() => runAction('cancel')}>取消未完成任务</Button> : <>{run.items?.some(i => ['error', 'cancelled'].includes(i.status)) && <Button size="sm" variant="outline" disabled={!!busy || !ready || !retryConsent} onClick={() => runAction('retry')}>重试失败 / 取消项</Button>}<Button size="sm" variant="outline" disabled={!!busy} onClick={reuseRun}>按这些条件再次分析</Button></>}</div></div>
        <p className="text-xs text-slate-600">任务创建于 {time(run.createdAt)}。标签采用会更新记录时间，内容的发布时间以具体证据为准。</p>
        <p className="text-xs text-slate-700">本次条件：{run.criteria.join('；')}</p>
        <p className="rounded-md bg-amber-50 p-3 text-xs text-amber-900">“待核实”表示证据不足。结论仅覆盖本次条件与已读笔记，标签和项目候选均需人工确认。{run.items?.some(item => item.status === 'error' || item.status === 'cancelled' || item.eligibleSuggestedTags?.some(tag => !item.acceptedTags.includes(tag))) && tagDictionaryGuidance}</p>
        {run.items?.some(i => ['error', 'cancelled'].includes(i.status)) && <div className="grid gap-2 rounded-md border p-3 text-xs text-slate-700"><label className="flex items-start gap-2"><input type="checkbox" checked={retryConsent} onChange={e => setRetryConsent(e.target.checked)} /><span>确认重试「{run.name}」的失败／取消项：使用上方本次条件及此任务原名单，将这些达人的公开内容／人工补充内容发送给已配置的 AI。</span></label>{!ready && <div className="flex flex-wrap items-center gap-2"><span>请先配置并启用 AI 服务。</span><Button size="sm" variant="outline" onClick={configure}>保存任务并配置 AI</Button></div>}</div>}
        <div className="flex flex-wrap gap-2" aria-label="分析结果分组">{(Object.keys(groupNames) as (AnalysisGroup | 'all')[]).map(group => <Button key={group} size="sm" variant={resultFilter === group ? 'secondary' : 'outline'} aria-pressed={resultFilter === group} onClick={() => setResultFilter(group)}>{groupNames[group]} · {group === 'all' ? run.items?.length ?? 0 : run.items?.filter(item => analysisGroup(item, run.criteria.length) === group).length ?? 0}</Button>)}</div>
        <div className="grid gap-3 rounded-md border bg-blue-50/40 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2"><strong className="text-sm">3. 人工确认候选名单 · 已选 {shortlist.length} 位</strong><button className="text-xs text-primary" onClick={() => setShortlist([])}>清空选择</button></div>
          <p className="text-xs text-slate-700">逐位勾选下方结果卡片。切换分组保留选择；待核实或失败项不会自动进入名单。</p>
          {!!shortlist.length && <div className="flex max-h-28 flex-wrap gap-2 overflow-y-auto">{shortlist.map(id => { const item = run.items?.find(row => row.creatorId === id); return <button className="rounded border bg-white px-2 py-1 text-xs" key={id} title="从候选名单移除" onClick={() => setShortlist(old => old.filter(v => v !== id))}>{item?.creatorName ?? names[id] ?? '达人'} · {item ? groupNames[analysisGroup(item, run.criteria.length)] : '待核实'} ×</button>; })}</div>}
          <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={!shortlist.length} onClick={() => navigate(`/resources?state=${encodeURIComponent(JSON.stringify({ query: { dataset: 'creators', creatorIds: shortlist }, columns: [] }))}${candidateProjectId ? `&projectId=${encodeURIComponent(candidateProjectId)}` : ''}`)}>在资源表格查看已选名单</Button>{candidateProjectId && <Button size="sm" variant="ghost" asChild><Link to={`/projects/${encodeURIComponent(candidateProjectId)}`}>查看关联项目</Link></Button>}</div>
          <Field label="接收候选的项目"><Select disabled={!!run.projectId || !!busy} value={candidateProjectId} onChange={e => changeParams({ projectId: e.target.value })}><option value="">请选择项目</option>{projects.map(p => <option key={p.id} value={p.id} disabled={p.status === 'archived'}>{p.name}{p.status === 'archived' ? '（已归档）' : ''}</option>)}</Select></Field>
          {run.projectId && <p className="text-xs text-slate-700">沿用本次分析任务的关联项目。更换项目请先按这些条件创建新的分析任务。</p>}
          <label className="flex items-start gap-2 text-xs text-slate-700"><input type="checkbox" className="mt-0.5" checked={candidateConsent} disabled={!shortlist.length || !candidateProjectId} onChange={e => setCandidateConsent(e.target.checked)} /><span>我已核对所选 {shortlist.length} 位及其符合／待核实状态，确认加入「{candidateProject?.name ?? '所选项目'}」的候选名单。</span></label>
          <ErrorNotice error={candidateError} />
          <Button size="sm" disabled={!!busy || !shortlist.length || !candidateProjectId || !candidateConsent || candidateProject?.status === 'archived'} onClick={addCandidates}>{busy === 'candidates' ? '正在加入…' : `确认加入项目候选（${shortlist.length} 位）`}</Button>
        </div>
      </>}
      </div>
    </section>
    {run && !visibleResults.length && <p className={`${panel} text-center text-sm text-muted-foreground`}>当前分组暂无结果。</p>}
    {visibleResults.map(item => <AnalysisCard key={item.id} item={item} group={analysisGroup(item, run!.criteria.length)} selected={shortlist.includes(item.creatorId)} onSelect={checked => setShortlist(old => checked ? [...new Set([...old, item.creatorId])] : old.filter(id => id !== item.creatorId))} onEvidence={openEvidence} onUpdated={updated => cache.setQueryData<AiAnalysisRun>(['analysis-run',updated.runId],old => old ? { ...old, items: old.items?.map(i => i.id === updated.id ? updated : i) } : old)} />)}
    </div>
    </div>}
    </fieldset>
    <Dialog open={!!evidenceCreator} onOpenChange={open => { if (!open) closeEvidence(); }}><DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl"><DialogTitle>补充笔记 · {names[evidenceCreator] ?? run?.items?.find(i => i.creatorId === evidenceCreator)?.creatorName ?? '已选达人'}</DialogTitle><DialogDescription>粘贴你已查看的公开笔记正文或视频文字稿，保留真实来源和日期。补充内容先保存在本地；再次分析会结合可读取的公开内容与已收录证据，具体来源和限制以本次结果为准。</DialogDescription><ErrorNotice error={evidenceError} /><form className="grid gap-3" onSubmit={e => { e.preventDefault(); void saveEvidence(); }}><Field label="笔记标题 *"><Input required disabled={busy === 'evidence'} value={noteTitle} onChange={e => setNoteTitle(e.target.value)} maxLength={300} /></Field><div className="grid gap-3 sm:grid-cols-2"><Field label="笔记链接"><Input disabled={busy === 'evidence'} type="url" placeholder="https://www.xiaohongshu.com/…" value={noteUrl} onChange={e => setNoteUrl(e.target.value)} /></Field><Field label="发布日期（未知留空）"><Input disabled={busy === 'evidence'} type="date" value={noteDate} onChange={e => setNoteDate(e.target.value)} /></Field></div><Field label="正文 / 视频文字稿 *"><Textarea required disabled={busy === 'evidence'} rows={5} maxLength={20000} value={noteText} onChange={e => setNoteText(e.target.value)} placeholder="粘贴可核实的内容，请勿填写商务联系方式或私密沟通。" /></Field><div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={busy === 'evidence'} onClick={closeEvidence}>关闭</Button><Button type="submit" disabled={!!busy || !noteTitle.trim() || !noteText.trim()}>{busy === 'evidence' ? '正在保存…' : '保存笔记到本地'}</Button></div></form><details><summary className="cursor-pointer text-sm">已收录的内容（{evidence.length}）</summary><div className="mt-3">{evidenceLoading ? <p className="text-xs">正在读取…</p> : <EvidenceList items={evidence} />}</div></details></DialogContent></Dialog>
  </div>;
}
