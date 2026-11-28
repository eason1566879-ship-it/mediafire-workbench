import {useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {Link} from 'react-router-dom';
import {rd1,type Cooperation} from '@/lib/rd1-api';
import {formatMoney} from '@/lib/rd1-money';
import {approvedScopes,confirmationLink} from './proposal-preparation';
import {contentLabels} from './projects-page';
import type {Batch} from './commerce';

interface Props {
 projectId:string;
 cooperations:Cooperation[];
 readonly:boolean;
 returnTo:string;
}

export function ProjectConfirmation({projectId,cooperations,readonly,returnTo}:Props){
 const [otherId,setOtherId]=useState('');
 const batches=useQuery({queryKey:['rd1','confirmation-batches',projectId],queryFn:()=>rd1<Batch[]>(`/projects/${encodeURIComponent(projectId)}/batches`),staleTime:0});
 const byId=new Map(cooperations.map(c=>[c.id,c]));
 const pending=(batches.data??[]).filter(b=>b.status==='submitted').flatMap(batch=>batch.items.flatMap(item=>{
  const c=byId.get(item.cooperationId);
  if(!c)return [];
  const ids=approvedScopes(item,c);
  return ids.length?[{batch,item,c,ids}]:[];
 }));
 const confirmed=cooperations.filter(c=>{
  const summary=(c as Cooperation & {workSummary?:{hasConfirmation:boolean}}).workSummary;
  return summary?.hasConfirmation??c.deliverables.some(d=>d.locked&&!d.cancelled);
 });
 const empty=!batches.isLoading&&!batches.error&&!pending.length&&!confirmed.length;
 return <section className="space-y-3">
  {empty?<div className="rounded-lg border bg-card px-5 py-6"><h2 className="font-semibold">{readonly?'暂无历史合作确认':'暂无待核对或已确认的合作'}</h2>{!readonly&&<p className="mt-1 text-sm text-muted-foreground">在客户提报中记录通过的反馈后，可在这里核对合作范围和报价。</p>}</div>:<>
  <section className="rounded-lg border bg-card">
   <header className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"><h2 className="font-semibold">已通过，待核对</h2><span className="text-xs text-muted-foreground">{pending.length} 组</span></header>
   {batches.isLoading?<p role="status" className="p-5">正在读取提报反馈…</p>:batches.error?<div role="alert" className="p-4">{batches.error.message} <button className="text-primary" onClick={()=>batches.refetch()}>重新读取</button></div>:
    pending.length?<div className="divide-y">{pending.map(({batch,item,c,ids})=><article key={item.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
     <div><strong>{item.snapshot?.creatorDisplayName??c.creatorName} · 第 {c.sequence} 次合作</strong><p className="text-sm">{ids.map(id=>{
      const d=c.deliverables.find(d=>d.id===id)!;
      const snap=item.snapshot?.scope?.find(d=>d.deliverableId===id);
      return `${snap?.accountNickname||'账号待核对'} · ${contentLabels[d.contentType]} × ${snap?.quantity??d.quantity}`;
     }).join('、')}</p><p className="text-xs text-muted-foreground">{batch.name} · 原组对客价 {formatMoney(item.clientPriceCents)}{ids.length<item.deliverableIds.length?' · 仅部分范围待核对，须重新核定价格':''}</p></div>
     <Link className="text-sm text-primary underline" to={confirmationLink(c.id,returnTo,batch.id,item.id)}>{readonly?'查看合作与依据':'核对这组范围'}</Link>
    </article>)}</div>:<p className="p-5 text-sm text-muted-foreground">暂无待核对的已通过范围。已发送的提报批次可逐项记录客户反馈。</p>}
  </section>
  <section className="rounded-lg border bg-card"><h2 className="border-b px-4 py-3 font-semibold">已确认合作</h2>
   {confirmed.length?<div className="divide-y">{confirmed.map(c=><div key={c.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
    <span>{c.creatorName} · 第 {c.sequence} 次 · {c.title}</span><Link className="text-sm text-primary underline" to={confirmationLink(c.id,returnTo)+'#confirmation-history'}>查看确认记录</Link>
   </div>)}</div>:<p className="p-5 text-sm text-muted-foreground">项目内还没有有效的合作确认。</p>}
  </section>
  </>}
  {cooperations.length>0&&<details className="rounded-lg border bg-card px-4 py-3"><summary className="cursor-pointer font-medium">{readonly?'查看其他合作记录':'从外部同意记录或其他合作进入'}</summary>
   <div className="mt-3 flex flex-wrap items-center gap-3"><select aria-label="选择本次合作" className="rounded-md border bg-card px-3 py-2" value={otherId} onChange={e=>setOtherId(e.target.value)}><option value="">请选择具体合作</option>{cooperations.map(c=><option key={c.id} value={c.id}>{c.creatorName} · 第 {c.sequence} 次 · {c.title}</option>)}</select>
   {byId.has(otherId)&&<Link className="text-sm text-primary underline" to={confirmationLink(otherId,returnTo)}>查看报价与确认</Link>}</div>
  </details>}
 </section>;
}
