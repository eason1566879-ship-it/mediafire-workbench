import { useState } from 'react';
import { Link, Navigate, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, ArrowLeft, MoreHorizontal } from 'lucide-react';
import { rd1, requestKey } from '@/lib/rd1-api';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { ProjectEditor, type Project, projectStatus } from './projects-page';
import {projectWorkingParams} from './roster-navigation';
import {ProjectConfirmation} from './project-confirmation';
import { ProjectCommerce } from './commerce';
import { type ProjectCooperation } from './project-progress';
import { ProjectSheetConnection } from './project-sheet-connection';
import { ProjectSheetProgress, useProjectSheets } from './project-sheet-progress';
import { ProjectRoster } from './project-roster';
import {finderSelection} from './library-find-state';

export function ProjectPage(){
 const {projectId=''}=useParams(),location=useLocation(),[params]=useSearchParams();
 if(params.has('batchId')||params.has('intake'))return <Navigate replace to={{pathname:location.pathname,search:projectWorkingParams(params).toString(),hash:location.hash}}/>;
 return <ProjectView key={projectId} projectId={projectId}/>;
}
function ProjectView({projectId}:{projectId:string}){
 const cache=useQueryClient();
 const sheets=useProjectSheets(projectId);
 const [connecting,setConnecting]=useState(false);
 const linked=!!sheets.data?.sources.length;
 const [params,setParams]=useSearchParams(),[editing,setEditing]=useState(false),[archive,setArchive]=useState(false),[cancelPending,setCancelPending]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const query=useQuery({queryKey:['rd1','project',projectId],queryFn:()=>rd1<Project>(`/projects/${projectId}`)}),coops=useQuery({queryKey:['rd1','cooperations',projectId],queryFn:()=>rd1<ProjectCooperation[]>(`/projects/${projectId}/cooperations`)});
 const refresh=()=>{query.refetch();coops.refetch();void cache.invalidateQueries({queryKey:['rd1','project-roster',projectId]});};const p=query.data,all=coops.data??[],requestedTab=params.get('tab');
 const rosterIntent=requestedTab==='roster'||(!requestedTab&&['tagging','addedCreators','libraryTag','rosterQ','rosterTag','rosterStatus'].some(k=>params.has(k)));
 const tab=rosterIntent?'roster':requestedTab==='history'?'history':requestedTab==='past-confirmations'?'past-confirmations':'sheets';
 const connectRequested=params.get('connect')==='1'&&!linked&&p?.status!=='archived';
 const closeConnection=()=>{setConnecting(false);if(params.has('connect'))setParams(old=>{const next=new URLSearchParams(old);next.delete('connect');return next;},{replace:true});};
 const filter=(key:string,value:string)=>setParams(old=>{old.set(key,value);return old;},{replace:true});
 async function changeArchive(){if(!p)return;setBusy(true);setError('');try{await rd1(`/projects/${p.id}/${p.status==='archived'?'restore':'archive'}`,{cancelPending,version:p.version,idempotencyKey:requestKey()});setArchive(false);refresh();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 if(query.isLoading||sheets.isLoading)return <p role="status" className="p-8">正在读取项目…</p>;
 if(query.error||!p)return <div className="p-8" role="alert">{query.error?.message??'项目不存在'}<Button onClick={()=>query.refetch()} variant="outline" className="ml-3">重试</Button></div>;
 if(!sheets.data&&sheets.error)return <div role="alert" className="p-8">提号表读取失败。<Button variant="link" onClick={()=>void sheets.refetch()}>重试</Button></div>;
 const returnTo=`/projects/${encodeURIComponent(projectId)}?${params}`;
 const contextParams=new URLSearchParams({view:'creators',projectId,returnTo});
 return <div className="space-y-4 p-4 md:px-7 md:py-5">
 <Link to="/projects" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft className="size-3"/>全部项目</Link>
 <header className="flex flex-wrap items-center justify-between gap-3">
  <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-3"><h1 className="text-2xl font-semibold leading-tight break-words">{p.name}</h1><span className="rounded-full bg-muted px-2 py-1 text-xs text-muted-foreground">{projectStatus[p.status]}</span></div>{(p.client||p.brief)&&<p className="mt-1.5 line-clamp-2 text-sm text-muted-foreground" title={[p.client,p.brief].filter(Boolean).join(' · ')}>{[p.client,p.brief].filter(Boolean).join(' · ')}</p>}</div>
  <div className="flex items-center gap-2">
   {!linked && tab!=='sheets' && sheets.isSuccess && p.status!=='archived' && <Button size="sm" variant="outline" onClick={()=>setConnecting(true)}>连接提号表</Button>}
   {tab==='roster'&&p.status!=='archived'&&<Button variant="outline" size="sm" asChild><Link to={`/resources?${contextParams}`}><Plus size={14}/>从资源库选人</Link></Button>}
   <DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label="更多项目操作"><MoreHorizontal className="size-5"/></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem onSelect={()=>setEditing(true)}>项目资料</DropdownMenuItem><DropdownMenuItem onSelect={()=>filter('tab','history')}>历史提报与导出</DropdownMenuItem><DropdownMenuItem onSelect={()=>filter('tab','past-confirmations')}>历史合作确认</DropdownMenuItem><DropdownMenuSeparator/><DropdownMenuItem onSelect={()=>setArchive(true)}>{p.status==='archived'?'恢复项目':'归档项目'}</DropdownMenuItem></DropdownMenuContent></DropdownMenu>
  </div>
 </header>
 {p.status==='archived'&&<p className="rounded-md border bg-muted p-3">已归档，全部业务只读。恢复后可继续工作，原有历史保持不变。</p>}
 <nav aria-label="项目工作区" className="flex flex-wrap gap-6 border-b">{([['sheets','提号进度'], ['roster','选人和打标']] as const).map(([key,label])=><button key={key} aria-current={tab===key?'page':undefined} onClick={()=>filter('tab',key)} className={`border-b-2 pb-3 ${tab===key?'border-primary font-semibold text-primary':'border-transparent text-muted-foreground hover:text-foreground'}`}>{label}</button>)}</nav>

 {sheets.error && <div role="alert" className="text-sm">项目提号表读取失败。<Button variant="link" onClick={()=>void sheets.refetch()}>重试</Button></div>}
 {(connecting||connectRequested) && <ProjectSheetConnection projectId={p.id} onClose={closeConnection} onSaved={next=>{cache.setQueryData(['rd1','project-sheets',projectId],next);void cache.invalidateQueries({queryKey:['rd1','creator-project-sheets']});void cache.invalidateQueries({queryKey:['rd1','sheet-attention']});setConnecting(false);setParams({tab:'sheets'},{replace:true});void cache.invalidateQueries({queryKey:['rd1','project-sheets','overview']});}}/>}
 {tab==='sheets'&&!linked?<section className="grid justify-items-center gap-3 rounded-lg border bg-card px-6 py-14 text-center"><h2 className="font-semibold">还没有连接项目提号表</h2><p className="text-sm text-muted-foreground">连接飞书后，这里会按达人显示品牌反馈、接单意向和合作进度。</p>{p.status!=='archived'&&<Button onClick={()=>setConnecting(true)}>连接飞书提号表</Button>}</section>:tab==='sheets'?sheets.data?<ProjectSheetProgress projectId={p.id} data={sheets.data} readonly={p.status==='archived'} focusRow={params.get('sheetRow')} focusSource={params.get('source')} closeRow={()=>setParams(old=>{const next=new URLSearchParams(old);next.delete('sheetRow');next.delete('source');return next;},{replace:true})}/>:!sheets.error&&<p role="status">正在读取提号名单…</p>:tab==='roster'?<ProjectRoster selectionOnly cooperations={coops.data} cooperationError={!!coops.error} onRetryCooperations={()=>void coops.refetch()} projectId={p.id} readonly={p.status==='archived'} onChanged={refresh}/>:tab==='past-confirmations'?coops.isLoading?<p className="p-5" role="status">正在读取确认范围…</p>:coops.error?<div role="alert">{coops.error.message}<Button onClick={()=>coops.refetch()}>重试</Button></div>:<ProjectConfirmation projectId={p.id} cooperations={all} readonly returnTo={returnTo}/>:tab==='history'?<>{coops.isLoading?<p role="status" className="p-6">正在读取提报名单…</p>:coops.error?<div role="alert" className="p-6">{coops.error.message}<Button variant="outline" onClick={()=>coops.refetch()}>重试</Button></div>:<ProjectCommerce projectId={p.id} readonly cooperations={all} onChange={refresh} selectedCreatorIds={finderSelection(params)} prepare={false} returnTo={`/projects/${encodeURIComponent(p.id)}?${params.toString()}`} onPreparationFinished={()=>setParams(old=>{const next=new URLSearchParams(old);next.delete('prepare');next.delete('proposalScopes');return next;},{replace:true})}/>}</>:null}
 {editing&&p.status==='archived'&&<Dialog open onOpenChange={setEditing}><DialogContent><DialogHeader><DialogTitle>{p.name} · 项目资料</DialogTitle><DialogDescription>已归档 · 只读</DialogDescription></DialogHeader><dl className="grid grid-cols-[100px_1fr] gap-3 text-sm">
 {Object.entries({'客户':p.client,'需求摘要':p.brief,'名单截止':p.deadline,'目标人数':p.targetCreatorCount,'合作平台':p.platforms?.map(k=>({xiaohongshu:'小红书',douyin:'抖音',weibo:'微博',bilibili:'哔哩哔哩',wechat:'微信'}[k]??k)).join('、'),'总预算':p.totalBudgetCents==null?null:`${p.totalBudgetCents/100} 元`,'单人预算下限':p.perCreatorBudgetMinCents==null?null:`${p.perCreatorBudgetMinCents/100} 元`,'单人预算上限':p.perCreatorBudgetMaxCents==null?null:`${p.perCreatorBudgetMaxCents/100} 元`}).map(([label,value])=><div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd className="whitespace-pre-wrap break-words">{value??'未记录'}</dd></div>)}</dl><Button onClick={()=>setEditing(false)}>关闭</Button></DialogContent></Dialog>}
 {editing&&p.status!=='archived'&&<ProjectEditor project={p} onClose={()=>setEditing(false)} onSaved={()=>{setEditing(false);refresh();}}/>}
 {archive&&<Dialog open onOpenChange={open=>{if(!open&&!busy)setArchive(false);}}><DialogContent className="bg-card"><DialogHeader><DialogTitle>{p.status==='archived'?'恢复':'归档'}「{p.name}」</DialogTitle><DialogDescription>{p.status==='archived'?'恢复后可继续编辑，不会恢复已取消的待办或改变历史报价、确认。':'归档后业务只读。请先处理待办，或明确取消本项目的未完成待办。'}</DialogDescription></DialogHeader>{p.status!=='archived'&&<label className="flex items-start gap-2"><input type="checkbox" checked={cancelPending} onChange={e=>setCancelPending(e.target.checked)}/><span>取消本项目全部未完成待办（{all.filter(c=>c.nextAction).length} 条）并归档</span></label>}{error&&<p role="alert" className="text-destructive">{error}</p>}<div className="flex justify-end gap-2"><Button disabled={busy} variant="outline" onClick={()=>setArchive(false)}>返回</Button><Button disabled={busy} onClick={changeArchive}>{busy?'处理中…':p.status==='archived'?'恢复项目':'确认归档'}</Button></div></DialogContent></Dialog>}</div>;
}
