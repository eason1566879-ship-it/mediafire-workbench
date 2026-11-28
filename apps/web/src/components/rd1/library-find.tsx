import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {useQuery} from '@tanstack/react-query';
import {Maximize2} from 'lucide-react';
import {fetchModelProfiles} from '@/lib/api/model-profiles';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { rd1 } from '@/lib/rd1-api';
import { ApiError } from '@/lib/api/client';
import type { AiChatMessage, AiConversation, AiWorkspaceStatus } from '../../../../server/src/domain/ai-workspace-contracts';
import type { LibraryColumn, LibraryQuery } from '../../../../server/src/domain/library-contracts';
import type { AiWorkspaceDraft, UiDraft } from '../../../../server/src/domain/ui-draft-contracts';
import { DraftWriter, emptyWorkspaceDraft, type DraftSaveState } from './ai-workspace-draft';
import { FinderRequestGate, applyFinderReply, assertFinderScope, finderQueryKey, finderReturnUrl, reviewDraft, restoreFinderDraft, loadFinderDraft, startFinderConversation, finderReviewSource, type FinderSource } from './library-find-state';
import { ErrorNotice, Select } from './resource-detail';
import { useNavigationSave } from './projects-page';
import { resourceTaskReturn } from './task-return';
import {answerText,appliesToTable,hasResultPlan} from './finder-replies';

type Props = { query: LibraryQuery; params: URLSearchParams; selected: string[]; projectId: string; manualDirty: boolean; contextKey: string; columns: LibraryColumn[]; sheets: {sheetId:string;title:string}[]; onScope:(query:LibraryQuery)=>void; onApply: (query: LibraryQuery, conversationId: string, messageId: string) => void; onContext: (conversationId: string, messageId: string) => void; onPrepareTagging:(ids:string[])=>void };
export type LibraryFindHandle = { focusQuestion: () => void; reviewSelected: () => Promise<void>; openReviewHistory: () => Promise<void>; finishDraft: () => Promise<boolean> };
const names: Record<string, string> = { creators: '全部达人', suppliers: '供应商', cooperation: '合作记录', submission: '提报记录', case: '优质案例', review: '红黑榜', source: '已停用的历史来源', feishu: '飞书原表' };
const ops: Record<string, string> = { contains: '包含', eq: '等于', neq: '不等于', gt: '大于', gte: '大于等于', lt: '小于', lte: '小于等于', empty: '未填写', not_empty: '已填写' };
export function FinderMessage({item,active,disabled,applied,columns,onTag,onOpen}:{
  item:AiChatMessage;active:boolean;disabled:boolean;applied?:LibraryQuery;columns:LibraryColumn[];onTag:()=>void;onOpen:()=>void;
}) {
  const canAct=active && hasResultPlan(item);
  return <article className={item.role==='user'?'ml-8 max-w-[85%] justify-self-end rounded-2xl bg-slate-100 px-4 py-3 text-sm':'mr-8 max-w-[95%] text-sm'}>
    <p className={`whitespace-pre-wrap break-words ${item.error?'text-red-700':''}`}>{answerText(item)}</p>
    {canAct&&item.plan.action==='prepare_tagging'&&<Button size="sm" className="mt-2" disabled={disabled} onClick={onTag}>准备打标</Button>}
    {canAct&&item.plan.taggingScope&&!item.plan.action&&!!item.result?.total&&<Button size="sm" variant="outline" className="mt-2" onClick={onOpen}>展开工作台核对名单</Button>}
    {item.role==='assistant'&&!item.error&&(item.plan||item.model||item.usage||item.modelCalls===0)&&<details className="mt-1 text-xs text-muted-foreground">
      <summary className="w-fit cursor-pointer">{hasResultPlan(item)&&item.plan.unresolved.length?'查询详情 · 有待核实条件':'回复详情'}</summary>
      <div className="mt-1 grid gap-1">
        {hasResultPlan(item)&&!item.plan.taggingScope&&item.plan.explanation!==item.text&&<p>{item.plan.explanation}</p>}
        {item.replyKind==='clarification'&&!!item.result?.total&&<p>参考查询匹配了 {item.result.total.toLocaleString('zh-CN')} 条记录。</p>}
        {applied && appliesToTable(item)&&<ul className="list-inside list-disc">
          {applied.q&&<li>包含「{applied.q}」</li>}
          {applied.filters?.map((filter,i)=><li key={i}>{columns.find(c=>c.key===filter.field)?.label??filter.field} {ops[filter.op]} {filter.value??''}</li>)}
        </ul>}
        {hasResultPlan(item)&&item.plan.unresolved.map((condition,i)=><p key={i}>{condition}</p>)}
        {item.modelCalls===0 ? <p>本轮通过本机查询完成。</p> : (item.model||item.usage)&&<p>{item.model}{item.modelCalls&&item.modelCalls>1?' · '+item.modelCalls+' 次模型调用合计':''} · {item.usage?'输入 '+item.usage.inputTokens+' / 输出 '+item.usage.outputTokens+' tokens':'服务商未返回用量'}</p>}
      </div></details>}
  </article>;
}
function sourceFor(conversation: AiConversation | undefined, message: AiChatMessage | undefined): FinderSource {
  const messages = conversation?.messages ?? [], index = message ? messages.findIndex(item => item.id === message.id) : -1;
  return { question: index >= 0 ? messages.slice(0, index).reverse().find(item => item.role === 'user')?.text ?? '' : '', unresolved: message?.plan?.unresolved ?? [], messageId: message?.id ?? '' };
}

