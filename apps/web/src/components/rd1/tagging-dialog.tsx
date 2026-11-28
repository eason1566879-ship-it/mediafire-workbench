import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Link,useLocation,useNavigate} from 'react-router-dom';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {rd1,requestKey} from '@/lib/rd1-api';
import {ApiError} from '@/lib/api/client';
import {reviewWindow} from '../../../../server/src/domain/review-window';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogDescription,DialogTitle} from '@/components/ui/dialog';
import type {TagAccount,TagItem,TagRun,TaggingStatus,TagReadSettings,TagBrowserStatus} from '../../../../server/src/domain/tagging-contracts';
import {reviewProfileIssue,safeReviewLink} from './content-review-state';
import {isActiveTagRun,restoreTagAccounts,tagDate,taggingOverview,tagItemStatus,tagNoteProgress,taggingReturnUrl,tagRunStatus} from './tagging-state';
import {TagHistory} from './tag-history';
import {accountHistoryQuery,AiHistoryNav} from './ai-history-nav';
import {safeTaskReturn} from './task-return';
import {tagDictionaryGuidance} from './tag-dictionary-copy';
import {readPaceLabel,TagReadSettingsEditor} from './tag-read-settings';
import {acceptOpenedBrowser,publicationLabel,publicationEvidence,tagStatusKey,taggingConsentScope,taggingInputBlocker,verifyTagAccountsBeforeStart,pendingManualNote,summarizeTagRun,tagFailureHelp,taggingActionBlocker,type TaggingOperation} from './tagging-presentation';

export function TagBrowserConnection({browser,opening,busy,readonly,launchError,onOpen}:{browser:TagBrowserStatus;opening:boolean;busy:boolean;readonly:boolean;launchError:string;onOpen:()=>void}){
 const error=!browser.running&&!opening&&launchError;
 const label=browser.running?'登录窗口已连接':opening?'正在连接登录窗口…':'登录窗口未连接';
 const message=browser.running?'可切回小红书专用窗口。读取时可最小化，请保持窗口打开。若页面要求登录或验证，请在窗口内完成。':opening?'':error||browser.message;
 return <>
  <div className="flex flex-wrap items-center justify-between gap-2"><span>{label}</span>
   {!browser.running&&<Button size="sm" variant="outline" disabled={busy||readonly||!browser.available} onClick={onOpen}>{opening?'正在打开…':'打开登录窗口'}</Button>}
  </div>
  {message&&<p role={error?'alert':undefined} className={error||!browser.available?'text-xs text-destructive':'text-xs text-muted-foreground'}>{message}</p>}
 </>;
}

export function TagFailureResult({item}:{item:TagItem}){
 const {reason,next}=tagFailureHelp(item);
 const profile=safeReviewLink(item.profileUrl,'profile');
 const [copy,setCopy]=useState<'idle'|'copied'|'manual'>('idle');
 async function copyProfile(){
  if(!profile)return;
  try{await navigator.clipboard.writeText(profile);setCopy('copied');}
  catch{setCopy('manual');}
 }
 return <div className="space-y-1.5">
  <p className="break-words text-destructive">{reason}</p>
  {(item.coverage||item.noteCount>0)&&<p className="break-words text-xs text-muted-foreground"><strong>读取记录</strong> · {item.coverage||`已取得 ${item.noteCount} 篇笔记文字。`}</p>}
  {next&&<p className="text-sm">{next}</p>}
  {profile&&<div className="flex flex-wrap items-center gap-2 text-xs">
   <button type="button" onClick={copyProfile} className="text-primary underline">复制本次主页链接</button>
   {copy==='copied'&&<span role="status">已复制</span>}
   {copy==='manual'&&<label>手动复制 <input autoFocus aria-label="本次账号主页链接" readOnly value={profile} onFocus={event=>event.currentTarget.select()} className="rounded border px-1"/></label>}
  </div>}
 </div>;
}

export function TagPublicationResult({item,windowStart,windowEnd,allowSample=false}:{item:TagItem;windowStart:string;windowEnd:string;allowSample?:boolean}){
 if(item.status!=='ready'&&item.status!=='noted')return null;
 const check=item.scope&&item.activity?{scope:item.scope,activity:item.activity,checkedPublishedAt:item.checkedPublishedAt,windowStart,windowEnd}:undefined;
 const zero=item.status==='noted'&&item.noteCount===0;
 const noDetailsOpened=zero&&!item.checkedPublishedAt&&!allowSample&&check?.scope==='recent'&&check.activity==='unknown'&&
  /主页发现\s*\d+\s*个笔记链接，已尝试打开\s*0\s*篇[，。]/.test(item.coverage);
 let explanation='';
 if(!check&&item.status==='ready')return null;
 if(zero){
  if(check?.activity==='recent')explanation='已核实近期有发布，正文不足。可用于风格判断的笔记为 0 篇。';
  else if(check?.activity==='no_recent')explanation=publicationEvidence(check);
  else if(noDetailsOpened){
   const noCardDates=item.coverage.includes('主页未提供可核实日期的笔记卡片');
   explanation=(noCardDates?'当次主页卡片未提供可核实的发布日期。':'')+'当次记录显示已尝试打开 0 篇详情，未能核实近期发布日期。';
  }
  else explanation=check?.activity==='unknown'&&!item.checkedPublishedAt?'发布日期无法核实，本次可用于风格判断的笔记为 0 篇。':'本次可用于风格判断的笔记为 0 篇。';
 }
 return <div className="space-y-1 text-sm">
  {check&&<p><strong>{publicationLabel(check)}</strong> · {check.scope==='sample'?'主页抽样':'近期核对'}</p>}
  {explanation&&<p>{explanation}</p>}
  {item.status==='noted'&&<p className="text-xs text-muted-foreground">本次未生成新的风格标签。</p>}
 </div>;
}

