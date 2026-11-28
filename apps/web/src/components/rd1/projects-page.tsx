import { Fragment, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Link, useNavigate, useSearchParams, useBlocker } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { rd1, requestKey, type ProjectDTO, type Platform } from '@/lib/rd1-api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { AiAssistance } from './ai-assistance';
import { projectPeople, projectProgress, type ProjectCooperation, type ProjectPeopleMode } from './project-progress';

export type Project = ProjectDTO & {version:string;candidateCount:number;cooperationCount:number;confirmedCreatorCount:number;sheetSummary?:{records:number;people:number;published:number;confirmed?:number}};
export const projectStatus = {active:'进行中',closed:'已结束',archived:'已归档'};
export const communicationLabels = {to_contact:'待联系',awaiting_reply:'待回复',in_progress:'沟通中',paused:'暂停',closed:'关闭'};
export const contentLabels = {image_text:'图文',video:'视频',live:'直播',other:'其他'};
const dirtyForms=new Set<symbol>(),dirtyListeners=new Set<()=>void>();
const navigationSaves=new Map<symbol,{save:()=>Promise<void>;onError:(error:Error)=>void}>();
const notifyDirty=()=>dirtyListeners.forEach(fn=>fn());
const subscribeDirty=(fn:()=>void)=>{dirtyListeners.add(fn);return()=>{dirtyListeners.delete(fn);};};
/** Forms register state; only the shell guard owns the router's single blocker. */
export function useDirtyProtection(dirty:boolean) {
  const owner=useRef(Symbol('draft'));
  useEffect(()=>{const id=owner.current;if(dirty)dirtyForms.add(id);else dirtyForms.delete(id);notifyDirty();return()=>{dirtyForms.delete(id);notifyDirty();};},[dirty]);
  return ()=>{dirtyForms.delete(owner.current);notifyDirty();};
}
/** One shell blocker handles autosaving task drafts and manual forms together. */
export function useNavigationSave(dirty:boolean,save:()=>Promise<void>,onError:(error:Error)=>void){
 const owner=useRef(Symbol('autosave')),latest=useRef({save,onError});latest.current={save,onError};
 useEffect(()=>{const id=owner.current;if(dirty)navigationSaves.set(id,{save:()=>latest.current.save(),onError:error=>latest.current.onError(error)});else navigationSaves.delete(id);notifyDirty();return()=>{navigationSaves.delete(id);notifyDirty();};},[dirty]);
}
export function DirtyNavigationGuard(){
  const count=useSyncExternalStore(subscribeDirty,()=>dirtyForms.size+navigationSaves.size,()=>0),handling=useRef(false);
  const blocker=useBlocker(()=>dirtyForms.size+navigationSaves.size>0);
  const latestBlocker=useRef(blocker);latestBlocker.current=blocker;
  useEffect(()=>{if(blocker.state!=='blocked'||handling.current)return;handling.current=true;
   void(async()=>{try{
    for(const [id,entry]of [...navigationSaves]){try{await entry.save();navigationSaves.delete(id);notifyDirty();}catch(e){entry.onError(e instanceof Error?e:new Error('草稿保存失败'));if(latestBlocker.current.state==='blocked')latestBlocker.current.reset();return;}}
    const current=latestBlocker.current;if(current.state!=='blocked')return;
    if(!dirtyForms.size||window.confirm('还有未保存的内容，确定放弃并离开吗？'))current.proceed();else current.reset();
   }finally{handling.current=false;}})();
  },[blocker]);
  useEffect(()=>{if(!count)return;const unload=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',unload);return()=>window.removeEventListener('beforeunload',unload);},[count]);
  return null;
}
export function ProjectEditor({project,onClose,onSaved,returnFocusTo}:{project?:Project;onClose:()=>void;onSaved:(project:Project)=>void;returnFocusTo?:React.RefObject<HTMLButtonElement|null>}) {
  const [name,setName]=useState(project?.name??''),[client,setClient]=useState(project?.client??''),[brief,setBrief]=useState(project?.brief??''),[deadline,setDeadline]=useState(project?.deadline??'');
  const [budget,setBudget]=useState(project?.totalBudgetCents==null?'':String(project.totalBudgetCents/100)),[count,setCount]=useState(project?.targetCreatorCount==null?'':String(project.targetCreatorCount));
  const [platforms,setPlatforms]=useState<Platform[]>(project?.platforms??[]),[projectState,setProjectState]=useState<'active'|'closed'>(project?.status==='closed'?'closed':'active');
  const [budgetMin,setBudgetMin]=useState(project?.perCreatorBudgetMinCents==null?'':String(project.perCreatorBudgetMinCents/100)),[budgetMax,setBudgetMax]=useState(project?.perCreatorBudgetMaxCents==null?'':String(project.perCreatorBudgetMaxCents/100));
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[dirty,setDirty]=useState(false);
  const last=useRef({payload:'',key:requestKey()});const releaseDirty=useDirtyProtection(dirty);
  const close=()=>{if(!busy&&(!dirty||window.confirm('放弃尚未保存的项目资料？')))onClose();};
  async function save(e:React.FormEvent){e.preventDefault();setBusy(true);setError('');
    const body={name,client:client||null,brief:brief||null,deadline:deadline||null,platforms,totalBudgetYuan:budget===''?null:Number(budget),perCreatorBudgetMinYuan:budgetMin===''?null:Number(budgetMin),perCreatorBudgetMaxYuan:budgetMax===''?null:Number(budgetMax),targetCreatorCount:count===''?null:Number(count),...(project?{version:project.version,status:projectState}:{})};
    const payload=JSON.stringify(body);if(last.current.payload!==payload)last.current={payload,key:requestKey()};
    try{const saved=await rd1<Project>(project?`/projects/${project.id}`:'/projects',{...body,idempotencyKey:last.current.key},project?'PUT':'POST');releaseDirty();setDirty(false);onSaved(saved);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  return <Dialog open onOpenChange={open=>{if(!open)close();}}><DialogContent className="max-h-[90vh] overflow-y-auto bg-card" onCloseAutoFocus={event=>{
    const trigger=returnFocusTo?.current;
    if(trigger?.isConnected){event.preventDefault();trigger.focus();}
  }}><DialogHeader><DialogTitle>{project?'编辑项目资料':'新建项目'}</DialogTitle><DialogDescription>只需项目名称即可开始，其他信息可以随时补充。</DialogDescription></DialogHeader>
    <form onSubmit={save} onChange={()=>setDirty(true)} className="space-y-4"><label className="block space-y-1">项目名称 <span className="text-destructive">*</span><Input autoFocus required value={name} onChange={e=>setName(e.target.value)} placeholder="例如：秋日家居推广"/></label>
      <label className="block space-y-1">客户<Input value={client} onChange={e=>setClient(e.target.value)}/></label><label className="block space-y-1">需求摘要<Textarea value={brief} onChange={e=>setBrief(e.target.value)} placeholder="受众、内容方向、合作要求"/></label>
      <AiAssistance kind="brief" disabled={busy} targetVersion={JSON.stringify([project?.version,name,client,brief])} onDirty={()=>setDirty(true)} onApply={text=>{setBrief(current=>current?`${current}\n\n${text}`:text);setDirty(true);}}/>
      <fieldset><legend className="mb-2">合作平台（可选）</legend><div className="flex flex-wrap gap-3">{([['xiaohongshu','小红书'],['douyin','抖音'],['weibo','微博'],['bilibili','哔哩哔哩'],['wechat','微信']] as const).map(([key,label])=><label className="flex gap-1.5 items-center text-xs" key={key}><input type="checkbox" checked={platforms.includes(key)} onChange={e=>setPlatforms(all=>e.target.checked?[...all,key]:all.filter(p=>p!==key))}/>{label}</label>)}</div></fieldset>
      <div className="grid grid-cols-2 gap-3"><label>总预算（元，可留空）<Input type="number" min="0" step="0.01" value={budget} onChange={e=>setBudget(e.target.value)}/></label><label>目标人数<Input type="number" min="0" step="1" value={count} onChange={e=>setCount(e.target.value)}/></label></div>
      <div className="grid grid-cols-2 gap-3"><label>单达人预算下限（元）<Input type="number" min="0" step="0.01" value={budgetMin} onChange={e=>setBudgetMin(e.target.value)}/></label><label>单达人预算上限（元）<Input type="number" min="0" step="0.01" value={budgetMax} onChange={e=>setBudgetMax(e.target.value)}/></label></div>
      <label className="block">名单截止日<Input type="date" value={deadline} onChange={e=>setDeadline(e.target.value)}/></label>
      {project&&<label className="block">项目状态<select className="h-9 w-full rounded-md border bg-card px-2" value={projectState} onChange={e=>setProjectState(e.target.value as 'active'|'closed')}><option value="active">进行中</option><option value="closed">已结束</option></select></label>}
      {error&&<p role="alert" className="text-destructive">{error}</p>}<div className="flex justify-end gap-2"><Button type="button" variant="outline" onClick={close} disabled={busy}>取消</Button><Button disabled={busy}>{busy?'保存中…':'保存项目'}</Button></div>
    </form></DialogContent></Dialog>;
}
export function ProjectPeopleList({projectId,mode,onClose}:{projectId:string;mode:ProjectPeopleMode;onClose:()=>void}) {
  const query=useQuery({queryKey:['rd1','cooperations',projectId],queryFn:()=>rd1<ProjectCooperation[]>(`/projects/${projectId}/cooperations`)});
  const people=projectPeople(projectId,query.data??[],mode);
  return <section id={`project-people-${projectId}`} aria-label={mode==='confirmed'?'已确认名单':'候选名单'} className="rounded-md border bg-card p-4 space-y-3">
    <div className="flex items-center justify-between gap-3"><h2 className="font-semibold">{mode==='confirmed'?'已确认名单':'候选名单'}{query.data&&!query.error&&<span className="ml-2 text-sm font-normal text-muted-foreground">{people.length} 位达人 · 已去重</span>}</h2><Button variant="ghost" size="sm" onClick={onClose}>收起名单</Button></div>
    <p className="text-xs text-muted-foreground">{mode==='confirmed'?'同一达人至少有一条有效合作确认即计 1 人，包含部分确认；展开可继续查看剩余范围。':'本项目全部候选达人，包含已确认达人；同一达人多次合作只计 1 人。'}</p>
    {query.isLoading?<p role="status">正在读取达人名单…</p>:query.error?<div role="alert">{query.error.message}<Button className="ml-2" variant="outline" onClick={()=>query.refetch()}>重试</Button></div>:!people.length?<p className="py-4 text-sm text-muted-foreground">{mode==='confirmed'?'尚无已确认达人。请在本次合作中完成合作确认。':'尚无候选达人。可以从找达人开始。'}</p>:<div className="max-h-[500px] overflow-y-auto divide-y">{people.map(person=>{
      const confirmed=person.cooperations.filter(c=>c.workSummary.hasConfirmation),allConfirmed=confirmed.length>0&&person.cooperations.every(c=>c.workSummary.confirmationState==='all'),partial=person.cooperations.some(c=>c.workSummary.confirmationState==='partial')||confirmed.length>0&&person.cooperations.some(c=>!c.workSummary.hasConfirmation&&c.workSummary.activeDeliveryCount>0);
      return <details key={person.creatorId} data-project-creator={person.creatorId} className="py-3"><summary className="cursor-pointer text-sm"><strong>{person.creatorName}</strong><span className="ml-3 text-muted-foreground">{person.cooperations.length} 次合作 · {allConfirmed?'全部范围已确认':partial?'部分确认':confirmed.length?'已有有效确认':'尚未确认'}</span></summary><ul className="mt-3 ml-5 space-y-3">{person.cooperations.map(c=><li key={c.id} className="flex flex-wrap items-center justify-between gap-2 text-sm"><div>第 {c.sequence} 次 · {c.title}<p className="mt-1 text-xs text-muted-foreground">{c.workSummary.confirmationState==='all'?'全部范围已确认':c.workSummary.confirmationState==='partial'?`部分确认 · ${c.workSummary.confirmedCount}/${c.workSummary.activeDeliveryCount} 项范围已确认`:c.workSummary.hasConfirmation?'已有有效确认 · 合作范围待核对':'尚未确认'}{c.archived?' · 只读':''}</p></div><Link className="text-primary underline underline-offset-4" to={`/cooperations/${c.id}`}>查看本次合作与剩余范围</Link></li>)}</ul></details>;
    })}</div>}
  </section>;
}

export function ProjectsPage(){
  const navigate=useNavigate(),[params,setParams]=useSearchParams(),[creating,setCreating]=useState(false);
  const createProjectTrigger=useRef<HTMLButtonElement>(null);
  const q=params.get('q')??'',status=params.get('status')??'all';
  const query=useQuery({queryKey:['rd1','projects'],queryFn:()=>rd1<Project[]>('/projects')});
  const list=(query.data??[]).filter(p=>(status==='all'||p.status===status)&&`${p.name} ${p.client??''}`.toLowerCase().includes(q.toLowerCase()));
  const filter=(key:string,value:string)=>setParams(p=>{if(value)p.set(key,value);else p.delete(key);return p;},{replace:true});
  const peopleMode=params.get('people')==='confirmed'?'confirmed':'candidates',peopleProject=params.get('peopleProject');
  const showPeople=(projectId:string,mode:ProjectPeopleMode)=>setParams(old=>{const next=new URLSearchParams(old);if(peopleProject===projectId&&peopleMode===mode){next.delete('peopleProject');next.delete('people');}else{next.set('peopleProject',projectId);next.set('people',mode);}return next;},{replace:true});
  return <div className="min-w-0 space-y-4 px-4 py-5 md:px-6">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-2xl font-semibold">项目</h1><Button ref={createProjectTrigger} onClick={()=>setCreating(true)}><Plus className="size-4"/>新建项目</Button>
    </header>
    <section className="min-w-0 overflow-hidden rounded-lg border bg-card" aria-label="项目列表">
      {(!!query.data?.length||!!q||status!=='all')&&<div className="flex flex-wrap items-center gap-2 border-b p-3">
        <Input className="w-56 max-w-full" value={q} onChange={e=>filter('q',e.target.value)} placeholder="搜索项目或客户" aria-label="搜索项目"/>
        <select className="h-9 rounded-md border bg-card px-2 text-sm" aria-label="项目状态" value={status} onChange={e=>filter('status',e.target.value)}>
          <option value="all">全部状态</option>{Object.entries(projectStatus).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select>
        {query.data&&!query.error&&<span className="ml-auto text-xs text-muted-foreground">{list.length} 个项目</span>}
      </div>}
      {query.isLoading?<p role="status" className="p-5">正在读取项目…</p>
        :query.error?<div role="alert" className="p-5">{query.error.message}<Button variant="link" onClick={()=>query.refetch()}>重新加载</Button></div>
        :!list.length?<div className="flex flex-wrap items-center gap-2 px-4 py-7">
          {query.data?.length?<><p className="text-sm text-muted-foreground">没有符合条件的项目。</p><Button variant="link" onClick={()=>setParams({})}>清空筛选</Button></>
            :<p className="text-sm text-muted-foreground">还没有项目。新建项目后可连接飞书提号表。</p>}
        </div>:<div className="overflow-x-auto"><table className="w-full min-w-[620px] text-left text-sm">
          <thead className="h-9 whitespace-nowrap bg-muted/40 text-xs text-muted-foreground"><tr>
            <th className="px-4">项目 / 客户</th><th className="px-3">项目名单</th><th className="px-3">{list.some(p=>p.sheetSummary)?'项目进度':'确认进度'}</th><th className="px-3">截止日</th><th className="px-3"><span className="sr-only">操作</span></th>
          </tr></thead>
          <tbody>{list.map(p=>{
            const progress=projectProgress(p.targetCreatorCount,p.confirmedCreatorCount),expanded=peopleProject===p.id;
            return <Fragment key={p.id}><tr className="border-t">
              <td className="max-w-72 break-words px-4 py-3"><Link className="font-semibold text-primary hover:underline" to={`/projects/${p.id}`}>{p.name}</Link>
                <p className="mt-1 text-xs text-muted-foreground">{projectStatus[p.status]}{p.client&&` · ${p.client}`}</p></td>
              {p.sheetSummary ? <>
                <td className="whitespace-nowrap px-3"><Link className="text-primary hover:underline" to={`/projects/${p.id}?tab=sheets`}>{p.sheetSummary.records} 条提号记录</Link>
                  <p className="mt-1 text-xs text-muted-foreground">已关联 {p.sheetSummary.people} 位达人</p></td>
                <td className="px-3">{p.sheetSummary.confirmed != null && <Link className="block hover:underline" to={`/projects/${p.id}?tab=sheets&stage=confirmed`}>二核确认 {p.sheetSummary.confirmed} 条</Link>}
                  <Link className="text-xs text-muted-foreground hover:underline" to={`/projects/${p.id}?tab=sheets&stage=published`}>已发布 {p.sheetSummary.published} 条</Link></td>
              </> : <><td className="whitespace-nowrap px-3"><button className="text-primary hover:underline" aria-label={`查看${p.name}的候选名单：${p.candidateCount}人`} aria-expanded={expanded&&peopleMode==='candidates'} aria-controls={`project-people-${p.id}`} onClick={()=>showPeople(p.id,'candidates')}>{p.candidateCount} 位候选</button>
                <p className="mt-1 text-xs text-muted-foreground">{p.cooperationCount} 次合作</p></td>
              <td className="px-3"><button className="text-primary hover:underline" aria-label={`查看${p.name}的已确认名单：${p.confirmedCreatorCount}人`} aria-expanded={expanded&&peopleMode==='confirmed'} aria-controls={`project-people-${p.id}`} onClick={()=>showPeople(p.id,'confirmed')}>已确认 {p.confirmedCreatorCount} 人</button>
                <p className="mt-1 text-xs text-muted-foreground">{progress.target===null?'未设置目标':`目标 ${progress.target} 人 · ${progress.excess>0?`已超出 ${progress.excess} 人`:`还差 ${progress.remaining} 人`}`}</p></td></>}
              <td className="whitespace-nowrap px-3 text-muted-foreground">{p.deadline||'未设置'}</td>
              <td className="px-3 text-right">{p.status!=='archived'&&<Button variant="ghost" size="sm" asChild><Link to={`/resources?projectId=${encodeURIComponent(p.id)}`}>找达人</Link></Button>}</td>
            </tr>{expanded&&<tr className="border-t"><td colSpan={5} className="bg-muted/20 p-3"><ProjectPeopleList key={`${p.id}-${peopleMode}`} projectId={p.id} mode={peopleMode} onClose={()=>showPeople(p.id,peopleMode)}/></td></tr>}</Fragment>;
          })}</tbody>
        </table></div>}
    </section>
    {creating&&<ProjectEditor returnFocusTo={createProjectTrigger} onClose={()=>setCreating(false)} onSaved={p=>{setCreating(false);navigate(`/projects/${p.id}`);}}/>}</div>;
}
