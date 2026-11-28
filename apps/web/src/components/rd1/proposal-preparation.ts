import type {Cooperation,TaxBasis} from '@/lib/rd1-api';

export type ProposalDraftItem={cooperationId:string;deliverableIds:string[];price:string;tax:TaxBasis;zero:string};
export function prepareProposal(cooperations:Cooperation[],selectedCreatorIds?:string[]){
 const ids=[...new Set(selectedCreatorIds??cooperations.map(c=>c.creatorId))];
 return ids.map(creatorId=>{
  const records=cooperations.filter(c=>c.creatorId===creatorId);
  return {creatorId,creatorName:records[0]?.creatorName??'达人资料暂不可用',cooperations:records,ready:records.filter(c=>!c.archived&&c.deliverables.some(d=>!d.cancelled))};
 });
}
export function proposalScopeItems(cooperations:Cooperation[],selected:Record<string,string[]>):ProposalDraftItem[]{
 return cooperations.filter(c=>!c.archived).flatMap(c=>{
  const deliverableIds=[...new Set(selected[c.id]??[])].filter(id=>c.deliverables.some(d=>d.id===id&&!d.cancelled));
  return deliverableIds.length?[{cooperationId:c.id,deliverableIds,price:'',tax:'unknown' as const,zero:''}]:[];
 });
}
export function restoreProposalScopes(raw:string|null|undefined,cooperations:Cooperation[]):Record<string,string[]>{
 try{
  if(!raw||raw.length>100000)return {};
  const input:unknown=JSON.parse(raw);
  if(!input||typeof input!=='object'||Array.isArray(input))return {};
  const selected:Record<string,string[]>={};
  for(const [key,value] of Object.entries(input))if(Array.isArray(value))selected[key]=value.filter((id):id is string=>typeof id==='string');
  return Object.fromEntries(proposalScopeItems(cooperations,selected).map(item=>[item.cooperationId,item.deliverableIds]));
 }catch{return {};}
}
export function proposalSaveIssue(name:string,items:ProposalDraftItem[],cooperations:Cooperation[]):string{
 if(!name.trim())return '请填写提报批次名称。';
 if(!items.length||items.some(i=>!i.deliverableIds.length))return '请为每一组选择至少一项合作范围。';
 const selected=new Set<string>();
 for(const item of items){
  const c=cooperations.find(c=>c.id===item.cooperationId);
  if(!c||c.archived||item.deliverableIds.some(id=>!c.deliverables.some(d=>d.id===id&&!d.cancelled)))return '合作范围已变化，请重新核对所选范围。';
  for(const id of item.deliverableIds){const key=`${item.cooperationId}:${id}`;if(selected.has(key))return '同一合作范围不能重复放入不同价格组，请调整勾选。';selected.add(key);}
 }
 return '';
}
export function safeProjectReturn(raw:string|null|undefined,projectId:string){
 const fallback=`/projects/${encodeURIComponent(projectId)}`;
 if(!raw||!raw.startsWith('/')||raw.startsWith('//')||raw.includes('\\'))return fallback;
 try{const url=new URL(raw,'http://creatordesk.local');return url.origin==='http://creatordesk.local'&&url.pathname===fallback?url.pathname+url.search:fallback;}catch{return fallback;}
}
export function proposalPreparationUrl(projectId:string,rawReturn:string|undefined,selectedCreatorIds:string[]|undefined,items:ProposalDraftItem[]):string{
 const url=new URL(safeProjectReturn(rawReturn,projectId),'http://creatordesk.local');
 url.searchParams.set('tab','commerce');url.searchParams.set('prepare',selectedCreatorIds===undefined?'all':'1');
 // In all-project mode the roster selection is unrelated and must stay intact.
 if(selectedCreatorIds!==undefined)url.searchParams.set('selectedCreators',JSON.stringify([...new Set(selectedCreatorIds)]));
 url.searchParams.set('proposalScopes',JSON.stringify(Object.fromEntries(items.map(item=>[item.cooperationId,item.deliverableIds]))));
 return url.pathname+url.search;
}

type FeedbackItem = {deliverableIds:string[];perDeliverable:Record<string,{feedback:string}>};
export function approvedScopes(item:FeedbackItem,cooperation:Cooperation):string[] {
 const available=new Set(cooperation.deliverables.filter(d=>!d.cancelled&&!d.locked).map(d=>d.id));
 return item.deliverableIds.filter(id=>available.has(id)&&item.perDeliverable[id]?.feedback==='approved');
}

export function confirmationLink(cooperationId:string,returnTo:string,batchId?:string,itemId?:string) {
 const params=new URLSearchParams({tab:'commerce',returnTo});
 if(batchId&&itemId){params.set('fromBatch',batchId);params.set('fromItem',itemId);}
 return `/cooperations/${encodeURIComponent(cooperationId)}?${params}`;
}

type QuoteCandidate={
 id:string; status:string; validUntil:string|null; taxBasis:TaxBasis; deliverableIds:string[];
 adoptedDeliverableIds:string[]; pricingMode:'package'|'itemized';
};
export function quoteUsable(q:QuoteCandidate,today:string){
 return q.status==='valid' && q.taxBasis!=='unknown' && (!q.validUntil||q.validUntil>=today);
}

/** Only dates, status and range can be checked locally. Final identity, conditions and evidence use server validation. */
export function adoptedScopeGroups(quotes:QuoteCandidate[],eligibleIds:string[],today:string){
 const allowed=new Set(eligibleIds);
 return quotes.filter(q=>quoteUsable(q,today)).flatMap(q=>{
  const ids=q.adoptedDeliverableIds.filter(id=>allowed.has(id));
  if(!ids.length || q.pricingMode==='package' && !q.deliverableIds.every(id=>ids.includes(id)))return [];
  return [{quoteId:q.id,deliverableIds:ids}];
 });
}

export function feedbackTerms(batchId:string,item:FeedbackItem & {id:string;clientPriceCents:number|null;clientTaxBasis:TaxBasis},ids:string[]){
 const exact=ids.length>0&&ids.length===item.deliverableIds.length&&ids.every(id=>item.deliverableIds.includes(id)&&item.perDeliverable[id]?.feedback==='approved');
 if(!exact||item.clientPriceCents===null||item.clientTaxBasis==='unknown')return {price:'',tax:'unknown' as TaxBasis,feedbackRef:''};
 return {price:String(item.clientPriceCents/100),tax:item.clientTaxBasis,feedbackRef:`${batchId}|${item.id}`};
}