export const LibraryFind = forwardRef<LibraryFindHandle, Props>(function LibraryFind(props, ref) {
  const navigate = useNavigate(), latest = useRef(props); latest.current = props;
  const [draft, setDraft] = useState(emptyWorkspaceDraft), draftRef = useRef(draft);
  const editedDraft = useRef(draft);
  const [loaded, setLoaded] = useState(false), [loadError, setLoadError] = useState(''), [loadAttempt, setLoadAttempt] = useState(0);
  const [saveState, setSaveState] = useState<DraftSaveState>({ status: 'saved', error: '', updatedAt: null });
  const writerRef = useRef<DraftWriter | null>(null);
  if (!writerRef.current) writerRef.current = new DraftWriter(input => rd1<UiDraft>('/ui-drafts/ai-workspace', input, 'PUT'), setSaveState);
  const writer = writerRef.current;
  const [status, setStatus] = useState<AiWorkspaceStatus>(), [statusError, setStatusError] = useState(''), [statusTick, setStatusTick] = useState(0);
  const [conversation, setConversation] = useState<AiConversation>(), [conversations, setConversations] = useState<AiConversation[]>([]), [reading, setReading] = useState(false);
  const [messageId, setMessageId] = useState(props.params.get('findMessage') ?? '');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const questionRef = useRef<HTMLTextAreaElement>(null), feedbackRef = useRef<HTMLDivElement>(null), messagesRef = useRef<HTMLDivElement>(null);
  const gate = useRef(new FinderRequestGate()), readVersion = useRef(0), replaceSaved = useRef(false);
  gate.current.observe(props.contextKey);
  const createKey = useRef(crypto.randomUUID()), pending = useRef<{ payload: string; key: string } | undefined>(undefined);
  const allMessages = conversation?.messages ?? [];
  const awaitingReply = allMessages.at(-1)?.role === 'user';
  const lastReply=[...allMessages].reverse().find(item=>item.role==='assistant');
  const activeMessageId=lastReply?.replyKind==='clarification'?lastReply.id:messageId;
  const answer = activeMessageId ? allMessages.find(item => item.id === activeMessageId) : lastReply;
  const currentAnswer = !!activeMessageId && answer?.id===lastReply?.id && appliesToTable(answer) && finderQueryKey(answer.plan.query)===finderQueryKey(props.query) && !props.manualDirty;
  const profiles=useQuery({queryKey:['ai-model-profiles'],queryFn:fetchModelProfiles,staleTime:0});
  const [chosenProfile,setChosenProfile]=useState('');
  const profileChoice=chosenProfile||conversation?.profileId||profiles.data?.defaultId;
  const selectedProfile=profiles.data?.profiles.find(p=>p.id===profileChoice);
  const ready = selectedProfile ? selectedProfile.enabled && selectedProfile.hasKey : !profileChoice && !profiles.error && !!status?.enabled && !!status.configured;
  const scopeValue=props.query.dataset==='feishu'?'sheet/'+(props.query.feishuSheetId??''):props.query.dataset;
  async function changeScope(value:string) {
    if(!(await finishDraft()))return;
    const next:LibraryQuery=value.startsWith('sheet/')?{dataset:'feishu',feishuSheetId:value.slice(6)}:{dataset:value as LibraryQuery['dataset']};
    latest.current.onScope({...next,page:1,pageSize:30});
    setNotice('');
  }
  async function openDesk(){
    if(!(await finishDraft()))return;
    const params=new URLSearchParams({query:JSON.stringify(props.query)});
    if(draftRef.current.conversationId)params.set('conversation',draftRef.current.conversationId);
    if(conversation?.projectId||props.projectId)params.set('projectId',conversation?.projectId||props.projectId);
    navigate('/assistant?'+params,{state:{finderDraft:draftRef.current.chatText,profileId:selectedProfile?.id??'',returnTo:currentFinderUrl()}});
  }
  useEffect(() => { const list = messagesRef.current; if (list) list.scrollTop = list.scrollHeight; }, [conversation?.id, allMessages.length]);
  function present(next: AiWorkspaceDraft) {
    draftRef.current = next;
    setDraft(next);
  }
  function update(changes: Partial<AiWorkspaceDraft>) {
    const next = { ...draftRef.current, ...changes };
    editedDraft.current = next;
    writer.update(next);
    present(next);
  }
  function report(message: string) { setError(message); }
  useEffect(() => { if (error) { feedbackRef.current?.focus(); feedbackRef.current?.scrollIntoView({ block: 'nearest' }); } }, [error]);
  useEffect(() => {
    let active = true; setLoadError('');
    rd1<UiDraft>('/ui-drafts/ai-workspace').then(stored => {
      if (!active) return;
      const incoming = latest.current.params.get('findConversation'), replacing = replaceSaved.current;
      const {saved,visible} = loadFinderDraft(stored, !replacing && incoming ? incoming : undefined, writer);
      replaceSaved.current = false; editedDraft.current = saved; present(visible); setLoaded(true);
      if (replacing) { setMessageId(''); latest.current.onContext(visible.conversationId, ''); }
    }).catch(e => { if (active) setLoadError(e.message); });
    return () => { active = false; };
  }, [loadAttempt]);
  useEffect(() => {
    if (!loaded || !writer.dirty || saveState.status === 'error') return;
    const timer = window.setTimeout(() => { void writer.flush().catch(() => {}); }, 450); return () => window.clearTimeout(timer);
  }, [draft, loaded, saveState.status]);
  useNavigationSave(loaded && writer.dirty, () => writer.flush(), e => report(`问题尚未保存，已留在当前页。${e.message}`));
  useEffect(() => { let active = true; rd1<AiWorkspaceStatus>('/ai-workspace/status').then(value => { if (active) { setStatus(value); setStatusError(''); } }).catch(e => { if (active) setStatusError(e.message); }); return () => { active = false; }; }, [statusTick]);
  useEffect(() => { let active = true; rd1<AiConversation[]>('/ai-workspace/conversations').then(value => { if (active) setConversations(value); }).catch(() => {}); return () => { active = false; }; }, [draft.conversationId, busy]);
  useEffect(() => {
    const version = ++readVersion.current; setConversation(undefined);
    if (!loaded || !draft.conversationId) { setReading(false); return; }
    setReading(true);
    let timer:number|undefined;
    const read=async()=>{
      try{
        const value=await rd1<AiConversation>(`/ai-workspace/conversations/${encodeURIComponent(draft.conversationId)}`);
        if(version!==readVersion.current)return;
        setConversation(value);setReading(false);
        if(value.messages?.at(-1)?.role==='user')timer=window.setTimeout(read,2000);
      }catch(error){
        if(version!==readVersion.current)return;
        if(error instanceof ApiError && error.status===404){
          const saved=editedDraft.current;
          const expired=saved.conversationId===draft.conversationId;
          if(expired)update({conversationId:''});
          else present(saved);
          setReading(false);setMessageId('');setError('');
          setNotice('这段对话已删除，可以继续提问。');
          latest.current.onContext(expired?'':saved.conversationId,'');
          return;
        }
        if(error instanceof ApiError&&error.status>=400&&error.status<500){
          setReading(false);report(error.message);return;
        }
        setReading(true);
        timer=window.setTimeout(read,4500);
      }
    };
    void read();
    return ()=>{window.clearTimeout(timer);readVersion.current++;};
  }, [loaded, draft.conversationId]);
  useEffect(() => () => { gate.current.invalidate(); readVersion.current++; }, []);
  const incomingConversation = props.params.get('findConversation') ?? '', incomingMessage = props.params.get('findMessage') ?? '';
  useEffect(() => {
    if (!loaded || busy) return;
    const next = restoreFinderDraft(editedDraft.current, incomingConversation || undefined);
    if (next.conversationId !== draftRef.current.conversationId) { gate.current.invalidate(); present(next); }
    setMessageId(incomingMessage);
  }, [incomingConversation, incomingMessage, loaded]);

  async function configure() {
    if (latest.current.manualDirty) { report('请先应用已修改的手动条件，再保存问题并前往配置。'); return; }
    try {
      await writer.flush();
      navigate(`/settings?tab=ai&returnTo=${encodeURIComponent(currentFinderUrl())}`);
    }
    catch (e) { report(`问题尚未保存，已留在当前页。${(e as Error).message}`); }
  }
  function currentFinderUrl() {
    const p = latest.current;
    return resourceTaskReturn(finderReturnUrl(p.params, p.selected, draftRef.current.conversationId, activeMessageId), true);
  }
  async function openReviewHistory() {
    if (!loaded) { report('正在读取找人草稿，请稍后打开记录。'); return; }
    const token = gate.current.begin();
    try {
      await writer.flush();
      if (!gate.current.accepts(token)) return;
      const target = new URLSearchParams({history:'1', returnTo:currentFinderUrl()});
      if (latest.current.projectId) target.set('projectId',latest.current.projectId);
      navigate('/resources/content-review?' + target);
    } catch (e) { report(`问题尚未保存：${(e as Error).message}`); }
  }
  async function send() {
    const text = draftRef.current.chatText.trim();
    if (!loaded || busy || reading || awaitingReply || !ready || props.manualDirty || !text || text.length > 8000) return;
    setBusy(true); setError(''); setNotice('');
    const token = gate.current.begin(), context = structuredClone(props.query);
    try {
      await writer.flush(); if (!gate.current.accepts(token)) { setNotice('条件已改变，请按当前条件重新提问。'); return; }
      const id = draftRef.current.conversationId || await startFinderConversation(gate.current,token,async()=>{
        const created=await rd1<AiConversation>('/ai-workspace/conversations',{title:text.slice(0,60),idempotencyKey:createKey.current});
        createKey.current=crypto.randomUUID();
        return created.id;
      }, async conversationId=>{update({conversationId});await writer.flush();});
      if (!id) return;
      if (!gate.current.accepts(token)) { setNotice('条件已改变，请按当前条件重新提问。'); return; }
      const profileId=selectedProfile?.id;
      const messageProject=conversation?.projectId || (!allMessages.length ? props.projectId || undefined : undefined);
      const selectedCreatorIds=props.selected;
      const payload = JSON.stringify([id, text, context,profileId,messageProject,selectedCreatorIds]);
      if (pending.current?.payload !== payload) pending.current = { payload, key: crypto.randomUUID() };
      const result = await rd1<AiConversation>(`/ai-workspace/conversations/${encodeURIComponent(id)}/messages`, { text, consent: true, businessEnabled:true, idempotencyKey: pending.current.key, queryContext: context,profileId,lockDataset:true, projectId:messageProject,selectedCreatorIds });
      pending.current = undefined;
      if (!gate.current.accepts(token)) { setNotice('等待期间条件已改变，回复已保存在对话中，当前表格保持原条件。可重新提问。'); return; }
      readVersion.current++; setReading(false); setConversation(result);
      const reply = [...(result.messages ?? [])].reverse().find(item => item.role === 'assistant');
      if (reply?.error) throw new Error(reply.error);
      if (!reply) throw new Error('还没有收到回复，请重新打开对话查看。');
      if (!appliesToTable(reply)) {
        if(hasResultPlan(reply))assertFinderScope(context,reply.plan.query,true);
        update({chatText:''});
        setMessageId(reply.id);
        latest.current.onContext(id, reply.id);
        return;
      }
      const outcome = await applyFinderReply(gate.current, token, context, reply.plan, () => writer.flush(), query => { setMessageId(reply.id); latest.current.onApply(query, id, reply.id); });
      if (outcome === 'stale') { setNotice('条件已改变，本次回复未应用到表格。请重新提问。'); return; }
      update({ chatText: '' });
      setNotice('');
    } catch (e) { if (gate.current.accepts(token)) report((e as Error).message); }
    finally { setBusy(false); }
  }
  async function reviewSelected() {
    if (!loaded || busy || reading) { report('请等待问题草稿、对话读取或本次提问结束后，再进入内容复核。'); return; }
    if (latest.current.manualDirty) { report('请先应用已修改的手动条件，再带入当前名单复核。'); return; }
    setError(''); setBusy(true); const token = gate.current.begin();
    try {
      const p = latest.current, source = finderReviewSource(currentAnswer, sourceFor(conversation, answer), draftRef.current.chatText);
      const next = reviewDraft(draftRef.current, p.selected, p.projectId, source);
      update(next); await writer.flush();
      if (!gate.current.accepts(token)) { setNotice('等待保存时条件或名单已变化，已留在当前表格。请核对名单后重新进入复核。'); return; }
      const target = new URLSearchParams({ creatorIds: next.creatorIds.join(','), projectId: p.projectId, returnTo: resourceTaskReturn(finderReturnUrl(p.params, p.selected, next.conversationId, source.messageId), true) });
      navigate(`/resources/content-review?${target}`);
    } catch (e) { report((e as Error).message); } finally { setBusy(false); }
  }
  async function finishDraft() {
    gate.current.invalidate();
    try {
      await writer.flush();
      return true;
    } catch (e) {
      report(`问题尚未保存：${(e as Error).message}`);
      return false;
    }
  }
  useImperativeHandle(ref, () => ({ focusQuestion: () => { questionRef.current?.focus(); questionRef.current?.scrollIntoView({ block: 'center' }); }, reviewSelected, openReviewHistory, finishDraft }));
  async function newQuestion() {
    if (draftRef.current.chatText.trim() && !window.confirm('放弃当前草稿并开始新对话？')) return;
    gate.current.invalidate(); update({ chatText: '', conversationId: '' }); setConversation(undefined); setMessageId(''); setError(''); setNotice(''); pending.current = undefined;
    try { await writer.flush(); latest.current.onContext('', ''); } catch (e) { report((e as Error).message); }
  }
  async function selectConversation(id: string) {
    setChosenProfile('');
    try { await writer.flush(); gate.current.invalidate(); update(restoreFinderDraft(editedDraft.current, id)); await writer.flush(); setMessageId(''); latest.current.onContext(id, ''); setError(''); setNotice(''); }
    catch (e) { report((e as Error).message); }
  }
  const disabledReason = !loaded || reading ? '正在读取已保存的问题。' : busy || awaitingReply ? '正在理解问题。' : !ready ? '请先配置并启用模型。' : props.manualDirty ? '请先应用已修改的筛选条件。' : !draft.chatText.trim() ? '请输入问题。' : draft.chatText.trim().length > 8000 ? '问题最多 8000 字。' : '';
  async function prepareTags(message:AiChatMessage) {
    const ids=message.plan?.taggingCreatorIds;
    if (!ids?.length || !hasResultPlan(message) || message.id!==lastReply?.id || props.manualDirty) return;
    try {
      assertFinderScope(props.query,message.plan.query,true);
      if (await finishDraft()) latest.current.onPrepareTagging(ids);
    } catch (e) { report((e as Error).message); }
  }
  return <section className="grid gap-3" aria-label="自然语言找人">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {conversations.length > 0 && <Select className="max-w-56 text-xs" aria-label="已保存的找人对话" disabled={!loaded || busy} value={draft.conversationId} onChange={e => void selectConversation(e.target.value)}><option value="">历史对话</option>{conversations.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</Select>}
        {draft.conversationId&&<Button size="sm" variant="ghost" disabled={!loaded || busy} onClick={newQuestion}>新对话</Button>}
      </div>
      <Button size="sm" variant="ghost" disabled={!loaded||busy||props.manualDirty} onClick={()=>void openDesk()}><Maximize2 size={14}/>展开工作台</Button>
    </div>
    <div className="flex flex-wrap gap-2 text-xs text-slate-600" aria-label="本次操作范围">
      <label className="flex flex-wrap items-center gap-2">查找范围<Select className="max-w-56" value={scopeValue} disabled={busy||!loaded||props.manualDirty} onChange={e=>void changeScope(e.target.value)}>
        {Object.entries(names).filter(([key])=>key!=='feishu'&&key!=='source').map(([key,name])=><option key={key} value={key}>{name}</option>)}
        {props.sheets.length>0&&<optgroup label="飞书工作表">{props.sheets.map(s=><option key={s.sheetId} value={'sheet/'+s.sheetId}>{s.title}</option>)}</optgroup>}
        {props.query.dataset==='feishu'&&!props.sheets.some(s=>'sheet/'+s.sheetId===scopeValue)&&<option value={scopeValue}>当前飞书工作表</option>}
      </Select></label>
    </div>
    <ErrorNotice error={loadError} retry={() => setLoadAttempt(value => value + 1)} />
    {allMessages.length>0 && <div ref={messagesRef} className="grid max-h-72 gap-4 overflow-y-auto overscroll-contain py-2" role="log" aria-label="找人对话" aria-live="polite">
      {allMessages.map(item=><FinderMessage key={item.id} item={item} columns={props.columns}
        active={!awaitingReply&&item.id===lastReply?.id&&item.id===activeMessageId} disabled={busy||props.manualDirty}
        applied={currentAnswer&&item.id===activeMessageId?props.query:undefined}
        onTag={()=>void prepareTags(item)} onOpen={()=>void openDesk()}/>)}
    </div>}
    {reading && <p role="status" className="text-xs text-slate-600">正在读取对话…</p>}
    {awaitingReply && !reading && <p role="status" className="text-xs text-slate-600">AI 正在后台处理这个问题，回复会保存在本对话。</p>}
    <div className="rounded-xl border bg-slate-50/50 p-2 focus-within:border-primary focus-within:ring-1 focus-within:ring-primary">
      <Textarea ref={questionRef} className="min-h-16 resize-y border-0 bg-transparent shadow-none focus-visible:ring-0" aria-label="找人要求" disabled={!loaded || busy} maxLength={10000} rows={2} value={draft.chatText} onChange={e => update({ chatText: e.target.value })} onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} placeholder={lastReply?.replyKind==='clarification'?'回答上面的问题…':allMessages.length?'继续追问，或换个问题…':'问这张表里的达人、记录或统计…'} />
      <div className="flex flex-wrap items-center justify-between gap-2 px-2 pb-1">
        {!!profiles.data?.profiles.length&&<select aria-label="本次使用的模型" className="max-w-40 rounded-md border bg-background px-1.5 py-1 text-xs" value={selectedProfile?.id??''} disabled={busy} onChange={e=>setChosenProfile(e.target.value)}>{profiles.data.profiles.map(p=><option key={p.id} value={p.id} disabled={!p.enabled||!p.hasKey}>{p.label}</option>)}</select>}
        <Button size="sm" disabled={!!disabledReason} title={disabledReason || '发送（Ctrl + Enter）'} onClick={() => void send()}>{busy ? '查找中…' : '发送 ↑'}</Button>
      </div>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
      {(!loaded||saveState.status==='error')&&<span role="status">{loaded?'保存失败，输入仍保留':'正在载入草稿…'}</span>}
      {!ready && <div className="flex items-center gap-2"><span>{status ? 'AI 未配置或未启用' : '正在检查 AI 配置'}</span><button className="text-primary hover:underline disabled:opacity-50" disabled={!loaded || busy} onClick={() => void configure()}>配置 AI 并返回</button></div>}
    </div>
    {(props.manualDirty || draft.chatText.trim().length > 8000) && <p className="text-xs text-amber-800">{disabledReason}</p>}
    {saveState.status === 'error' && <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => void writer.flush().catch(e => report(e.message))}>重试保存</Button><Button size="sm" variant="outline" onClick={() => { if (window.confirm('载入已保存草稿会替换本页未保存的问题。请先复制需要保留的文字，是否继续？')) { gate.current.invalidate(); replaceSaved.current = true; setLoaded(false); setMessageId(''); setLoadAttempt(value => value + 1); } }}>核对后载入已保存草稿</Button></div>}
    <div ref={feedbackRef} tabIndex={-1} className="rounded-md focus:outline-primary"><ErrorNotice error={error || saveState.error || statusError} /></div>
    {notice && <p role="status" className="text-xs text-slate-600">{notice}</p>}
    <details className="text-xs text-slate-500"><summary className="w-fit cursor-pointer hover:text-slate-700">发送范围与模型设置</summary><div className="mt-2 grid gap-2 rounded-md bg-slate-50 p-3"><p>所选模型接收本次问题、近期对话、字段目录和查询条件。资料行留在本机。系统可能发送匹配数等查询汇总，例如在零匹配时，结合问题与原条件请模型重新判断。</p><div className="flex flex-wrap gap-3"><button className="text-primary hover:underline disabled:opacity-50" disabled={!loaded || busy} onClick={() => void configure()}>配置模型</button><button className="text-primary hover:underline" onClick={() => setStatusTick(value => value + 1)}>刷新配置</button></div></div></details>
  </section>;
});