export function TagReadAuthorization({windowStart,windowEnd,allowSample,singleDetail=false,retry,consent,disabled,scopeDisabled,onSampleChange,onConsent}:{
 windowStart:string;windowEnd:string;allowSample:boolean;singleDetail?:boolean;retry:boolean;consent:boolean;disabled:boolean;scopeDisabled:boolean;onSampleChange:(allow:boolean)=>void;onConsent:(approved:boolean)=>void;
}){
 return <>
  {singleDetail?<p>读取范围 · 仅近 30 天</p>:<label className="flex flex-wrap items-center gap-2">读取范围
   <select className="h-9 rounded-md border bg-background px-2" disabled={scopeDisabled} value={tagReadConsent(allowSample).readingScope} onChange={event=>onSampleChange(event.target.value==='recent_or_sample')}>
    <option value="recent_details">仅近 30 天</option><option value="recent_or_sample">允许主页抽样（3 至 5 篇）</option>
   </select>
  </label>}
  <p className="text-xs text-muted-foreground">近期核对区间为 {windowStart} 至 {windowEnd}（北京时间）。</p>
  <p className="text-xs text-muted-foreground">{singleDetail?'本次最多打开 1 篇详情，核实这篇笔记的作者和发布日期。':allowSample
   ?'无法定位近期笔记时，可抽取 3 至 5 篇非置顶笔记判断风格，样本可能较早或发布日期不明。'
   :'按主页顺序核对笔记。主页未标日期时，打开详情核实作者和发布日期。确认普通笔记早于区间起始日，或无法核实发布日期是否在区间内时，停止读取该账号。置顶笔记的日期不用于判断后续笔记。'}</p>
  <p className="text-xs text-muted-foreground">{tagDictionaryGuidance}</p>
  <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={consent} disabled={disabled} onChange={event=>onConsent(event.target.checked)}/>
   <span>同意按上述范围{retry?'重新读取未完成账号':'读取所选账号'}。{allowSample
    ?'允许将近期笔记或上述抽样笔记的正文发送给已配置的 AI 判断风格。'
    :'允许打开可能已超期的普通笔记核对日期，仅将已核实属于该账号且在区间内的正文发送给已配置的 AI 判断风格。'}</span>
  </label>
 </>;
}

export function tagReadConsent(allowSample:boolean){
 return {consent:true,sampleConsent:allowSample,readingScope:allowSample?'recent_or_sample':'recent_details'} as const;
}

export function TagSingleDetailLabel({limit}:{limit?:number}){
 return limit===1?<span className="text-xs text-muted-foreground">单篇实测 · 最多打开 1 篇</span>:null;
}

export function TagReadEvidence({item,windowStart,windowEnd}:{item:TagItem;windowStart:string;windowEnd:string}){
 const profile=safeReviewLink(item.profileUrl,'profile');
 const checkedDate=item.checkedPublishedAt&&item.activity==='unknown'&&item.scope
  ?publicationEvidence({activity:item.activity,scope:item.scope,windowStart,windowEnd,checkedPublishedAt:item.checkedPublishedAt})
  :item.checkedPublishedAt&&`本次核实到的发布日期 ${item.checkedPublishedAt}`;
 return <>
  {checkedDate&&<p className="text-xs">{checkedDate}</p>}
  {item.status==='error'?<TagFailureResult item={item}/>:<details className="text-xs text-muted-foreground">
   <summary className="cursor-pointer">可用于判断风格的正文 {item.noteCount} 篇 · 主页与覆盖范围</summary>
   <div className="mt-2 space-y-2">
    {profile&&<a className="block text-primary" href={profile} target="_blank" rel="noreferrer">查看本次账号主页</a>}
    <p>{item.coverage||'尚无可确认的内容覆盖范围'}</p>
   </div>
  </details>}
 </>;
}

