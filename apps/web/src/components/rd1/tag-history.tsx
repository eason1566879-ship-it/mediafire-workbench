import {useId,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {useQuery} from '@tanstack/react-query';
import {rd1} from '@/lib/rd1-api';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogDescription,DialogTitle} from '@/components/ui/dialog';
import {noPublicationLabel,type TagVersion,type TagActivitySummary} from '../../../../server/src/domain/tagging-contracts';
import {safeReviewLink} from './content-review-state';
import {tagDate} from './tagging-state';
import {publicationLabel,publicationEvidence,evidenceDate} from './tagging-presentation';
import {savedTagDictionaryName} from './tag-dictionary-copy';

function OriginalNoteLink({id,url,profileUrl}:{id:string;url:string;profileUrl?:string|null}){
 const href=safeReviewLink(url,'note',{id,profileUrl});
 return href?<a className="text-xs text-primary underline" href={href} target="_blank" rel="noreferrer">打开原笔记</a>:null;
}

export function TagVersionEvidence({version,latest,profileUrl,accountName}:{version:TagVersion;latest:boolean;profileUrl?:string|null;accountName?:string}){
 const sample=version.scope==='sample';
 const dictionary=savedTagDictionaryName(version.taxonomyVersion);
 return <section className="rounded-lg border p-4 space-y-2">
  <div className="flex flex-wrap justify-between gap-2"><strong>{version.tags.join('、')}</strong><span className="text-xs text-muted-foreground">{latest?'最新风格 · ':''}{tagDate(version.createdAt)}</span></div>
  {dictionary&&<p className="text-xs text-muted-foreground">{dictionary}</p>}
  <p className="text-sm">{accountName&&accountName+' · '}{sample?'依据为主页样本':'依据为近期笔记'} · {version.notes.length} 篇{version.activity&&version.scope&&' · '+publicationLabel({...version,activity:version.activity,scope:version.scope})}</p>
  <p className="text-xs text-muted-foreground">近期核对范围 {version.windowStart} 至 {version.windowEnd} · {version.coverage}</p>
  <details><summary className="cursor-pointer text-sm text-primary">查看逐篇依据</summary><div className="mt-3 space-y-3">{version.notes.map(note=><article key={note.id} className="rounded-md bg-muted/30 p-3 text-sm">
   <div className="flex flex-wrap justify-between gap-2"><strong>{note.title||'未提供标题'}</strong><span>{sample?'样本 · ':''}{evidenceDate(note.publishedAt,version)}{note.mediaType==='video'?' · 视频说明文字':''}</span></div>
   <OriginalNoteLink id={note.id} url={note.url} profileUrl={profileUrl}/>
   <p className="mt-2">{note.tags.join('、')} · {note.reason}</p><blockquote className="mt-2 border-l-2 pl-3 whitespace-pre-wrap text-muted-foreground">{note.quote}</blockquote>
   <details className="mt-2"><summary className="cursor-pointer text-xs">已读取原文</summary><p className="mt-2 whitespace-pre-wrap break-words">{note.text}</p></details>
  </article>)}</div></details>
 </section>;
}

export function TagActivityRemarks({rows,accountOnly=false}:{rows:TagActivitySummary[];accountOnly?:boolean}){
 if(!rows.length)return null;
 return <section className="space-y-2"><h3 className="text-sm font-medium">{accountOnly?'最近一次发布核对':'各账号最近一次发布核对'}</h3>
  {rows.map(row=><div key={row.accountId} className="rounded-md border p-3 text-sm">
   <p><strong>{row.accountName}</strong> · {publicationLabel(row)}</p>
   {publicationEvidence(row)&&<p className="mt-1 text-xs text-muted-foreground">{publicationEvidence(row)}</p>}
   <p className="mt-1 text-xs text-muted-foreground">核对 {row.windowStart} 至 {row.windowEnd} · {row.scope==='sample'?'主页抽样':'近期更新核对'} · 记录于 {tagDate(row.checkedAt)}</p>
  </div>)}
 </section>;
}

export function tagCellText(tags:string[],activity?:TagActivitySummary|null){
 const style=tags.join('、');
 if(!activity)return {label:style||'未打标',detail:''};
 const status=publicationLabel(activity);
 if(noPublicationLabel(activity))return {label:status,detail:style?'风格 · '+style:'近期可用 0 篇'};
 if(style)return {label:style,detail:status};
 return {label:status,detail:activity.activity==='recent'?'暂无风格标签':''};
}

export function accountHistory<T extends {accountId:string}>(rows:T[],accountId?:string){
 return accountId?rows.filter(row=>row.accountId===accountId):rows;
}

export function currentStyleVersion(versions:TagVersion[],tags:string[],lastTaggedAt?:string|null,accountId?:string){
 if(!lastTaggedAt||!tags.length||!Number.isFinite(Date.parse(lastTaggedAt)))return;
 const current=new Set(tags);
 const matches=versions.filter(version=>version.createdAt===lastTaggedAt&&(!accountId||accountId===version.accountId)&&
  new Set(version.tags).size===current.size&&version.tags.every(tag=>current.has(tag)));
 if(!accountId&&matches.some(version=>version.accountId!==matches[0].accountId))return;
 return matches[0]?.id;
}

