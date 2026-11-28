import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { rd1 } from '@/lib/rd1-api';
import { Button } from '@/components/ui/button';
import { contentLabels } from './projects-page';
import { CooperationCommerce } from './commerce';
import { EntityFields } from './entity-fields';
import type { CooperationDetail } from './cooperation-source';

interface CommunicationRecord {
  id: string;
  summary: string;
  occurredAt: string;
  contactName: string | null;
  channel: string | null;
}

export function CooperationPage() {
  const { cooperationId = '' } = useParams();
  const [params] = useSearchParams();
  const { hash } = useLocation();
  const base = '/cooperations/' + encodeURIComponent(cooperationId);
  const query = useQuery({
    queryKey: ['rd1', 'cooperation', cooperationId],
    queryFn: () => rd1<CooperationDetail>(base),
  });
  const history = useQuery({
    queryKey: ['rd1', 'followups', cooperationId],
    queryFn: () => rd1<CommunicationRecord[]>(base + '/followups'),
    enabled: !!query.data,
  });
  if (query.isLoading) return <p role="status" className="p-7">正在读取历史合作…</p>;
  if (query.error || !query.data) return <div className="p-7" role="alert">历史合作读取失败。<Button variant="link" onClick={() => query.refetch()}>重试</Button></div>;
  const c = query.data;
  const project = '/projects/' + encodeURIComponent(c.projectId) + '?tab=sheets';
  const title = c.title && c.title !== `第${c.sequence}次合作` ? c.title : `第 ${c.sequence} 次合作`;
  return <div className="mx-auto max-w-5xl p-5 sm:p-8 space-y-5">
    <Link className="inline-flex items-center gap-1 text-sm text-muted-foreground" to={project}><ArrowLeft size={15}/>返回项目进展</Link>
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div><p className="text-sm text-muted-foreground">历史合作记录</p><h1 className="text-2xl font-semibold mt-1">{c.creatorName} · {title}</h1></div>
      <Button asChild><Link to={project + '&q=' + encodeURIComponent(c.creatorName)}>查看提号进展</Link></Button>
    </header>
    <section className="rounded-lg border bg-card p-5" aria-labelledby="history-title"><h2 id="history-title" className="font-semibold">历史沟通</h2>
      {history.isLoading ? <p role="status" className="pt-3">正在读取记录…</p> : history.error ?
        <p role="alert">沟通记录读取失败。<Button variant="link" onClick={() => history.refetch()}>重新读取</Button></p> :
        history.data?.length ? <ul className="divide-y">{history.data.map(h => <li className="py-3" key={h.id}>
          <p className="text-xs text-muted-foreground">{[new Date(h.occurredAt).toLocaleString('zh-CN'), h.contactName, h.channel].filter(Boolean).join(' · ')}</p>
          <p className="mt-1 whitespace-pre-wrap">{h.summary}</p></li>)}</ul> : <p className="pt-3 text-sm text-muted-foreground">暂无历史沟通记录。</p>}
    </section>
    {c.nextAction && <details className="rounded-lg border bg-card p-4">
      <summary className="cursor-pointer">历史跟进安排</summary>
      <p className="mt-3 text-sm">{c.nextAction.text}{c.nextAction.dueAt && ' · ' + c.nextAction.dueAt.slice(0, 10)}</p>
    </details>}
    {c.deliverables.length > 0 && <details className="rounded-lg border bg-card p-4" open={params.get('tab') === 'scope'}>
      <summary className="cursor-pointer">历史合作范围 · {c.deliverables.length} 项</summary>
      {c.deliverables.map(d => <div key={d.id} className="mt-3 border-t pt-3 text-sm">
        <p>{contentLabels[d.contentType]} × {d.quantity}{d.cancelled && ' · 已取消'}</p>
        {d.intendedSchedule && <p>拟定档期　{d.intendedSchedule}</p>}{d.conditions && <p>{d.conditions}</p>}
      </div>)}</details>}
    <details className="rounded-lg border bg-card p-4" open={params.get('tab') === 'commerce' || params.has('confirmation') || hash === '#confirmation-history'}>
      <summary className="cursor-pointer">历史报价与确认</summary><div className="mt-4">
        <CooperationCommerce key={c.id} cooperation={c} readonly onChange={() => query.refetch()}/>
      </div></details>
    <EntityFields entityType="opportunity" entityId={c.opportunityId} title="历史补录资料"/>
    <Link className="inline-block text-sm text-primary" to={'/resources/' + encodeURIComponent(c.creatorId)}>查看达人档案</Link>
  </div>;
}