function TagAccountPicker({choices,selected,busy,profileUrl,onChoose}:{profileUrl:(id:string)=>string;choices:TagAccount[];selected:string[];busy:boolean;onChoose:(account:TagAccount,checked:boolean)=>void}){
 const creators=[...new Set(choices.map(a=>a.creatorId))];
 return <div className="max-h-64 overflow-y-auto rounded-md border divide-y">{creators.map(id=>{
  const options=choices.filter(a=>a.creatorId===id),chosen=options.find(a=>selected.includes(a.accountId));
  return <div key={id} className="p-3 text-sm space-y-2"><div className="flex flex-wrap items-center gap-3"><strong>{options[0].creatorName}</strong>{options.length===1?<label className="flex items-center gap-2"><input type="checkbox" checked={!!chosen} disabled={busy||!!reviewProfileIssue(options[0].profileUrl)} onChange={e=>onChoose(options[0],e.target.checked)}/>{options[0].accountName}</label>:<select aria-label={`${options[0].creatorName}的打标账号`} className="h-9 max-w-full rounded-md border bg-background px-2" value={chosen?.accountId??''} disabled={busy} onChange={e=>{const next=options.find(a=>a.accountId===e.target.value);if(next)onChoose(next,true);else if(chosen)onChoose(chosen,false);}}><option value="">请选择本次分析的账号</option>{options.map(a=><option key={a.accountId} value={a.accountId} disabled={!!reviewProfileIssue(a.profileUrl)}>{a.accountName}{reviewProfileIssue(a.profileUrl)?'（主页待补充）':''}</option>)}</select>}</div>{chosen&&safeReviewLink(chosen.profileUrl,'profile')?<a className="block break-all text-xs text-primary" href={safeReviewLink(chosen.profileUrl,'profile')} target="_blank" rel="noreferrer">{chosen.profileUrl}</a>:options.length===1?(reviewProfileIssue(options[0].profileUrl)?<p className="text-xs text-destructive">{reviewProfileIssue(options[0].profileUrl)} <Link className="underline" to={profileUrl(id)}>补充主页链接</Link></p>:null):<p className="text-xs text-muted-foreground">请选择本次分析的账号。{options.some(a=>reviewProfileIssue(a.profileUrl))&&<Link className="ml-2 text-primary underline" to={profileUrl(id)}>补充账号主页</Link>}</p>}</div>;
 })}</div>;
}

type TaggingDialogProps={creatorIds:string[];creatorNames?:Record<string,string>;projectId?:string;runId?:string;initialMode?:'new'|'history';readonly?:boolean;onClose:()=>void;onChanged:()=>void};
export function taggingRosterScope(creatorIds:readonly string[],projectId?:string){
 return JSON.stringify([projectId??null,[...new Set(creatorIds)].sort()]);
}
async function rosterDraftToken(scope:string){
 // The URL already contains the selected creator and account IDs. Keep return
 // links for a full 100-person selection from duplicating the entire roster.
 if(!crypto.subtle)return scope;
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(scope));
 return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}