type TagHistoryProps={
 creatorId:string;accountId?:string;accountName?:string;tags:string[];lastTaggedAt?:string|null;latestActivity?:TagActivitySummary|null;
 snapshot?:{versionId:string|null;profileUrl:string|null};
};
export function TagHistory({creatorId,accountId,accountName,tags,lastTaggedAt,latestActivity,snapshot}:TagHistoryProps){
 const [requested,setRequested]=useState(false),[hover,setHover]=useState(false),[open,setOpen]=useState(false);
 const [position,setPosition]=useState({top:0,left:0}),tip=useId(),trigger=useRef<HTMLButtonElement>(null);
 const history=useQuery({queryKey:['rd1','tag-history',creatorId,lastTaggedAt],queryFn:()=>rd1<TagVersion[]>(`/tagging/history/${encodeURIComponent(creatorId)}`),enabled:requested&&(!snapshot||!!snapshot.versionId),staleTime:30000});
 const activity=useQuery({queryKey:['rd1','tag-activity',creatorId,latestActivity?.checkedAt],queryFn:()=>rd1<TagActivitySummary[]>(`/tagging/activity/${encodeURIComponent(creatorId)}`),enabled:open&&!snapshot});
 const versions=accountHistory(history.data??[],accountId).filter(version=>!snapshot||version.id===snapshot.versionId);
 const latestId=snapshot?undefined:currentStyleVersion(versions,tags,lastTaggedAt,accountId);
 const current=snapshot||accountId&&latestActivity?.accountId!==accountId?null:latestActivity;
 const remarks=accountHistory(activity.data??(current?[current]:[]),accountId);
 const {label,detail}=tagCellText(tags,current);
 const action=snapshot?'查看本次打标依据':'查看发布核对和 AI 打标历史';
 const help=current?publicationEvidence(current):'';
 const enter=()=>{const bounds=trigger.current?.getBoundingClientRect();if(bounds)setPosition({left:Math.max(8,Math.min(bounds.left,window.innerWidth-296)),top:bounds.bottom+270>window.innerHeight?Math.max(8,bounds.top-265):bounds.bottom+6});setRequested(true);setHover(true);};
 const empty=snapshot?'本次任务没有可定位的风格依据版本。':'尚无风格标签版本。';
 return <span className="relative inline-block max-w-full" onMouseEnter={enter} onMouseLeave={()=>setHover(false)}>
  <button ref={trigger} type="button" className="max-w-full text-left" aria-label={[label,detail,action].filter(Boolean).join('，')} aria-describedby={hover&&!open?tip:undefined}
   onFocus={enter} onBlur={()=>setHover(false)} onKeyDown={e=>{if(e.key==='Escape')setHover(false);}} onClick={()=>{setRequested(true);setOpen(true);setHover(false);}}>
   <span className={`block truncate underline decoration-dotted underline-offset-4 ${tags.length||current?'text-primary':'text-muted-foreground'}`}>{label}</span>
   {detail&&<span className="mt-0.5 block truncate text-xs text-muted-foreground">{detail}</span>}
  </button>
  {hover&&!open&&createPortal(<span id={tip} role="tooltip" style={position} className="pointer-events-none fixed z-[100] block w-72 max-w-[75vw] max-h-64 overflow-hidden rounded-md border bg-popover p-3 text-xs text-popover-foreground shadow-lg">
   <strong className="mb-2 block">{action}</strong>
   {current&&<span className="mb-2 block">{current.accountName} · {publicationLabel(current)}<span className="block text-muted-foreground">核对 {current.windowStart} 至 {current.windowEnd}</span>{help&&<span className="block">{help}</span>}</span>}
   {history.isLoading?'正在读取风格依据…':history.error?'风格依据暂不可用，点击后可重试':versions.length?versions.slice(0,5).map(v=><span key={v.id} className="block border-t py-1.5"><span className="text-muted-foreground">{tagDate(v.createdAt)}</span><span className="block">{v.tags.join('、')}</span></span>):empty}
  </span>,document.body)}
  <Dialog open={open} onOpenChange={setOpen}><DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
   <DialogTitle>{snapshot?'本次打标依据':'发布核对与 AI 打标历史'}</DialogTitle>
   <DialogDescription>{snapshot?'本次任务保存的风格标签及逐篇依据。':accountId?`查看${accountName?'「'+accountName+'」':'此账号'}的发布核对和风格标签依据。`:'查看此达人各账号的核对区间，以及历次风格标签的笔记依据。'}</DialogDescription>
   {!snapshot&&<TagActivityRemarks rows={remarks} accountOnly={!!accountId}/>}
   {!snapshot&&activity.isError&&<p role="status" className="text-xs text-muted-foreground">发布核对暂时无法读取。 <button type="button" className="text-primary underline" onClick={()=>activity.refetch()}>重新读取</button></p>}
   {history.isLoading?<p role="status">正在读取风格依据…</p>:history.error?<div role="alert">{history.error.message}<Button variant="outline" onClick={()=>history.refetch()}>重试</Button></div>:!versions.length?<p className="py-3 text-muted-foreground">{empty}</p>:<div className="space-y-4">{versions.map(version=><TagVersionEvidence key={version.id} version={version} latest={version.id===latestId} accountName={remarks.find(row=>row.accountId===version.accountId)?.accountName} profileUrl={snapshot?.profileUrl}/>)}</div>}
  </DialogContent></Dialog>
 </span>;
}
