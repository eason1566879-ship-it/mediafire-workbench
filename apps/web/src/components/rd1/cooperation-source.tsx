import type { Cooperation, ContentType, Delivery } from '@/lib/rd1-api';
import { formatMoney } from '@/lib/rd1-money';

export type SourceRecord = {
  id: string; kind: 'cooperation'|'submission'; projectName: string|null; period: string|null;
  priceCents: number|null; format: string|null; rebate: number|null;
  accountId: string|null; accountName: string|null; sheet: string; rowNo: number;
};
export type CooperationDetail = Cooperation & {
  progressLabel?: string;
  sourceContext?: { matches: SourceRecord[]; recent: SourceRecord[]; suggestedId: string|null };
};
export function sourceSuggestion(c: CooperationDetail) {
  const source=c.sourceContext?.matches.find(r=>r.id===c.sourceContext?.suggestedId);
  return source && (!c.deliverables.some(d=>!d.cancelled && d.accountId && d.accountId!==source.accountId)) ? source : undefined;
}
export function sourceFormat(format: string|null|undefined): ContentType|undefined {
  const content: Record<string,ContentType>={'图文':'image_text','视频':'video','直播':'live','报备图文':'image_text','非报备图文':'image_text','报备视频':'video','非报备视频':'video'};
  return content[format?.trim()??''];
}
export function quoteFromSource(c: CooperationDetail, scope: Delivery[]) {
  const source=sourceSuggestion(c), d=scope[0];
  if (!source || source.kind!=='cooperation' || source.priceCents===null || scope.length!==1 ||
      d.quantity!==1 || !d.accountId || d.accountId!==source.accountId || sourceFormat(source.format)!==d.contentType) return;
  return {deliveryId:d.id,price:(source.priceCents/100).toString(),source};
}
function RecordLine({record:r,onUse}:{record:SourceRecord;onUse?:(r:SourceRecord)=>void}) {
  return <li className="py-2">
    <div className="flex flex-wrap items-baseline justify-between gap-x-3"><span>{r.projectName??'项目未填写'}</span>
      {r.priceCents!==null&&<span>{r.kind==='cooperation'?'合作':'提报'}裸价 {formatMoney(r.priceCents)}</span>}</div>
    <div className="mt-1 text-xs text-muted-foreground">{[r.period,r.accountName,r.format,r.sheet+' · 第 '+r.rowNo+' 行'].filter(Boolean).join(' · ')}</div>
    {onUse && (r.accountId||sourceFormat(r.format))&&<button type="button" className="mt-1 text-xs text-primary" onClick={()=>onUse(r)}>用此记录填写合作范围</button>}
  </li>;
}
export function CooperationSource({cooperation:c,onUse}:{cooperation:CooperationDetail;onUse?:(r:SourceRecord)=>void}) {
  const info=c.sourceContext;
  if (!info || (!info.matches.length&&!info.recent.length)) return null;
  return <section className="rounded-md border bg-card px-4 py-3 text-sm">
    {info.matches.length>0&&<><h3 className="font-medium">飞书同名项目记录</h3>
      <ul className="divide-y">{info.matches.map(r=><RecordLine key={r.id} record={r} onUse={onUse}/>)}</ul></>}
    {!!info.recent.length&&<details open={info.recent.length===1&&!info.matches.length}><summary className="cursor-pointer text-muted-foreground">近期合作与提报参考</summary>
      <ul className="divide-y">{info.recent.map(r=><RecordLine key={r.id} record={r} onUse={onUse}/>)}</ul></details>}
  </section>;
}