export function checkedTaggingPreview(rows:TagAccount[],creatorIds:readonly string[]){
 const creators=new Set(creatorIds),accounts=new Set<string>();
 if(!Array.isArray(rows))throw new Error('未取得本次名单的账号，请重新读取。');
 for(const row of rows){
  if(!creators.has(row.creatorId)||!row.accountId||accounts.has(row.accountId))throw new Error('返回账号的达人归属与当前名单不一致。请返回名单核对达人后重试。');
  accounts.add(row.accountId);
 }
 return rows;
}
export function restoreScopedTagAccounts(params:URLSearchParams,scope:string,choices:TagAccount[]){
 return restoreTagAccounts(params.get('tagScope')===scope?params.get('tagAccounts'):null,choices);
}
export function expectedTagAccounts(selected:readonly string[],choices:readonly TagAccount[]){
 const accounts=new Map(choices.map(a=>[a.accountId,a])),owners=new Set<string>();
 const expected:{accountId:string;creatorId:string;profileUrl:string}[]=[];
 for(const accountId of selected){
  const row=accounts.get(accountId);
  if(!row?.profileUrl||owners.has(row.creatorId)||reviewProfileIssue(row.profileUrl))return null;
  expected.push({accountId,creatorId:row.creatorId,profileUrl:row.profileUrl});
  owners.add(row.creatorId);
 }
 return expected;
}
export function TaggingDialog(props:TaggingDialogProps){
 const creatorIds=[...new Set(props.creatorIds)],rosterScope=taggingRosterScope(creatorIds,props.projectId);
 return <TaggingSession key={JSON.stringify([rosterScope,props.initialMode??'new',props.runId??''])} {...props} creatorIds={creatorIds} rosterScope={rosterScope}/>;
}
export function TaggingBackgroundTasks({active,issue,busy,onView}:{active:TagRun[];issue?:TagRun;busy:boolean;onView:(id:string)=>void}){
 const failed=issue?.items.find(item=>item.status==='error');
 return <>
  {active.length>0&&<section aria-label="后台打标任务" className="space-y-2">
   <h3 className="text-sm font-semibold">后台打标任务 · {active.length}</h3>
   <div className="max-h-48 divide-y overflow-y-auto rounded-md border">{active.map(run=>{
    const result=summarizeTagRun(run),current=run.items.find(item=>item.status==='analyzing'),progress=current?tagNoteProgress(current):null;
    return <div key={run.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
     <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{run.items.slice(0,2).map(item=>item.creatorName).join('、')}{result.total>2?' 等':''} · {result.total} 个账号</p>
      <p className="text-xs text-muted-foreground">{tagRunStatus[run.status]} · 已处理 {result.total-result.pending}/{result.total} 个账号{progress&&' · '+progress}{run.readSettings?.mode==='manual'?' · 手动模式':''}</p></div>
     <Button size="sm" variant="outline" disabled={busy} onClick={()=>onView(run.id)}>查看进度</Button>
    </div>;
   })}</div>
  </section>}
  {issue&&<section aria-label="最近一次打标有未完成账号" className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3">
   <div className="min-w-0 flex-1"><h3 className="text-sm font-semibold">最近一次打标有未完成账号</h3>
    <p className="line-clamp-2 break-words text-xs text-muted-foreground">{failed?failed.creatorName+' · '+tagFailureHelp(failed).reason:'任务已中断，可查看各账号的处理进度。'}</p></div>
   <Button size="sm" variant="outline" disabled={busy} onClick={()=>onView(issue.id)}>查看处理结果</Button>
  </section>}
 </>;
}
function TaggingSession({creatorIds,creatorNames={},projectId,runId:initialRunId,initialMode='new',onClose,onChanged,readonly=false,rosterScope}:TaggingDialogProps&{rosterScope:string}){
 const location=useLocation(),navigate=useNavigate(),titleRef=useRef<HTMLHeadingElement>(null);
 const [mode,setMode]=useState(initialMode),[runId,setRunId]=useState(initialRunId??''),[selected,setSelected]=useState<string[]>([]),[operation,setOperation]=useState<TaggingOperation>(''),[error,setError]=useState(''),[launchError,setLaunchError]=useState('');
 const [approvedScope,setApprovedScope]=useState<string|null>(null),opening=useRef(false);
 const [sampleRequested,setAllowSample]=useState(false),[reconciling,setReconciling]=useState(false);
 const cache=useQueryClient(),[editingPace,setEditingPace]=useState(false),[accepted,setAccepted]=useState(''),stepping=useRef(false);
 const startAttempt=useRef<symbol|null>(null);
 const [previewSession]=useState(requestKey);
 const draftToken=useRef('');
 const busy=!!operation,request=useRef({payload:'',key:requestKey()}),notified=useRef(''),appliedDraft=useRef<string|null>(null),priorAccounts=useRef<TagAccount[]>([]);
 const status=useQuery({queryKey:tagStatusKey,queryFn:()=>rd1<TaggingStatus>('/tagging/status'),enabled:operation!=='opening',refetchInterval:5000,staleTime:5000});
 const accountKey=['rd1','tagging-accounts',rosterScope,previewSession] as const;
 const accounts=useQuery({queryKey:accountKey,queryFn:async()=>{
  const [rows,token]=await Promise.all([rd1<TagAccount[]>('/tagging/accounts',{creatorIds}),rosterDraftToken(rosterScope)]);
  draftToken.current=token;
  return checkedTaggingPreview(rows,creatorIds);
 },enabled:mode==='new'&&!runId&&creatorIds.length>0,gcTime:0});
 const history=useQuery({...accountHistoryQuery(projectId??''),
  enabled:!runId,refetchOnMount:'always',refetchInterval:q=>!runId&&q.state.data?.some(isActiveTagRun)?3000:false});
 const overview=taggingOverview(history.data??[]);
 const listParams=new URLSearchParams(location.search);
 const savedOrigin=safeTaskReturn(listParams.get('historyReturn')??'');
 for(const key of ['tagging','tagMode','tagRun','tagScope','tagAccounts','historyReturn'])listParams.delete(key);
 const historyOrigin=savedOrigin??location.pathname+(listParams.size?'?'+listParams:'');
 const task=useQuery({queryKey:['rd1','tagging-run',runId],queryFn:()=>rd1<TagRun>(`/tagging/runs/${encodeURIComponent(runId)}`),enabled:!!runId,refetchInterval:q=>q.state.data&&['queued','running'].includes(q.state.data.status)?2000:false});
 const singleDetail=!!runId&&task.data?.detailLimit===1;
 const allowSample=sampleRequested&&!singleDetail;
 useEffect(()=>{setRunId(initialRunId??'');setMode(initialMode);},[initialRunId,initialMode]);
 useLayoutEffect(()=>()=>{startAttempt.current=null;},[]);
 useEffect(()=>{
  if(accounts.isError){setApprovedScope(null);return;}
  if(!accounts.data)return;
  const params=new URLSearchParams(location.search);
  const draftKey=JSON.stringify([params.get('tagScope'),params.get('tagAccounts')]);
  if(appliedDraft.current!==draftKey){
   setSelected(restoreScopedTagAccounts(params,draftToken.current,accounts.data));
   appliedDraft.current=draftKey;
   setApprovedScope(null);
  }else if(priorAccounts.current!==accounts.data){
   const previous=new Map(priorAccounts.current.map(a=>[a.accountId,a]));
   const valid=new Set(accounts.data.filter(a=>{
    const before=previous.get(a.accountId);
    return before?.creatorId===a.creatorId&&before.profileUrl===a.profileUrl&&!reviewProfileIssue(a.profileUrl);
   }).map(a=>a.accountId));
   setSelected(old=>old.every(id=>valid.has(id))?old:old.filter(id=>valid.has(id)));
  }
  priorAccounts.current=accounts.data;
 },[accounts.data,accounts.isError,rosterScope,location.search]);
 useEffect(()=>{setAllowSample(false);setApprovedScope(null);setError('');setLaunchError('');setEditingPace(false);setAccepted('');},[runId,mode]);
 useEffect(()=>{if(status.data?.browser.running&&!status.isError)setLaunchError('');},[status.data?.browser.running,status.isError]);
 useEffect(()=>{
  const value=task.data;if(!value)return;
  const active=isActiveTagRun(value),saved=value.items.filter(item=>item.status==='ready'||item.status==='noted').length;
  if(active&&!saved)return;
  const key=JSON.stringify([value.id,value.status,saved,active?null:value.updatedAt]);
  if(key===notified.current)return;
  notified.current=key;onChanged();
  if(!active)void history.refetch();
 },[task.data?.id,task.data?.updatedAt]);
 const choices=accounts.isError||reconciling?[]:accounts.data??[],missing=creatorIds.filter(id=>!choices.some(a=>a.creatorId===id)),browser=status.data?.browser;
 const currentCount=choices.filter(account=>selected.includes(account.accountId)).length;
 const accountParams=new URLSearchParams(location.search);
 const staleDraft=!!accounts.data&&accountParams.has('tagAccounts')&&accountParams.get('tagScope')!==draftToken.current;
 const profileUrl=(id:string)=>`/resources/${encodeURIComponent(id)}?${new URLSearchParams({returnTo:taggingReturnUrl(location.pathname,location.search,runId)})}`;
 const summary=task.data?summarizeTagRun(task.data):null;
 const paceKey=['rd1','tagging-read-settings'] as const;
 const needsPace=(!runId&&mode==='new'&&creatorIds.length>0)||!!(runId&&summary&&!summary.active&&summary.retryable);
 const pace=useQuery({queryKey:paceKey,queryFn:()=>rd1<TagReadSettings>('/tagging/read-settings'),enabled:needsPace,refetchOnMount:'always'});
 const retryAccounts=task.data?.items.filter(item=>item.status!=='ready'&&item.status!=='noted')??[];
 const accountScope=runId?taggingConsentScope(pace.data,retryAccounts.map(item=>item.accountId),retryAccounts):taggingConsentScope(pace.data,selected,choices);
 const scope=JSON.stringify([rosterScope,runId,singleDetail,allowSample,accountScope]);
 const latestScope=useRef(scope);
 useLayoutEffect(()=>{latestScope.current=scope;},[scope]);
 const consent=approvedScope!==null&&approvedScope===scope;
 useEffect(()=>{setApprovedScope(null);},[scope]);
 const nextNote=pendingManualNote(task.data);
 const inputBlocker=reconciling?'账号资料有变更，正在重新读取本次名单。':taggingInputBlocker(!runId&&mode==='new'&&creatorIds.length>0?accounts:null,needsPace?pace:null,editingPace);
 const blocker=inputBlocker||taggingActionBlocker({status:status.data,statusError:!!status.error,selectedCount:runId?summary?.retryable??0:currentCount,consent,readonly,operation});
 function choose(account:TagAccount,checked:boolean){setApprovedScope(null);const next=checked?[...selected.filter(id=>!choices.some(other=>other.creatorId===account.creatorId&&other.accountId===id)),account.accountId]:selected.filter(id=>id!==account.accountId);setSelected(next);const params=new URLSearchParams(location.search);params.set('tagScope',draftToken.current);params.set('tagAccounts',JSON.stringify(next));navigate(`${location.pathname}?${params}`,{replace:true});}
 function switchRun(id:string,nextMode:'new'|'history'=mode){setRunId(id);setMode(nextMode);setApprovedScope(null);setError('');const next=new URLSearchParams(location.search);next.set('tagging','1');next.set('tagMode',nextMode);if(id)next.set('tagRun',id);else next.delete('tagRun');navigate(`${location.pathname}?${next}`,{replace:true});}
 async function openBrowser(){
  if(busy||readonly||opening.current||status.isError||!browser?.available||browser.running)return;
  opening.current=true;setOperation('opening');setLaunchError('');
  try{
   await cache.cancelQueries({queryKey:tagStatusKey,exact:true});
   const result=await rd1<TagBrowserStatus>('/tagging/browser/open',{});
   await acceptOpenedBrowser(cache,result);
  }catch(e){
   await cache.cancelQueries({queryKey:tagStatusKey,exact:true});
   setLaunchError((e as Error).message);
  }finally{opening.current=false;setOperation('');}
 }
 async function saveReadSettings(next:TagReadSettings){
  if(busy||readonly)return;
  setOperation('savingSettings');setError('');
  try{
   await cache.cancelQueries({queryKey:paceKey});
   const saved=await rd1<TagReadSettings>('/tagging/read-settings',next,'PUT');
   cache.setQueryData(paceKey,saved);setEditingPace(false);setApprovedScope(null);
  }catch(e){setError((e as Error).message);}
  finally{setOperation('');}
 }
 async function advance(){
  if(!nextNote||readonly||busy||stepping.current||accepted===nextNote.requestId)return;
  stepping.current=true;setOperation('advancing');setError('');
  try{
   await rd1(`/tagging/runs/${encodeURIComponent(runId)}/next`,{requestId:nextNote.requestId});
   setAccepted(nextNote.requestId);
  }catch(e){setError((e as Error).message);}
  finally{await task.refetch();stepping.current=false;setOperation('');}
 }
 function requestFailed(e:unknown){
  setError((e as Error).message);
  if(e instanceof ApiError&&e.status===409){
   setApprovedScope(null);void pace.refetch();
   if(!runId){setReconciling(true);void accounts.refetch().finally(()=>setReconciling(false));}
  }
 }
 async function start(){
  if(blocker||!consent||!pace.data||!accounts.data||startAttempt.current)return;
  const expectedAccounts=expectedTagAccounts(selected,choices);if(!expectedAccounts?.length)return;
  const attempt=Symbol();startAttempt.current=attempt;
  setOperation('starting');setError('');
  try{
   const check=verifyTagAccountsBeforeStart(cache,accountKey,pace.data,selected,accountScope);
   const issue=typeof check==='string'?check:await check;
   if(startAttempt.current!==attempt)return;
   if(issue){setApprovedScope(null);setError(issue);return;}
   if(latestScope.current!==scope){setApprovedScope(null);setError('名单或读取设置已变化。请重新核对后勾选同意。');return;}
   const body={accountIds:selected,expectedAccounts,...(projectId?{projectId}:{}),...tagReadConsent(allowSample),readSettings:pace.data};
   const payload=JSON.stringify(body);
   if(request.current.payload!==payload)request.current={payload,key:requestKey()};
   const run=await rd1<TagRun>('/tagging/runs',{...body,idempotencyKey:request.current.key});
   void cache.invalidateQueries({queryKey:['rd1','tagging-runs']});
   if(startAttempt.current!==attempt)return;
   request.current={payload:'',key:requestKey()};switchRun(run.id);
  }catch(e){if(startAttempt.current===attempt)requestFailed(e);}
  finally{if(startAttempt.current===attempt){startAttempt.current=null;setOperation('');}}
 }
 async function control(action:'cancel'|'retry'){if(!runId||busy||readonly||(action==='retry'&&(blocker||!pace.data)))return;setOperation(action==='retry'?'retrying':'cancelling');setError('');try{await rd1(`/tagging/runs/${encodeURIComponent(runId)}/${action}`,action==='retry'?{...tagReadConsent(allowSample),readSettings:pace.data}:{});setApprovedScope(null);await task.refetch();await history.refetch();onChanged();}catch(e){requestFailed(e);}finally{setOperation('');}}
 const settings=`/settings?${new URLSearchParams({tab:'ai',returnTo:taggingReturnUrl(location.pathname,location.search,runId)})}`;
 const setup=<div className="rounded-md border bg-muted/20 p-3 text-sm space-y-2" aria-label="打标连接状态">
  {status.isLoading?<p role="status">正在检查 AI 与浏览器…</p>:status.error?<p role="alert">连接状态读取失败：{status.error.message}</p>:<>
   <div className="flex flex-wrap items-center justify-between gap-2"><span>{status.data?.modelReady?'AI 已配置':'AI 尚未配置或启用'}</span><Link className="text-primary underline" to={settings}>{status.data?.modelReady?'查看 AI 配置':'配置 AI 并返回'}</Link></div>
   {browser&&<TagBrowserConnection browser={browser} opening={operation==='opening'} busy={busy} readonly={readonly} launchError={launchError} onOpen={openBrowser}/>}
  </>}
  <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs text-muted-foreground">实际读取与 AI 调用结果以任务为准</span><Button size="sm" variant="ghost" disabled={busy||status.isFetching} onClick={()=>status.refetch()}>刷新连接状态</Button></div>
 </div>;
 const paceControl=pace.isError?<div role="alert" className="text-sm">读取设置失败。{pace.error.message} <Button size="sm" variant="outline" disabled={pace.isFetching} onClick={()=>pace.refetch()}>重新读取设置</Button></div>:!pace.data?<p role="status" className="text-sm">正在读取设置…</p>:editingPace?<TagReadSettingsEditor settings={pace.data} busy={busy||readonly} onSave={saveReadSettings} onCancel={()=>setEditingPace(false)}/>:<div className="flex items-center justify-between gap-2 text-sm"><span>{pace.data.mode==='manual'?'首篇随任务开始 · ':''}{readPaceLabel(pace.data)}</span><Button size="sm" variant="outline" disabled={busy||readonly} onClick={()=>{setEditingPace(true);setApprovedScope(null);}}>读取设置</Button></div>;
 const period=task.data??reviewWindow();
 const consentField=<div className="space-y-2 text-sm">
  <TagReadAuthorization windowStart={period.windowStart} windowEnd={period.windowEnd} allowSample={allowSample} singleDetail={singleDetail} retry={!!runId} consent={consent} disabled={busy||readonly||!!inputBlocker} scopeDisabled={busy||readonly} onSampleChange={next=>{setAllowSample(next);setApprovedScope(null);}} onConsent={approved=>setApprovedScope(approved?scope:null)}/>
 </div>;
 return <Dialog open onOpenChange={open=>{if(!open&&!busy)onClose();}}><DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl" onOpenAutoFocus={event=>{event.preventDefault();titleRef.current?.focus();}}>
  <DialogTitle ref={titleRef} tabIndex={-1} className="pr-8 outline-none">{runId?(summary?.active?'打标进度':task.data?'打标结果':'打标任务'):mode==='history'?'账号打标记录':'为所选达人打标'}</DialogTitle>
  <DialogDescription>{runId?(summary?.active?'收起任务后可以继续使用工作台。读取期间请保持小红书专用窗口打开，可以最小化。':'查看这次任务的账号、读取依据和处理结果。'):mode==='history'?'查看每次处理结果，成功标签可追溯到笔记依据。':'核对当前名单的账号与读取范围后开始。'}</DialogDescription>
  <div className="flex flex-wrap items-center gap-2 border-b pb-3">
   {(mode!=='new'||runId)&&creatorIds.length>0&&<Button size="sm" variant="ghost" disabled={busy} onClick={()=>switchRun('','new')}>为所选 {creatorIds.length} 位达人打标</Button>}
   {(mode!=='history'||runId)&&<Button size="sm" variant="ghost" disabled={busy} onClick={()=>switchRun('','history')}>{runId?'返回账号打标记录':'查看账号打标记录'}</Button>}
   {mode==='history'&&!runId&&<AiHistoryNav current="tagging" origin={historyOrigin} projectId={projectId}/>}
  </div>
  {error&&<p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
  {!runId&&!history.isError&&<TaggingBackgroundTasks active={overview.active} issue={overview.issue} busy={busy} onView={id=>switchRun(id,'history')}/>}
  {!runId&&mode==='new'&&history.isError&&<div role="alert" className="text-sm">暂时无法读取后台任务。 <Button size="sm" variant="outline" disabled={history.isFetching} onClick={()=>history.refetch()}>重新读取任务</Button></div>}
  {!runId&&mode==='history'?<div className="space-y-2">
   {history.isLoading?<p role="status" className="py-6">正在读取打标记录…</p>:history.error?<div role="alert">{history.error.message}<Button size="sm" variant="outline" onClick={()=>history.refetch()}>重试读取记录</Button></div>:!history.data?.length?<p className="py-8 text-center text-sm text-muted-foreground">还没有账号打标记录。勾选名单中的达人后即可开始。</p>:overview.history.length>0&&<div className="max-h-[55vh] overflow-y-auto rounded-md border divide-y">{overview.history.map(run=>{const result=summarizeTagRun(run);return <button key={run.id} className="w-full p-4 text-left hover:bg-muted/40 focus-visible:outline-primary" disabled={busy} onClick={()=>switchRun(run.id,'history')}><div className="flex flex-wrap justify-between gap-2"><strong className="text-sm">{tagDate(run.createdAt)} · {run.items.length} 个账号</strong><TagSingleDetailLabel limit={run.detailLimit}/><span className="text-xs text-muted-foreground">{tagRunStatus[run.status]} →</span></div><p className="mt-1 truncate text-sm">{run.items.map(i=>i.creatorName).join('、')}</p><p className="mt-1 text-xs text-muted-foreground">已更新标签 {result.ready}{result.noted?` · 仅记录发布核对 ${result.noted}`:''} · 失败 {result.failed}{result.cancelled?` · 已取消 ${result.cancelled}`:''}{result.pending?` · 未完成 ${result.pending}`:''}</p></button>;})}</div>}
  </div>:!runId?<div className="space-y-4">
   <div className="flex flex-wrap justify-between gap-2"><strong className="text-sm">所选 {creatorIds.length} 位达人 · 本次分析 {currentCount} 个账号</strong><span className="text-xs text-muted-foreground">仅处理下列选中账号</span></div>
   {staleDraft&&<p className="text-xs text-muted-foreground">已按当前勾选的达人重新读取账号，请核对本次名单。</p>}
   {!creatorIds.length?<p className="py-4 text-muted-foreground">请先回到名单勾选要打标的达人。</p>:accounts.isLoading||reconciling?<p role="status">正在读取达人账号与主页链接…</p>:accounts.error?<div role="alert">{accounts.error.message}<Button variant="outline" onClick={()=>accounts.refetch()}>重试读取账号</Button></div>:<TagAccountPicker choices={choices} selected={selected} busy={busy||readonly} onChoose={choose} profileUrl={profileUrl}/>}
   {accounts.data&&!accounts.isError&&!reconciling&&missing.length>0&&<div className="text-sm text-amber-700"><p>{missing.length} 位达人没有可用的小红书账号，本次暂不处理。请先补充账号：</p><div className="mt-1 flex flex-wrap gap-3">{missing.map(id=><Link key={id} className="underline" to={profileUrl(id)}>补充 {creatorNames[id]??id} 的账号</Link>)}</div></div>}
   {!!creatorIds.length&&setup}
   <div className="sticky -bottom-1 space-y-2 border-t bg-card py-3">
   {!!creatorIds.length&&<>{paceControl}{consentField}</>}
   <div className="flex flex-wrap items-center justify-between gap-3"><p id="tagging-start-help" className="text-xs text-muted-foreground" role="status">{blocker}</p><Button aria-describedby="tagging-start-help" disabled={!!blocker||!!accounts.error} onClick={start}>{operation==='starting'?'正在建立任务…':`开始打标${currentCount?` · ${currentCount} 个账号`:''}`}</Button></div></div>
  </div>:task.isLoading?<p role="status">正在恢复任务…</p>:task.error?<div role="alert">{task.error.message}<Button variant="outline" onClick={()=>task.refetch()}>重试读取任务</Button></div>:task.data&&summary&&<div className="space-y-4">
   <div className="rounded-md bg-muted/30 p-3 space-y-2"><div className="flex flex-wrap justify-between gap-2"><strong>{summary.title}</strong><TagSingleDetailLabel limit={task.data.detailLimit}/><span className="text-xs text-muted-foreground">近期核对 {task.data.windowStart} 至 {task.data.windowEnd}</span></div><p className="text-sm">共 {summary.total} 个账号 · 已更新标签 {summary.ready}{summary.noted?` · 仅记录发布核对 ${summary.noted}`:''} · 失败 {summary.failed}{summary.cancelled?` · 已取消 ${summary.cancelled}`:''}{summary.pending?` · 未完成 ${summary.pending}`:''}</p></div>
   {summary.active&&nextNote&&<div className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3"><p className="text-sm">{nextNote.accountName} · 等待手动读取下一篇</p><Button disabled={busy||readonly||accepted===nextNote.requestId} onClick={advance}>{operation==='advancing'||accepted===nextNote.requestId?'正在打开…':'读取下一篇'}</Button></div>}
   <div className="max-h-80 overflow-y-auto rounded-md border divide-y">{task.data.items.map(item=><article key={item.accountId} className="p-3 text-sm space-y-2"><div className="flex flex-wrap justify-between gap-2"><strong>{item.creatorName} · {item.accountName}</strong><span className={item.status==='error'?'text-destructive':'text-muted-foreground'}>{tagNoteProgress(item)??tagItemStatus[item.status]}</span></div>
    <TagPublicationResult item={item} windowStart={task.data!.windowStart} windowEnd={task.data!.windowEnd} allowSample={task.data!.sampleConsent===true}/>

    {item.status==='ready'&&<TagHistory creatorId={item.creatorId} tags={item.tags} lastTaggedAt={task.data?.updatedAt} snapshot={{versionId:item.versionId,profileUrl:item.profileUrl}}/>}
    <TagReadEvidence item={item} windowStart={task.data!.windowStart} windowEnd={task.data!.windowEnd}/>
   </article>)}</div>
   {task.data.readSettings&&<p className="text-xs text-muted-foreground">本次读取设置 · {readPaceLabel(task.data.readSettings)}</p>}
   {summary.active?<div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs text-muted-foreground">{task.data.readSettings?.mode==='manual'?'关闭后，任务会在下一次手动确认处等待。可从「打标记录」回来继续。':'关闭后任务会继续，可从「打标记录」回来查看。'}</p><Button variant="outline" disabled={readonly||busy} onClick={()=>control('cancel')}>{operation==='cancelling'?'正在取消…':'取消未完成部分'}</Button></div>:summary.retryable>0&&<div className="space-y-3 border-t pt-3"><strong className="text-sm">继续处理 {summary.retryable} 个未完成账号</strong>{setup}{paceControl}{consentField}<div className="flex flex-wrap items-center justify-between gap-3"><p id="tagging-retry-help" className="text-xs text-muted-foreground" role="status">{blocker}</p><Button variant="outline" aria-describedby="tagging-retry-help" disabled={!!blocker} onClick={()=>control('retry')}>{operation==='retrying'?'正在重试…':'重试未完成账号'}</Button></div></div>}
  </div>}
  {(mode!=='history'||runId)&&<details className="text-xs text-muted-foreground"><summary className="cursor-pointer">分析范围说明</summary><p className="mt-2">当前读取网页正文及视频说明文字，尚不读取图片、视频画面或语音。结果只代表实际读取的笔记，未保证覆盖近 30 天全部内容；连接失败、读取失败不能视为没有发布。</p></details>}
  <div className="flex justify-end border-t pt-3"><Button variant="outline" disabled={busy} onClick={onClose}>{runId&&summary?.active?'收起任务':mode==='history'&&!runId?'关闭':'返回名单'}</Button></div>
 </DialogContent></Dialog>;
}
