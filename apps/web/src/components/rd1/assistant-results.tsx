import {useRef, useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {Link} from 'react-router-dom';
import {Check, ChevronLeft, ChevronRight} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import {rd1, requestKey, type Page, type ProjectDTO} from '@/lib/rd1-api';
import type {AiChatMessage} from '../../../../server/src/domain/ai-workspace-contracts';
import type {LibraryRow} from '../../../../server/src/domain/library-contracts';
import {readLibraryQuery} from './library-page';
import {originalNameKind, rowIdentityName} from './library-sheet-columns';
import {candidateReceiptUrl, type CandidateReceipt} from './resource-return';

export type DeskChoice = {id: string; name: string};
export function togglePageChoices(choices:DeskChoice[],pageChoices:DeskChoice[]) {
  const page=new Map(pageChoices.filter(c=>!!c.id).map(c=>[c.id,c]));
  const selected=new Set(choices.map(c=>c.id));
  const missing=[...page.values()].filter(c=>!selected.has(c.id));
  if(!missing.length)return {choices:choices.filter(c=>!page.has(c.id))};
  if(choices.length+missing.length>100)return {choices,error:'一次最多选择 100 位达人，请先取消部分已选达人，或逐位勾选。'};
  return {choices:[...choices,...missing]};
}
type Props = {conversationId:string; message:AiChatMessage; projectId:string; readonlyProject?:boolean;current?:boolean; onSelection:(choices:DeskChoice[])=>void;onTag?:(choices:DeskChoice[])=>void};
export function AssistantResults({conversationId, message, projectId, readonlyProject=false,current=false,onSelection,onTag}: Props) {
  const [page, setPage] = useState<number | null>(current?1:null);
  const [full,setFull]=useState(current);
  const [selectionError,setSelectionError]=useState('');
  const [choices, setChoices] = useState<DeskChoice[]>([]);
  const [confirm, setConfirm] = useState(false), [target, setTarget] = useState(projectId);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [saved, setSaved] = useState<{receipt:CandidateReceipt; projectId:string}>();
  const pending = useRef<{identity:string; key:string} | undefined>(undefined), submitting = useRef(false);
  const snapshot = useQuery({
    queryKey:['assistant-desk','snapshot',conversationId,message.id],
    queryFn:()=>rd1<AiChatMessage>('/ai-workspace/conversations/'+encodeURIComponent(conversationId)+'/messages/'+encodeURIComponent(message.id)),
    enabled:!message.result && page === null, staleTime:Infinity, retry:false,
  });
  const live = useQuery({
    queryKey:['assistant-desk','results',conversationId,message.id,page],
    queryFn:({signal})=>readLibraryQuery({...message.plan!.query,page:page??1,pageSize:30},signal),
    enabled:page !== null && !!message.plan && (full || !message.discussedCreators?.length), retry:false,
  });
  const projects = useQuery({
    queryKey:['assistant-desk','join-projects',projectId],
    queryFn:async()=>{
      if(projectId) return [await rd1<ProjectDTO>('/projects/'+encodeURIComponent(projectId))];
      const result=await rd1<ProjectDTO[] | Page<ProjectDTO>>('/projects');
      return Array.isArray(result) ? result : result.items;
    }, enabled:confirm, retry:false,
  });
  const result = page === null ? message.result ?? snapshot.data?.result : live.data;
  const fail = page === null ? snapshot.error : live.error;
  const project = projects.data?.find(item=>item.id===target);
  const nameColumn = result?.columns.find(col=>originalNameKind(col)==='creator' || originalNameKind(col)==='person' || originalNameKind(col)==='supplier');
  const rowName = (row:LibraryRow) => rowIdentityName(row, nameColumn) || (row.feishuRowNo ? '原表第 '+row.feishuRowNo+' 行' : '未填写名称');
  const selectedIds = new Set(choices.map(c=>c.id));
  function select(list:DeskChoice[]) {setChoices(list);onSelection(list);setSelectionError('');pending.current=undefined;setSaved(undefined);}
  const verified=message.plan?.action==='prepare_tagging'?message.plan.taggingCreatorIds??[]:[];
  const verifiedChoices:DeskChoice[]=result && result.total>0 && verified.length<=100 ? verified.map(id=>{
    const row=result.items.find(item=>item.creatorId===id);
    return {id,name:row?rowName(row):''};
  }) : [];
  const references=message.discussedCreators??snapshot.data?.discussedCreators??[];
  const referenceMap=new Map(references.filter(c=>c.id).map(c=>[c.id,c]));
  // An explicit tagging preparation can narrow the people mentioned in the answer.
  const discussed=message.plan?.action==='prepare_tagging'
    ? (referenceMap.size?verifiedChoices.map(c=>referenceMap.get(c.id)??c):[])
    : [...referenceMap.values()];
  const showDiscussed=!!discussed.length&&!full;
  const resultRows=(result?.items??[]).map(row=>({key:row.id,id:row.creatorId,name:rowName(row),
    details:[row.values.platform,row.values.aiCurrentTags??row.styleTags,row.values.projectName].map(v=>Array.isArray(v)?v.join('、'):v).filter(Boolean).join(' · '),
    unresolved:!row.creatorId&&!row.organizationId}));
  const visible=showDiscussed?discussed.map(c=>({key:c.id,...c,details:'',unresolved:false})):resultRows;
  const selectable=visible.flatMap(row=>row.id?[{id:row.id,name:row.name}]:[]);
  const allSelected=selectable.length>0&&selectable.every(c=>selectedIds.has(c.id));
  function toggle(choice:DeskChoice) {
    if(busy)return;
    select(selectedIds.has(choice.id)?choices.filter(c=>c.id!==choice.id):[...choices,choice]);
  }
  async function join() {
    if(submitting.current || readonlyProject || !project || project.status==='archived' || !choices.length) return;
    const creatorIds=choices.map(item=>item.id), identity=JSON.stringify([target,creatorIds]);
    if(pending.current?.identity!==identity) pending.current={identity,key:requestKey()};
    submitting.current=true; setBusy(true); setError('');
    try {
      const receipt=await rd1<CandidateReceipt>('/projects/'+encodeURIComponent(target)+'/candidate-receipt',{creatorIds,idempotencyKey:pending.current.key});
      setConfirm(false); select([]); setSaved({receipt,projectId:target}); pending.current=undefined;
    } catch(e) { setError(e instanceof Error ? e.message : '未收到回执，请重试。'); }
    finally { submitting.current=false; setBusy(false); }
  }
  const count = result?.total ?? 0, pages = result ? Math.max(1,Math.ceil(count/result.pageSize)) : 1;
  return <section className="ad-results" aria-label="查询结果">
    {!!discussed.length && <header><strong>{showDiscussed?'本次回复提到的 '+discussed.length+' 位达人':'全部查询结果 · '+count+' 条记录'}</strong>
      {message.plan && <button className="ad-link" onClick={()=>{setFull(!full);setPage(null);select([]);}}>{showDiscussed?'查看全部查询结果':'返回本次回复名单'}</button>}</header>}
    {!discussed.length && page!==null && <header><strong>当前资料 · {count} 条记录</strong></header>}
    {(!fail || showDiscussed) && !!selectable.length && <div className="ad-page-tools"><button className="ad-link" disabled={busy} onClick={()=>{
      const next=togglePageChoices(choices,selectable);if(next.error){setSelectionError(next.error);return;}select(next.choices);
    }}>{allSelected?'取消本页':'本页全选'}</button></div>}
    {selectionError && <p role="status">{selectionError}</p>}
    {!showDiscussed && fail ? <p role="alert">{fail.message} <button className="ad-link" onClick={()=>void (page===null?snapshot:live).refetch()}>重试</button></p>
      : !showDiscussed && !result ? <p role="status">{page===null && !message.result && snapshot.isSuccess ? '这条历史回复没有保存结果。' : '正在读取结果…'}</p>
      : !visible.length ? <p>没有符合条件的记录。可以调整要求，再问一次。</p>
      : <ul className="ad-rows">{visible.map(row=><li key={row.key}>{row.id ? <input type="checkbox" aria-label={'选择 '+row.name} checked={selectedIds.has(row.id)} disabled={busy||!selectedIds.has(row.id)&&choices.length>=100} onChange={()=>toggle({id:row.id!,name:row.name})}/> : <span className="ad-check-space"/>}
          <div><strong>{row.name}</strong>{row.details && <small>{row.details}</small>}</div>
          {row.unresolved && <small>身份待核实</small>}</li>)}</ul>}
    {!showDiscussed && result && pages>1 && <nav className="ad-result-pages" aria-label="查询结果分页">{page===null
      ? <button className="ad-link" onClick={()=>setPage(2)}>按当前资料查看下一页 <ChevronRight size={14}/></button>
      : <><button aria-label="上一页" disabled={result.page<=1} onClick={()=>setPage(result.page-1)}><ChevronLeft size={15}/></button><span>{result.page} / {pages}</span><button aria-label="下一页" disabled={result.page>=pages} onClick={()=>setPage(result.page+1)}><ChevronRight size={15}/></button></>}
    </nav>}
    {showDiscussed && onTag && !choices.length && discussed.length<=100 && <div className="ad-selection"><Button size="sm" onClick={()=>onTag(discussed)}>核对这{discussed.length}位达人的打标账号</Button></div>}
    {!showDiscussed && onTag && !!verifiedChoices.length && !choices.length && <div className="ad-selection">{verifiedChoices.length>1 && <span>已核对 {verifiedChoices.length} 位达人</span>}<Button size="sm" onClick={()=>onTag(verifiedChoices)}>核对打标账号</Button></div>}
    {!!choices.length && <div className="ad-selection"><span>已选 {choices.length} 位</span><button onClick={()=>{select([]);pending.current=undefined;}}>清空</button>
      {onTag && <Button size="sm" variant="outline" onClick={()=>onTag(choices)}>AI 打标</Button>}
      <Button size="sm" disabled={readonlyProject} onClick={()=>{setError('');setConfirm(true);}}>加入项目</Button></div>}
    {saved && <p role="status" className="ad-receipt"><Check size={15}/>新增 {saved.receipt.addedCount} 位，已有 {saved.receipt.existingCount} 位 <Link to={candidateReceiptUrl(saved.projectId,saved.receipt)}>查看项目名单</Link></p>}
    <Dialog open={confirm} onOpenChange={open=>{if(!submitting.current)setConfirm(open);}}><DialogContent><DialogHeader><DialogTitle>加入项目</DialogTitle>
      <DialogDescription>请核对这 {choices.length} 位达人的加入项目。</DialogDescription></DialogHeader>
      {projects.error ? <p role="alert">{projects.error.message} <button className="ad-link" onClick={()=>void projects.refetch()}>重试</button></p>
      :projects.isLoading ? <p role="status">正在读取项目…</p> : projectId ? <strong>{project?.name ?? '原项目不可用'}{project?.status==='archived' && '（已归档）'}</strong>
      : <label className="grid gap-2 text-sm">目标项目<select className="rounded-md border px-3 py-2" value={target} disabled={busy} onChange={e=>{setTarget(e.target.value);pending.current=undefined;setError('');}}>
        <option value="">请选择项目</option>{projects.data?.filter(p=>p.status!=='archived').map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
      <ul className="max-h-40 overflow-auto text-sm">{choices.map(c=><li className="py-1" key={c.id}>{c.name}</li>)}</ul>
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      <DialogFooter><Button variant="outline" disabled={busy} onClick={()=>setConfirm(false)}>返回结果</Button>
        <Button disabled={readonlyProject || !project || project.status==='archived' || busy} onClick={()=>void join()}>{busy?'正在加入…':'确认加入'}</Button></DialogFooter>
    </DialogContent></Dialog>
  </section>;
}
