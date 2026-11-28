import {useEffect,useRef,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {Button} from '@/components/ui/button';
import {ApiError} from '@/lib/api/client';
import {rd1,requestKey} from '@/lib/rd1-api';
import type {ProjectTagPickerResult} from '../../../../server/src/domain/tagging-contracts';
import type {CandidateReceipt} from './resource-return';

function usePicker(projectId:string,tag:string,page:number){
 return useQuery({
  queryKey:['rd1','project-tag-picker',projectId,tag,page],
  queryFn:()=>rd1<ProjectTagPickerResult>(`/projects/${encodeURIComponent(projectId)}/tag-picker?${new URLSearchParams({tag,page:String(page)})}`),
  retry:false,
 });
}

function TagSelect({tag,options,onChange,disabled=false,placeholder='按 AI 标签找人'}:{
 tag:string;options:ProjectTagPickerResult['options'];onChange:(tag:string)=>void;disabled?:boolean;placeholder?:string;
}){
 return <select aria-label="按 AI 标签找人" value={tag} disabled={disabled} onChange={e=>onChange(e.target.value)} className="h-9 max-w-full rounded-md border bg-card px-3 text-sm disabled:text-muted-foreground">
  <option value="">{placeholder}</option>
  {tag&&!options.some(o=>o.label===tag)&&<option value={tag}>{tag}</option>}
  {options.map(o=><option key={o.label} value={o.label}>{o.label}（{o.count} 位）</option>)}
 </select>;
}

export function ProjectTagSelect({projectId,onChange}:{projectId:string;onChange:(tag:string)=>void}){
 const query=usePicker(projectId,'',1);
 if(query.isError)return <Button size="sm" variant="outline" onClick={()=>query.refetch()}>重新读取 AI 标签</Button>;
 const options=query.data?.options??[];
 return <TagSelect tag="" options={options} onChange={onChange} disabled={!options.length}
  placeholder={query.data&&!options.length?'全库暂无 AI 标签':'按 AI 标签找人'}/>;
}

export function ProjectTagPicker({projectId,tag,onTag,onChanged,readonly=false}:{
 projectId:string;tag:string;onTag:(tag:string)=>void;onChanged:()=>void;readonly?:boolean;
}){
 const [page,setPage]=useState(1),query=usePicker(projectId,tag,page),cache=useQueryClient();
 const [selected,setSelected]=useState<string[]>([]),[pending,setPending]=useState(false);
 const [receipt,setReceipt]=useState<CandidateReceipt|null>(null),[error,setError]=useState('');
 const command=useRef<{creatorIds:string[];idempotencyKey:string}|null>(null),submitting=useRef(false);
 const result=query.data,rows=result?.items??[];
 const pages=result?Math.max(1,Math.ceil(result.total/result.pageSize)):1;
 const visiblePage=result?.page??page;
 const onPage=new Set(rows.map(row=>row.creatorId));
 const offPage=selected.filter(id=>!onPage.has(id)).length;
 useEffect(()=>{
  // An attempted write keeps its exact payload until a receipt or an explicit change.
  if(!result||command.current)return;
  const members=new Set(result.items.filter(row=>row.inProject).map(row=>row.creatorId));
  setSelected(previous=>{
   const next=result.total?previous.filter(id=>!members.has(id)):[];
   return next.length===previous.length?previous:next;
  });
 },[result]);
 function choose(id:string,checked:boolean){
  if(submitting.current)return;
  setReceipt(null);setError('');command.current=null;
  setSelected(old=>checked?[...new Set([...old,id])].slice(0,100):old.filter(x=>x!==id));
 }
 async function join(){
  if(submitting.current||!selected.length||readonly)return;
  submitting.current=true;setPending(true);setError('');
  const attempt=command.current??{creatorIds:[...selected],idempotencyKey:requestKey()};
  command.current=attempt;
  try{
   const saved=await rd1<CandidateReceipt>(`/projects/${encodeURIComponent(projectId)}/candidate-receipt`,{...attempt,sourceTag:tag});
   command.current=null;setReceipt(saved);setSelected([]);onChanged();
   await cache.invalidateQueries({queryKey:['rd1','project-tag-picker',projectId]});
  }catch(e){
   if(e instanceof ApiError&&e.status===409){
    command.current=null;setSelected([]);setError(e.message+' 请重新勾选。');
    await cache.invalidateQueries({queryKey:['rd1','project-tag-picker',projectId]});
   }else{
    setError(e instanceof ApiError?e.message:'未收到加入回执。可用当前名单重试。');
   }
  }finally{submitting.current=false;setPending(false);}
 }
 return <section aria-label="按标签查找资源库达人" className="overflow-hidden rounded-lg border bg-card">
  <header className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
   <h2 className="font-semibold">资源库 · {tag}</h2>
   <div className="flex flex-wrap items-center gap-2"><TagSelect tag={tag} options={result?.options??[]} onChange={onTag} disabled={pending}/>
    <Button size="sm" variant="outline" disabled={pending} onClick={()=>onTag('')}>返回项目名单</Button></div>
  </header>
  {result&&<div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm">
   <span className="text-muted-foreground" role="status">全库 {result.total} 位 · 已在本项目 {result.inProject} 位</span>
   {!!selected.length&&<div className="ml-auto flex flex-wrap items-center gap-3"><span>已选 {selected.length} 位{offPage>0&&`（含页外 ${offPage} 位）`}</span>
    <Button size="sm" disabled={pending} variant="ghost" onClick={()=>{command.current=null;setSelected([]);setError('');}}>清空选择</Button>
    <Button size="sm" disabled={pending||readonly||query.isError} onClick={()=>void join()}>{pending?'正在加入…':'加入本项目'}</Button></div>}
  </div>}
  {error&&<p role="alert" className="px-4 pb-3 text-sm text-destructive">{error}</p>}
  {receipt&&<p role="status" className="px-4 pb-3 text-sm font-medium">新增 {receipt.addedCount} 位，已有 {receipt.existingCount} 位</p>}
  {query.isError?<div role="alert" className="flex items-center gap-2 p-4 text-sm">资源库标签读取失败。<Button size="sm" variant="outline" onClick={()=>query.refetch()}>重试</Button></div>
   :!result?<p role="status" className="p-6 text-sm">正在查找资源库达人…</p>
   :!rows.length?<p className="border-t p-6 text-sm text-muted-foreground">当前没有带「{tag}」标签的达人。</p>
   :<ul className="divide-y border-t">{rows.map(row=><li key={row.creatorId} className="flex items-center gap-3 px-4 py-3">
     <input type="checkbox" aria-label={`选择 ${row.creatorName}`} checked={selected.includes(row.creatorId)}
      disabled={readonly||pending||row.inProject||!selected.includes(row.creatorId)&&selected.length>=100}
      onChange={e=>choose(row.creatorId,e.target.checked)}/>
     <div className="min-w-0 flex-1"><p className="break-words text-sm font-semibold">{row.creatorName}</p>
      {row.accounts.map(account=><p key={account.accountId} className="mt-1 break-words text-xs text-muted-foreground">
       {(row.accounts.length>1||account.accountName!==row.creatorName)&&account.accountName+' · '}{account.tags.join('、')}
      </p>)}</div>
     {row.inProject&&<span className="shrink-0 text-xs text-muted-foreground">已在本项目</span>}
    </li>)}</ul>}
  {selected.length>=100&&<p className="px-4 py-2 text-xs">每次最多加入 100 位达人。</p>}
  {pages>1&&<nav aria-label="标签结果分页" className="flex items-center justify-end gap-3 border-t p-3 text-sm">
   <Button size="sm" variant="outline" disabled={pending||visiblePage<=1} onClick={()=>setPage(visiblePage-1)}>上一页</Button>
   <span>{visiblePage} / {pages}</span>
   <Button size="sm" variant="outline" disabled={pending||visiblePage>=pages} onClick={()=>setPage(visiblePage+1)}>下一页</Button>
  </nav>}
 </section>;
}
