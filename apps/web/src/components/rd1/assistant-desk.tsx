import {useEffect, useMemo, useRef, useState} from 'react';
import {useInfiniteQuery, useQuery, useQueryClient} from '@tanstack/react-query';
import {Link, useLocation, useSearchParams} from 'react-router-dom';
import {ArrowDown, ArrowLeft, ArrowUp, ArrowUpRight, ChevronDown, Download, Folder, History, MessageSquare, PanelLeftClose, PanelLeftOpen, Plus, Wrench, SlidersHorizontal, Sparkles, Trash2} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogTitle,DialogDescription,DialogFooter} from '@/components/ui/dialog';
import {fetchModelProfiles} from '@/lib/api/model-profiles';
import {ApiError} from '@/lib/api/client';
import {rd1, requestKey, type ProjectDTO} from '@/lib/rd1-api';
import type {AiChatMessage, AiConversation} from '../../../../server/src/domain/ai-workspace-contracts';
import type {LibraryColumn, LibraryDataset, LibraryQuery} from '../../../../server/src/domain/library-contracts';
import type {FeishuSourceStatus} from './feishu-source';
import {AssistantResults,type DeskChoice} from './assistant-results';
import {operatorNames, readDeskScope, scopeName, scopeNames, scopeRestrictions} from './assistant-scope';
import {finderQueryKey,finderSelection} from './library-find-state';
import {answerText,hasResultPlan,savedReplyScope} from './finder-replies';
import {useDeskDraft,discardDeskDraft,deskDraftFor,type DeskDraft} from './assistant-draft';
import {TaggingDialog} from './tagging-dialog';
import {clearReturnedConversation, deskResourceReturn, returnWithDeskReply} from './assistant-return';
import {Popover,PopoverTrigger,PopoverContent} from '@/components/ui/popover';
import {ChatAnswer} from './chat-answer';
import {AssistantMessageActions,conversationMarkdown} from './assistant-message-actions';
import './assistant-desk.css';
import './assistant-chat-chrome.css';

const hasDisplayResults=(message?:AiChatMessage)=>hasResultPlan(message)||!!message?.discussedCreators?.length;

function Usage({message}:{message:AiChatMessage}) {
  if(message.modelCalls===0)return <div className="ad-usage">本轮通过本机查询完成。</div>;
  const usage=message.usage, windowSize=message.contextWindow;
  const number=(n:number)=>n.toLocaleString('zh-CN');
  const multiple=(message.modelCalls??1)>1;
  const lastInput=message.lastInputTokens ?? (multiple?undefined:usage?.inputTokens);
  return <div className="ad-usage">{message.model && <p>本轮模型　{message.model}</p>}
      {multiple && <p>{message.modelCalls} 次模型调用{usage?'合计':''}</p>}
      <p>{usage ? '输入 '+number(usage.inputTokens)+' tokens · 输出 '+number(usage.outputTokens)+' tokens' : '供应商未返回本轮用量，或这是一条早期记录。'}</p>
      {message.historyMessageCount!==undefined && <p>{multiple?'规划查询时':'本次请求'}带入 {message.historyMessageCount} 条历史消息</p>}
      <p>{windowSize ? '配置的上下文窗口　'+number(windowSize)+' tokens' : '未设置模型上下文窗口'}</p>
      {lastInput!==undefined && !!windowSize && <p>{multiple?'最后一次调用的输入':'本轮输入'}占配置窗口的 {((lastInput/windowSize)*100).toLocaleString('zh-CN',{maximumFractionDigits:1})}%</p>}
    </div>;
}
function Conditions({query,columns=[]}:{query:LibraryQuery; columns?:LibraryColumn[]}) {
  const restrictions=scopeRestrictions(query);
  return <div className="ad-condition-list"><p>{scopeName(query.dataset)}{restrictions.length?' · '+restrictions.join(' · '):''}</p>
    {!!query.filters?.length && <><p>{query.match==='any'?'满足任一条件':'同时满足以下条件'}</p>
      <ul>{query.filters.map((f,i)=><li key={i}>{columns.find(c=>c.key===f.field)?.label ?? f.field.replace(/^original:/,'')} {operatorNames[f.op]} {f.value}</li>)}</ul></>}
  </div>;
}
export {answerText} from './finder-replies';
type RequestAttempt={title?:string;createKey?:string;id?:string;payload?:string;sendKey?:string};
const attempts=new WeakMap<DeskDraft,RequestAttempt>();

