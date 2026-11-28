import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { rd1, requestKey, type Cooperation, type FollowupInput, type Resource, type TaxBasis } from '@/lib/rd1-api';
import { parseMoney } from '@/lib/rd1-money';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useDirtyProtection, contentLabels } from './projects-page';
import { AiAssistance } from './ai-assistance';

type ActionChoice = FollowupInput['actionDecision'] | 'completeThenPlan';
export function followupDecision(choice:ActionChoice,text:string,dueAt:string):Pick<FollowupInput,'actionDecision'|'nextAction'>{
 if(choice==='completeThenPlan'||choice==='replace'){
   if(!text.trim())throw new Error('请填写新动作内容。');
   return {actionDecision:choice==='completeThenPlan'?'complete':'replace',nextAction:{text:text.trim(),dueAt:dueAt||null}};
 }
 return {actionDecision:choice};
}
type History={id:string;summary:string;occurredAt:string;contactName:string|null;channel:string|null};
export function FollowupDrawer({cooperation:opened,projectName,onClose,onSaved}:{cooperation:Cooperation;projectName?:string;onClose:()=>void;onSaved:()=>void}){
 const [cooperation,setCooperation]=useState(opened),[conflict,setConflict]=useState(false),[needsReview,setNeedsReview]=useState(false);
 const [summary,setSummary]=useState(''),[decision,setDecision]=useState<ActionChoice>('keep'),[action,setAction]=useState(cooperation.nextAction?.text??''),[due,setDue]=useState(cooperation.nextAction?.dueAt?.slice(0,10)??''),[contact,setContact]=useState(cooperation.primaryContactId??''),[channel,setChannel]=useState(''),[occurred,setOccurred]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[dirty,setDirty]=useState(false);
 const last=useRef({payload:'',key:requestKey()});useDirtyProtection(dirty);
 const [quoteEnabled,setQuoteEnabled]=useState(false),[quoteProvider,setQuoteProvider]=useState(''),[quotePrice,setQuotePrice]=useState(''),[quoteTax,setQuoteTax]=useState<TaxBasis>('unknown'),[quoteScope,setQuoteScope]=useState<string[]>([]),[zeroReason,setZeroReason]=useState('');
 const resource=useQuery({queryKey:['rd1','resource',cooperation.creatorId],queryFn:()=>rd1<Resource&{relationships:{contactId:string|null;contactName:string|null;active:boolean}[]}>(`/resources/${cooperation.creatorId}`)});
 const history=useQuery({queryKey:['rd1','followups',cooperation.id],queryFn:()=>rd1<History[]>(`/cooperations/${cooperation.id}/followups`)});
 const contacts=Array.from(new Map((resource.data?.relationships??[]).filter(r=>r.contactId).map(r=>[r.contactId!,r.contactName])).entries());
 const close=()=>{if(!busy&&(!dirty||window.confirm('跟进内容尚未保存，确定关闭吗？')))onClose();};
 function chooseAction(next:ActionChoice){
   setDecision(next);
   if(next==='completeThenPlan'){setAction('');setDue('');}
   if(next==='replace'){setAction(cooperation.nextAction?.text??'');setDue(cooperation.nextAction?.dueAt?.slice(0,10)??'');}
 }
 async function refreshConflict(){
   setBusy(true);setError('');
   try{
     const latest=await rd1<Cooperation>(`/cooperations/${cooperation.id}`);
     setCooperation(latest);setDecision('keep');setContact(latest.primaryContactId??'');
     setQuoteScope(scope=>scope.filter(id=>latest.deliverables.some(d=>d.id===id&&!d.cancelled)));
     setConflict(false);setNeedsReview(!latest.archived);
     setError(latest.archived?'此合作已归档，无法保存。沟通摘要仍可复制。':'已载入最新合作。请核对当前联系人、下一步和报价范围，再保存已保留的沟通摘要。');
     void history.refetch();
   }catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 async function save(e:React.FormEvent){e.preventDefault();if(busy||conflict||needsReview||cooperation.archived)return;setBusy(true);setError('');
  try{const body={summary,...(occurred?{occurredAt:new Date(occurred).toISOString()}:{}),...followupDecision(decision,action,due),contactId:contact||null,channel:channel||undefined,version:cooperation.version,...(quoteEnabled?{quoteDraft:{providerName:quoteProvider,pricingMode:'package',deliverableIds:quoteScope,packageAmountCents:parseMoney(quotePrice),taxBasis:quoteTax,status:'draft',zeroPriceReason:zeroReason||undefined}}:{})};
  const payload=JSON.stringify(body);if(last.current.payload!==payload)last.current={payload,key:requestKey()};
  await rd1(`/cooperations/${cooperation.id}/followups`,{...body,idempotencyKey:last.current.key});setDirty(false);onSaved();onClose();}catch(e){const message=(e as Error).message;setError(message);
    if(e&&typeof e==='object'&&'status' in e&&e.status===409)setConflict(true);}finally{setBusy(false);}}
 return <Sheet open onOpenChange={open=>{if(!open)close();}}><SheetContent className="w-full sm:max-w-[490px] gap-0 bg-card"><SheetHeader className="border-b px-6 py-5"><SheetTitle>记录跟进</SheetTitle><SheetDescription>{projectName??'当前项目'} · {cooperation.creatorName} · 第 {cooperation.sequence} 次合作</SheetDescription>{cooperation.title!==`第${cooperation.sequence}次合作`&&<p className="text-primary">{cooperation.title}</p>}</SheetHeader>
 <form className="flex min-h-0 flex-1 flex-col" onSubmit={save} onChange={()=>setDirty(true)}><fieldset disabled={busy} className="flex-1 min-h-0 overflow-y-auto px-6 py-5 space-y-5">
 {cooperation.archived&&<p className="rounded-md bg-muted p-3">项目已归档，本次合作只读。</p>}
 <label className="block space-y-2 font-medium">这次沟通结果 <span className="text-destructive">*</span><Textarea autoFocus required disabled={cooperation.archived} value={summary} onChange={e=>setSummary(e.target.value)} className="min-h-[110px] font-normal" placeholder="记录对方回复、已确定的条件和仍需确认的事项"/></label>
 <AiAssistance kind="summary" targetVersion={JSON.stringify([cooperation.id,cooperation.version,summary])} disabled={cooperation.archived||busy} onDirty={()=>setDirty(true)} onApply={text=>{setSummary(text);setDirty(true);}}/>
 <details className="rounded-lg border p-4"><summary className="cursor-pointer font-medium">沟通详情</summary><div className="mt-3 grid grid-cols-2 gap-3"><label className="space-y-1">本次联系人<select disabled={cooperation.archived} className="h-9 w-full rounded-md border px-2 bg-card" value={contact} onChange={e=>setContact(e.target.value)}><option value="">未指定</option>{contact&&!contacts.some(([id])=>id===contact)&&<option value={contact}>当前联系人</option>}{contacts.map(([id,name])=><option key={id} value={id}>{name||'未命名联系人'}</option>)}</select></label><label className="space-y-1">沟通渠道<Input disabled={cooperation.archived} placeholder="微信 / 电话 / 邮件" value={channel} onChange={e=>setChannel(e.target.value)}/></label></div>
 <label className="block mt-3">沟通时间（默认现在）<Input type="datetime-local" disabled={cooperation.archived} value={occurred} onChange={e=>setOccurred(e.target.value)}/></label></details>{resource.error&&<p role="alert" className="text-destructive">联系人读取失败：{resource.error.message}</p>}
 <details open={cooperation.nextAction ? true : undefined} className="rounded-lg border p-4 space-y-3"><summary className="cursor-pointer font-medium">下一步</summary><p className="text-xs text-muted-foreground">当前：{cooperation.nextAction?`${cooperation.nextAction.text} · ${cooperation.nextAction.dueAt||'未设置日期'}`:'尚未安排'}</p>
 <select disabled={cooperation.archived} aria-label="下一步处理方式" className="h-9 w-full rounded-md border bg-card px-2" value={decision} onChange={e=>chooseAction(e.target.value as ActionChoice)}><option value="keep">{cooperation.nextAction?'保留原动作':'暂不安排下一步'}</option><option value="replace">{cooperation.nextAction?'改期 / 替换原动作':'安排下一步'}</option>{cooperation.nextAction&&<><option value="complete">仅完成当前动作</option><option value="completeThenPlan">完成并安排新动作</option><option value="cancel">取消当前动作</option></>}</select>
 {(decision==='replace'||decision==='completeThenPlan')&&<><Input disabled={cooperation.archived} required aria-label="下一步内容" value={action} onChange={e=>setAction(e.target.value)} placeholder="例如：向商务确认档期"/><label className="block text-xs text-muted-foreground">到期日期（可留空）<Input disabled={cooperation.archived} type="date" value={due} onChange={e=>setDue(e.target.value)}/></label></>}
 </details><details className="rounded-lg border p-4"><summary className="cursor-pointer font-medium">记录报价草稿</summary><div className="mt-3 space-y-3"><label className="flex gap-2"><input type="checkbox" disabled={cooperation.archived} checked={quoteEnabled} onChange={e=>{
   setQuoteEnabled(e.target.checked);
   const active=cooperation.deliverables.filter(d=>!d.cancelled);
   if(e.target.checked && active.length===1) setQuoteScope([active[0].id]);
 }}/>与本次跟进一起保存报价草稿</label>{quoteEnabled&&<><p className="text-xs text-muted-foreground">只保存草稿，不自动采用。复杂单项报价请到「报价与确认」。</p><label className="block">报价提供方<Input required value={quoteProvider} onChange={e=>setQuoteProvider(e.target.value)} placeholder="本次商务或机构名称"/></label><fieldset className="space-y-1"><legend className="mb-1">本次报价覆盖范围</legend>{cooperation.deliverables.filter(d=>!d.cancelled).map(d=><label className="flex gap-2 text-xs" key={d.id}><input type="checkbox" checked={quoteScope.includes(d.id)} onChange={e=>setQuoteScope(ids=>e.target.checked?[...ids,d.id]:ids.filter(id=>id!==d.id))}/>{contentLabels[d.contentType]} ×{d.quantity}</label>)}{!cooperation.deliverables.filter(d=>!d.cancelled).length&&<p className="text-xs text-destructive">先到合作详情补充范围，再记录报价。</p>}</fieldset><div className="grid grid-cols-2 gap-3"><label>范围总价（元）<Input required value={quotePrice} inputMode="decimal" onChange={e=>setQuotePrice(e.target.value)} placeholder="例如 2600"/></label><label>税口径<select className="h-9 w-full rounded-md border bg-card px-2" value={quoteTax} onChange={e=>setQuoteTax(e.target.value as TaxBasis)}><option value="unknown">待确认</option><option value="inclusive">含税</option><option value="exclusive">未税</option></select></label></div><label className="block text-xs text-muted-foreground">零价 / 置换依据（零价时必填）<Input value={zeroReason} onChange={e=>setZeroReason(e.target.value)}/></label></>}</div></details>
 <details className="text-xs"><summary className="cursor-pointer text-muted-foreground">查看最近沟通记录（{history.data?.length??0}）</summary>{history.isLoading?<p>正在加载…</p>:history.error?<p role="alert">{history.error.message}</p>:(history.data??[]).map(item=><article key={item.id} className="border-b py-3"><p className="text-muted-foreground">{new Date(item.occurredAt).toLocaleString()} · {item.contactName??'未指定联系人'}</p><p className="mt-1 whitespace-pre-wrap">{item.summary}</p></article>)}</details>
 {error&&<p role="alert" className="rounded-md border border-destructive p-3 text-destructive">{error}{conflict&&<Button type="button" variant="outline" className="ml-2" onClick={refreshConflict}>读取最新合作并核对</Button>}</p>}{needsReview&&<label className="flex items-start gap-2"><input type="checkbox" onChange={e=>{if(e.target.checked)setNeedsReview(false);}}/>已核对最新合作、联系人和下一步</label>}</fieldset>
 <div className="border-t px-6 py-4 flex justify-end gap-2"><Button type="button" variant="outline" onClick={close} disabled={busy}>取消</Button><Button disabled={busy||conflict||needsReview||cooperation.archived}>{busy?(conflict?'读取中…':'保存中…'):'保存跟进'}</Button></div></form></SheetContent></Sheet>;
}