export function AssistantDesk() {
  const [params,setParams]=useSearchParams(), cache=useQueryClient();
  const location=useLocation();
  const handoff=location.state as {finderDraft?:unknown;profileId?:unknown;returnTo?:unknown} | null;
  const originalBack=deskResourceReturn(params.get('returnTo')) ?? deskResourceReturn(handoff?.returnTo);
  const id=params.get('conversation') ?? '', originProjectId=params.get('projectId') ?? '';
  const [rail, setRail]=useState(()=>typeof window!=='undefined' && window.innerWidth>880);
  const [selectedModel,setSelectedModel]=useState(()=>typeof handoff?.profileId==='string'?handoff.profileId:'');
  const [error,setError]=useState('');
  const [deleting,setDeleting]=useState<AiConversation|null>(null),[deleteError,setDeleteError]=useState(''),[removing,setRemoving]=useState(false);
  const [creating,setCreating]=useState(false);
  const [exporting,setExporting]=useState(false),[awayFromBottom,setAwayFromBottom]=useState(false);
  const [pick,setPick]=useState<{chat:string;message:string;choices:DeskChoice[]}>();
  const tagNames=useRef<Record<string,string>>({});
  const [opened,setOpened]=useState<string | null>(null);
  const [live,setLive]=useState<{id:string;revision:number}>();
  const composer=useRef<HTMLTextAreaElement>(null), transcript=useRef<HTMLDivElement>(null);
  const alive=useRef(true), revision=useRef(0);
  const origin=useMemo(()=>{
    try {return {query:readDeskScope(params),error:''};}
    catch(e) {return {error:(e as Error).message,query:undefined};}
  },[params]);
  const draftScope=id?'chat:'+id:'new:'+JSON.stringify([originProjectId,origin.error?params.get('query'):origin.query?finderQueryKey(origin.query):'creators']);
  const {draft,state:draftState}=useDeskDraft(draftScope,typeof handoff?.finderDraft==='string'?handoff.finderDraft:'',location.key);
  const text=draftState.text;
  const activityKey=['assistant-desk','sending',draftScope];
  const activity=useQuery({queryKey:activityKey,queryFn:async()=>false,enabled:false,initialData:false});
  const busy=activity.data===true;
  const sendErrorKey=['assistant-desk','send-error',id];
  const sendError=useQuery({queryKey:sendErrorKey,queryFn:async()=>'',enabled:false,initialData:''});
  const history=useQuery({queryKey:['assistant-desk','history'],queryFn:()=>rd1<AiConversation[]>('/ai-workspace/conversations'),retry:false});
  const profiles=useQuery({queryKey:['assistant-desk','models'],queryFn:fetchModelProfiles,retry:false});
  const chats=useInfiniteQuery({
    queryKey:['assistant-desk','chat',id],initialPageParam:'',
    queryFn:({pageParam})=>rd1<AiConversation>('/ai-workspace/conversations/'+encodeURIComponent(id)+(pageParam?'?beforeMessageId='+encodeURIComponent(pageParam):'')),
    getNextPageParam:(p)=>p.hasMoreMessages ? p.messages?.[0]?.id : undefined,
    enabled:!!id,retry:false,
    refetchInterval:q=>busy || q.state.data?.pages[0]?.messages?.at(-1)?.role==='user'?1200:false,
  });
  const messages=useMemo(()=>[...(chats.data?.pages??[])].reverse().flatMap(p=>p.messages??[]),[chats.data]);
  const missingChat=chats.error instanceof ApiError && chats.error.status===404;
  const stored=chats.data?.pages[0];
  const projectId=stored?.projectId ?? (id && (!stored || messages.length) ? '' : originProjectId);
  const project=useQuery({queryKey:['assistant-desk','target',projectId],queryFn:()=>rd1<ProjectDTO>('/projects/'+encodeURIComponent(projectId)),enabled:!!projectId,retry:false});
  const readonlyProject=stored?.projectStatus==='archived' || stored?.projectStatus==='unavailable' || project.data?.status==='archived';
  const recent=[...messages].reverse();
  const latest=recent.find(m=>m.role==='assistant');
  const lastUser=recent.find(m=>m.role==='user');
  const taggingEnabled=params.has('tagTool')?params.get('tagTool')==='1':lastUser?.taggingEnabled===true;
  const finderEntry=!!origin.query && (!id || !!originalBack || params.has('manualScope')) || !!handoff?.finderDraft&&!id;
  const businessEnabled=params.has('dataTool')?params.get('dataTool')==='1':(lastUser?.businessEnabled ?? finderEntry);
  const toolsActive=taggingEnabled || businessEnabled;
  const resultId=opened ?? (messages.at(-1)?.role==='assistant'&&hasDisplayResults(latest)&&taggingEnabled?latest?.id:undefined);
  const owned=!!id && params.get('scopeOwner')===id;
  const scopeMessage=recent.find(m=>savedReplyScope(m)!==undefined);
  const continuation=scopeMessage && savedReplyScope(scopeMessage);
  const lastScope=recent.find(m=>m.role==='user'&&m.searchScope!==undefined);
  const savedBoundary=lastScope?lastScope.searchScope:continuation&&(continuation.creatorIds!==undefined||continuation.creatorId||continuation.feishuSheetId||continuation.feishuRowKey)?continuation:undefined;
  const legacyDefault=owned&&origin.query?.dataset==='creators'&&!scopeRestrictions(origin.query).length&&!params.has('manualScope')&&!originalBack;
  const bound=params.get('scopeMode')==='auto'&&!origin.query?undefined:legacyDefault?savedBoundary:origin.query??savedBoundary;
  const automatic=!bound;
  const context:LibraryQuery=bound??{dataset:'creators'};
  const back=missingChat?clearReturnedConversation(originalBack,id):owned && originalBack && latest ? returnWithDeskReply(originalBack,id,latest) : originalBack;
  const sheets=useQuery({queryKey:['assistant-desk','sheets'],queryFn:()=>rd1<FeishuSourceStatus>('/feishu'),enabled:businessEnabled&&context.dataset==='feishu',retry:false});
  const sheetList=sheets.data?.sheets ?? [];
  const chosenSheet=context.feishuSheetId ?? sheets.data?.defaultSheetId ?? sheetList[0]?.sheetId;
  const sheet=sheetList.find(s=>s.sheetId===chosenSheet);
  const restrictions=scopeRestrictions(context);
  const activeId=selectedModel || stored?.profileId || profiles.data?.defaultId || '';
  const model=profiles.data?.profiles.find(p=>p.id===activeId);
  const available=!!model?.enabled && !!model.hasKey;
  const pendingReply=messages.at(-1)?.role==='user';
  const lastMessage=messages.at(-1)?.id;
  const needEarlierScope=businessEnabled&&!!id && !origin.query && !lastScope && !continuation && !!chats.hasNextPage;
  const readBlocked=!!id && (!chats.data || !!chats.error || pendingReply || needEarlierScope);
  useEffect(()=>{
    if(needEarlierScope && !chats.isFetching && !chats.error)void chats.fetchNextPage();
  },[needEarlierScope,chats.isFetching,chats.error,chats.fetchNextPage]);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;revision.current++;};},[]);
  useEffect(()=>{
    const media=window.matchMedia('(max-width:880px)');
    const closeOnMobile=()=>{if(media.matches)setRail(false);};
    closeOnMobile();media.addEventListener('change',closeOnMobile);
    return ()=>media.removeEventListener('change',closeOnMobile);
  },[]);
  const routeKey=id+'|'+draftScope;
  useEffect(()=>{
    revision.current++;setOpened(null);setLive(undefined);setPick(undefined);setError('');
    setSelectedModel(typeof handoff?.profileId==='string'?handoff.profileId:'');
  },[routeKey]);
  useEffect(()=>{const area=transcript.current;if(area && lastMessage)area.scrollTop=area.scrollHeight;},[id,lastMessage]);
  useEffect(()=>{setOpened(null);setPick(undefined);setLive(undefined);},[id,latest?.id]);

  function deskParams() {
    const next=new URLSearchParams(params);
    if(back)next.set('returnTo',back);else next.delete('returnTo');
    return next;
  }
  function replaceScope(next:URLSearchParams, query?:LibraryQuery) {
    for(const k of ['query','queryContext','dataset','feishuSheetId','scopeOwner','manualScope','scopeMode'])next.delete(k);
    if(query) next.set('query',JSON.stringify(query));
  }
  function removeTagParams(next:URLSearchParams) {
    for(const k of ['tagging','tagMode','tagRun','tagScope','tagAccounts','historyReturn','selectedCreators'])next.delete(k);
  }
  function openTagging(list:DeskChoice[]) {
    if(!taggingEnabled || !list.length || list.length>100)return;
    const next=deskParams();removeTagParams(next);
    next.set('tagging','1');next.set('selectedCreators',JSON.stringify(list.map(c=>c.id)));
    tagNames.current=Object.fromEntries(list.filter(c=>c.name).map(c=>[c.id,c.name]));
    setParams(next);
  }
  function chooseConversation(nextId:string) {
    if(nextId===id && id)return;
    const next=deskParams();removeTagParams(next);next.delete('tagTool');next.delete('dataTool');
    if(nextId) {
      if((origin.error || origin.query && params.get('scopeOwner')!==id && (restrictions.length>0 || context.dataset!=='creators')) &&
         !window.confirm('打开这段历史对话并使用它原来的查找范围？'))return;
      next.set('conversation',nextId); replaceScope(next);
    }else {
      next.delete('conversation');
      if(params.has('scopeOwner'))replaceScope(next);
    }
    setParams(next);
    if(window.innerWidth<=880)setRail(false);
    composer.current?.focus();
  }
  async function newConversation() {
    if(creating)return;
    setCreating(true);const generation=revision.current;
    try{
      const created=await rd1<AiConversation>('/ai-workspace/conversations',{title:'新对话',idempotencyKey:requestKey()});
      void cache.invalidateQueries({queryKey:['assistant-desk','history']});
      if(!alive.current || revision.current!==generation)return;
      const next=deskParams();removeTagParams(next);next.delete('dataTool');next.delete('tagTool');next.set('conversation',created.id);
      if(owned)replaceScope(next);
      setParams(next);if(window.innerWidth<=880)setRail(false);
    }catch(e){if(alive.current && revision.current===generation)setError((e as Error).message);}
    finally{if(alive.current)setCreating(false);}
  }
  async function deleteConversation() {
    if(!deleting || removing)return;
    const target=deleting.id,generation=revision.current;setRemoving(true);setDeleteError('');
    try{
      await rd1('/ai-workspace/conversations/'+encodeURIComponent(target),undefined,'DELETE');
      cache.setQueryData(['assistant-desk','deleted',target],true);
      discardDeskDraft(cache,target);
      cache.setQueryData<AiConversation[]>(['assistant-desk','history'],old=>old?.filter(c=>c.id!==target));
      for(const key of ['chat','snapshot','results'])cache.removeQueries({queryKey:['assistant-desk',key,target]});
      const next=deskParams();let updateRoute=false;
      if(target===id){
        removeTagParams(next);next.delete('dataTool');next.delete('tagTool');next.delete('conversation');if(owned)replaceScope(next);updateRoute=true;
      }
      const returnTo=next.get('returnTo'),cleanReturn=clearReturnedConversation(returnTo,target);
      if(cleanReturn && cleanReturn!==returnTo){next.set('returnTo',cleanReturn);updateRoute=true;}
      if(alive.current && revision.current===generation && updateRoute)setParams(next,{replace:true});
      void cache.invalidateQueries({queryKey:['assistant-desk','history']});setDeleting(null);
    }catch(e){setDeleteError((e as Error).message);}
    finally{setRemoving(false);}
  }
  function changeScope(nextQuery?:LibraryQuery) {
    if(!nextQuery){
      const next=deskParams();replaceScope(next);next.set('scopeMode','auto');setParams(next);return;
    }
    if(!origin.error && bound && nextQuery && finderQueryKey(bound)===finderQueryKey(nextQuery))return;
    if((id || restrictions.length>0 || context.feishuSheetId || origin.error) &&
      !window.confirm('从新选择的范围开始对话？已有对话和查询条件可在历史中查看。'))return;
    const next=deskParams();next.delete('conversation');replaceScope(next,nextQuery);if(nextQuery)next.set('manualScope','1');
    setParams(next,{state:{finderDraft:text,profileId:activeId}});
  }
  async function exportConversation() {
    if(exporting||!id)return;
    setExporting(true);setError('');const generation=revision.current;
    try {
      const conversation=await rd1<AiConversation>('/ai-workspace/conversations/'+encodeURIComponent(id));
      let page=conversation;const exported=[...(page.messages??[])],seen=new Set<string>();
      while(page.hasMoreMessages){
        const before=page.messages?.[0]?.id;
        if(!before||seen.has(before))throw new Error('历史消息读取不完整，请重试导出。');
        seen.add(before);
        page=await rd1<AiConversation>('/ai-workspace/conversations/'+encodeURIComponent(id)+'?beforeMessageId='+encodeURIComponent(before));
        exported.unshift(...(page.messages??[]));
      }
      const content=conversationMarkdown({...conversation,messages:exported});
      const url=URL.createObjectURL(new Blob([content],{type:'text/markdown;charset=utf-8'}));
      const link=document.createElement('a');link.href=url;link.download=(conversation.title.replace(/[\\/:*?"<>|]/g,'_').slice(0,80)||'对话')+'.md';
      document.body.append(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
    }catch(e){if(alive.current&&generation===revision.current)setError((e as Error).message);}
    finally{if(alive.current)setExporting(false);}
  }
  async function send(retryQuestion?:string,retryOf?:string) {
    const question=(retryQuestion??text).trim();
    if(cache.getQueryData(activityKey) || readBlocked || !available || !question || question.length>8000 || (businessEnabled && (origin.error || (context.dataset==='feishu' && !sheet))))return;
    cache.setQueryData(activityKey,true);cache.setQueryData(sendErrorKey,'');setError('');
    const generation=revision.current;
    const current=()=>alive.current && revision.current===generation;
    const scope=!toolsActive||automatic?undefined:context.dataset==='feishu'?{...context,feishuSheetId:chosenSheet}:context;
    const selectedCreatorIds=taggingEnabled && pick?.chat===id && pick.message===resultId ? pick.choices.map(c=>c.id) : [];
    const next=deskParams();removeTagParams(next);
    const attempt=attempts.get(draft) ?? {};attempts.set(draft,attempt);
    const previousUserIds=new Set(messages.filter(m=>m.role==='user').map(m=>m.id));
    if(retryQuestion===undefined){draft.edit('',true);void draft.flush().catch(()=>{});}
    let target=id, targetActivity=activityKey;
    try {
      if(!target){
        const title=question.slice(0,60);
        if(attempt.title!==title){attempt.title=title;attempt.createKey=requestKey();attempt.id=undefined;}
        if(!attempt.id){
          const created=await rd1<AiConversation>('/ai-workspace/conversations',{title,idempotencyKey:attempt.createKey});
          attempt.id=created.id;void cache.invalidateQueries({queryKey:['assistant-desk','history']});
        }
        target=attempt.id;
      }
      targetActivity=['assistant-desk','sending','chat:'+target];
      cache.setQueryData(targetActivity,true);
      const payload=JSON.stringify([target,question,scope,activeId,projectId,selectedCreatorIds,businessEnabled,taggingEnabled,retryOf]);
      if(attempt.payload!==payload){attempt.payload=payload;attempt.sendKey=requestKey();}
      const key=attempt.sendKey;
      next.set('tagTool',taggingEnabled?'1':'0');next.set('dataTool',businessEnabled?'1':'0');
      next.set('conversation',target);replaceScope(next,scope);next.set('scopeOwner',target);if(scope)next.set('manualScope','1');else next.set('scopeMode','auto');
      if(current() && next.toString()!==params.toString())setParams(next,{replace:true});
      const response=await rd1<AiConversation>('/ai-workspace/conversations/'+encodeURIComponent(target)+'/messages',{
        text:question, profileId:activeId, consent:true, ...(scope?{lockDataset:true,queryContext:scope}:{}), idempotencyKey:key,
        ...(selectedCreatorIds.length?{selectedCreatorIds}:{}),
        ...(taggingEnabled?{taggingEnabled:true}:{}),...(businessEnabled?{businessEnabled:true}:{}),
        ...(projectId?{projectId}:{}),
      });
      if(cache.getQueryData(['assistant-desk','deleted',target]))return;
      await cache.cancelQueries({queryKey:['assistant-desk','chat',target],exact:true});
      cache.setQueryData(['assistant-desk','chat',target],{pages:[response],pageParams:['']});
      void cache.invalidateQueries({queryKey:['assistant-desk','history']});
      attempts.delete(draft);
      if(current()){setOpened(null);setPick(undefined);}
    }catch(e){
      if(target && cache.getQueryData(['assistant-desk','deleted',target]))return;
      const persisted=target ? await rd1<AiConversation>('/ai-workspace/conversations/'+encodeURIComponent(target)).catch(()=>undefined) : undefined;
      if(persisted){
        cache.setQueryData(['assistant-desk','chat',target],{pages:[persisted],pageParams:['']});
        if(persisted.messages?.some(m=>m.role==='user' && !previousUserIds.has(m.id) && m.text===question)){
          attempts.delete(draft);attempts.delete(deskDraftFor(cache,'chat:'+target));return;
        }
      }
      const resume=target?deskDraftFor(cache,'chat:'+target):draft;
      try{await resume.load();}catch{/* Keep this text available even while local storage is unavailable. */}
      if(retryQuestion===undefined&&!resume.state.text){resume.edit(question);void resume.flush().catch(()=>{});}
      if(target){attempts.set(resume,attempt);cache.setQueryData(['assistant-desk','send-error',target],(e as Error).message);}
      if(current())setError((e as Error).message);
    }finally{cache.setQueryData(activityKey,false);cache.setQueryData(targetActivity,false);}
  }
  const selectDisabled=busy || !!pendingReply;
  const canSend=!selectDisabled && !readBlocked && available && !!text.trim() && text.trim().length<=8000 && (!businessEnabled || (!origin.error && (context.dataset!=='feishu'||!!sheet)));
  const scopeLabel=automatic?'自动选表':sheet?.title ?? (context.feishuSheetId?'指定工作表':scopeName(context.dataset));
  const deskSearch=deskParams().toString();
  const configure='/settings?'+new URLSearchParams({tab:'ai',returnTo:'/assistant'+(deskSearch?'?'+deskSearch:'')});
  return <div className={'ad-workspace'+(rail?' ad-rail-open':'')}>
    <header className="ad-top"><h1><Sparkles size={22}/>AI 工作台</h1>
      {back && <Link className="ad-target ad-back" to={back}><ArrowLeft size={14}/>返回资源列表</Link>}
      {projectId && (stored?.projectStatus==='unavailable'
        ? <span className="ad-target"><Folder size={15}/>原项目已不可用</span>
        : <Link className="ad-target" to={'/projects/'+encodeURIComponent(projectId)}><Folder size={15}/>{project.data ? (readonlyProject?'原项目 · ':'加入目标 · ')+project.data.name+(readonlyProject?'（已归档）':'') : project.error?'目标项目读取失败':'正在读取目标项目'}<ArrowUpRight size={13}/></Link>)}
    </header>
    <div className="ad-frame">
      {rail && <aside className="ad-history" aria-label="历史对话"><div className="ad-rail-head"><strong>对话</strong><button aria-label="收起历史对话" onClick={()=>setRail(false)}><PanelLeftClose size={17}/></button></div>
        <button className="ad-new" onClick={()=>void newConversation()} disabled={creating}><Plus size={16}/>新对话</button>
        <h2>最近对话</h2>
        {history.error ? <button className="ad-link" onClick={()=>void history.refetch()}>读取失败，重试</button>
        :history.isLoading?<p className="ad-muted">正在读取…</p>:!history.data?.length?<p className="ad-muted">发送第一个问题后，可以从这里接着聊。</p>
        :<nav>{history.data.map(c=><div className="ad-history-row" key={c.id}><button title={c.title} aria-current={c.id===id?'page':undefined} onClick={()=>chooseConversation(c.id)}><MessageSquare size={14}/><span>{c.title}</span></button>
          <button className="ad-delete" aria-label={'删除对话「'+c.title+'」'} title="删除对话" onClick={()=>{setDeleting(c);setDeleteError('');}}><Trash2 size={14}/></button></div>)}</nav>}</aside>}
      <section className="ad-session" aria-label="AI 对话">
        <header className="ad-session-head">{!rail && <button aria-label="展开历史对话" onClick={()=>setRail(true)}><PanelLeftOpen size={17}/></button>}
          <span title={chats.data?.pages[0]?.title}>{id ? chats.data?.pages[0]?.title || '读取对话…' : '新对话'}</span>
          {!!messages.length&&<button type="button" className="ad-export" aria-label="导出对话" title="导出完整对话为 Markdown" disabled={exporting} onClick={()=>void exportConversation()}><Download size={15}/><span>{exporting?'正在导出…':'导出'}</span></button>}
          {!rail && <button className="ad-head-new" aria-label="新对话" disabled={creating} onClick={()=>void newConversation()}><Plus size={17}/></button>}
        </header>
        <div className="ad-scroll" ref={transcript} onScroll={e=>{const area=e.currentTarget;setAwayFromBottom(area.scrollHeight-area.scrollTop-area.clientHeight>160);}}>
          {(!id || chats.data&&!messages.length) && <div className="ad-welcome"><div className="ad-search-icon"><Sparkles size={29}/></div><h2>今天想聊什么？</h2></div>}
          {id && chats.isLoading && <p role="status" className="ad-placeholder">正在读取对话…</p>}
          {chats.error && <p role="alert" className="ad-placeholder">{missingChat?'这段对话已删除。':chats.error.message} {missingChat
            ? <button className="ad-link" onClick={()=>chooseConversation('')}>返回新对话</button>
            : <button className="ad-link" onClick={()=>void chats.refetch()}>重试</button>}</p>}
          {!!messages.length && <div className="ad-messages">
            {chats.hasNextPage && <button className="ad-older" disabled={chats.isFetchingNextPage} onClick={()=>void chats.fetchNextPage()}><History size={14}/>{chats.isFetchingNextPage?'正在读取…':'查看更早消息'}</button>}
            {messages.map(m=>m.role==='user' ? <p className="ad-question" key={m.id}>{m.text}</p> :
              <article className="ad-answer" key={m.id}><div className={'ad-short-answer '+(m.error?'ad-error':'')}><Sparkles size={15}/><ChatAnswer text={answerText(m)}/></div>
                {toolsActive && hasDisplayResults(m) && (resultId===m.id ? <AssistantResults key={m.id+projectId+(live?.id===m.id?live.revision:0)} current={live?.id===m.id} message={m} conversationId={id} projectId={projectId} readonlyProject={readonlyProject}
                  onSelection={choices=>setPick({chat:id,message:m.id,choices})} onTag={taggingEnabled?openTagging:undefined}/> :
                    <button className="ad-link" onClick={()=>{setOpened(m.id);setPick(undefined);}}>查看这次结果 <ChevronDown size={14}/></button>)}
                <details className="ad-reply-info"><summary>{hasResultPlan(m)&&m.plan.unresolved.length?'查询说明 · '+m.plan.unresolved.length+' 项待核实':'回复详情'}</summary><div>
                  {m.replyKind==='clarification' && !!m.result?.total && <p>参考查询匹配了 {m.result.total.toLocaleString('zh-CN')} 条记录。</p>}
                  {toolsActive && hasResultPlan(m) && <>{m.plan.explanation && m.plan.explanation!==m.text && <p>{m.plan.explanation}</p>}<Conditions query={m.plan.query} columns={m.result?.columns}/>
                    {!!m.plan.unresolved.length && <p className="ad-unresolved">待核实 · {m.plan.unresolved.join('、')}</p>}<p>名单为提问时的结果。 <button className="ad-link" onClick={()=>{setPick(undefined);setOpened(m.id);setLive(old=>({id:m.id,revision:(old?.revision??0)+1}));}}>按当前资料重查</button></p></>}
                  <Usage message={m}/></div></details>
                <AssistantMessageActions message={m} disabled={selectDisabled||readBlocked||!available} onRetry={m.id===messages.at(-1)?.id&&lastUser?()=>void send(lastUser.text,m.id):undefined}/>
              </article>)}</div>}
          {(busy || pendingReply) && <p className="ad-thinking" role="status">正在回复…</p>}
        </div>
        <div className="ad-bottom">{awayFromBottom&&<button type="button" className="ad-jump" aria-label="回到最新消息" title="回到最新消息" onClick={()=>transcript.current?.scrollTo({top:transcript.current.scrollHeight,behavior:'smooth'})}><ArrowDown size={16}/></button>}<div className="ad-compose">
          <textarea ref={composer} aria-label="消息" rows={2} placeholder={latest?.replyKind==='clarification'?'回答上面的问题…':id?'继续追问，或换个问题…':'输入消息…'} value={text} disabled={busy}
            onChange={e=>{draft.edit(e.target.value);setError('');}}
            onKeyDown={e=>{if(e.key==='Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode!==229){e.preventDefault();void send();}}}/>
          <div className="ad-controls"><Popover><PopoverTrigger asChild><button type="button" className="ad-tools-btn" aria-label="工具" disabled={selectDisabled}><Wrench size={14}/>工具{toolsActive && <span> · {[businessEnabled&&'业务资料',taggingEnabled&&'AI 打标'].filter(Boolean).join('、')}</span>}</button></PopoverTrigger>
            <PopoverContent side="top" align="start" aria-label="对话工具" className="ad-tools-menu">
              {([['dataTool','业务资料',businessEnabled,'查询本机达人和项目资料'],['tagTool','AI 打标',taggingEnabled,'在对话里准备账号打标']] as const).map(([key,name,checked,hint])=><label key={key}><input type="checkbox" aria-label={name} checked={checked} disabled={selectDisabled} onChange={e=>{
                const next=deskParams();next.set(key,e.target.checked?'1':'0');removeTagParams(next);setPick(undefined);setOpened(null);setParams(next,{replace:true,state:location.state});
              }}/><span>{name}<small>{hint}</small></span></label>)}
            </PopoverContent></Popover>{businessEnabled && <label title={'查找范围 · '+[scopeLabel,...restrictions].join(' · ')}><SlidersHorizontal size={14}/><select aria-label="查找范围" disabled={selectDisabled} value={origin.error?'':automatic?'auto':context.dataset} onChange={e=>changeScope(e.target.value==='auto'?undefined:{dataset:e.target.value as LibraryDataset})}>
            {origin.error && <option value="">选择范围</option>}<option value="auto">自动选表</option>{Object.entries(scopeNames).map(([value,name])=><option key={value} value={value}>{name}</option>)}</select></label>}
            {businessEnabled && context.dataset==='feishu' && <label><select aria-label="飞书工作表" disabled={selectDisabled||!sheetList.length} value={chosenSheet ?? ''} onChange={e=>changeScope({dataset:'feishu',feishuSheetId:e.target.value})}>
              {!sheet && <option value={chosenSheet??''}>{chosenSheet?'原工作表不可用':sheets.isLoading?'读取工作表…':'暂无工作表'}</option>}
              {sheetList.map(s=><option key={s.sheetId} value={s.sheetId}>{s.title}</option>)}</select></label>}
            <label className="ad-model"><Sparkles size={14}/><select aria-label="本轮模型" disabled={selectDisabled||!profiles.data?.profiles.length} value={activeId} onChange={e=>setSelectedModel(e.target.value)}>
              {!model && <option value={activeId}>{profiles.isLoading?'读取模型…':activeId?'原模型不可用':'选择模型'}</option>}{profiles.data?.profiles.map(p=><option key={p.id} value={p.id}>{p.label}{p.enabled && p.hasKey?'':'（未就绪）'}</option>)}</select></label>
            <button className="ad-send" type="button" aria-label="发送问题" title="发送问题" disabled={!canSend} onClick={()=>void send()}><ArrowUp size={19}/></button>
          </div></div>
          <div className="ad-consent"><details><summary>发送范围与模型</summary><div>{toolsActive&&<strong>{scopeLabel}</strong>}{toolsActive&&bound&&<Conditions query={bound} columns={latest?.result?.columns}/>}
              <p>发送后，{model?.label || '所选模型'}接收本次问题和近期对话。{toolsActive && '启用的工具可使用字段目录、查询条件和本地汇总，资料行保存在本机。'}</p>
              {model?.contextWindow && <p>所选模型配置窗口为 {model.contextWindow.toLocaleString('zh-CN')} tokens</p>}</div></details>
          </div>
          {(origin.error || error || sendError.data || profiles.error || sheets.error) && <p role="alert" className="ad-error">{origin.error || error || sendError.data || profiles.error?.message || sheets.error?.message}
            {profiles.error && <button className="ad-link" onClick={()=>void profiles.refetch()}>重新读取模型</button>}{sheets.error && <button className="ad-link" onClick={()=>void sheets.refetch()}>重新读取工作表</button>}</p>}
          {!profiles.isLoading && !available && <p className="ad-notice">请选择已启用并配置密钥的模型。 <Link to={configure}>模型设置</Link></p>}
          {text.trim().length>8000 && <p className="ad-error">问题最多 8,000 字，当前 {text.trim().length.toLocaleString('zh-CN')} 字。</p>}
          {draftState.error && !missingChat && <p role="alert" className="ad-error">草稿未同步。{draftState.error} <button className="ad-link" onClick={()=>void draft.flush().catch(()=>{})}>重试</button> <button className="ad-link" onClick={()=>{if(!draft.state.dirty||window.confirm('读取已保存的版本并替换当前草稿？'))void draft.reload().catch(()=>{});}}>读取已保存版本</button></p>}
        </div>
      </section>
    </div>
    <Dialog open={!!deleting} onOpenChange={open=>{if(!open&&!removing)setDeleting(null);}}><DialogContent><DialogTitle>删除这段对话？</DialogTitle>
      <DialogDescription>「{deleting?.title}」的消息和草稿将被删除。</DialogDescription>
      {deleteError && <p role="alert" className="ad-error">{deleteError}</p>}
      <DialogFooter><Button variant="outline" disabled={removing} onClick={()=>setDeleting(null)}>取消</Button><Button variant="destructive" disabled={removing} onClick={()=>void deleteConversation()}>{removing?'正在删除…':'删除对话'}</Button></DialogFooter>
    </DialogContent></Dialog>
    {taggingEnabled && params.get('tagging')==='1' && <TaggingDialog creatorIds={finderSelection(params)} creatorNames={tagNames.current} projectId={projectId||undefined} readonly={readonlyProject}
      runId={params.get('tagRun')??undefined} initialMode={params.get('tagMode')==='history'?'history':'new'}
      onClose={()=>{const next=deskParams();removeTagParams(next);setParams(next,{replace:true});}} onChanged={()=>void cache.invalidateQueries({queryKey:['assistant-desk','results']})}/>}
  </div>;
}
