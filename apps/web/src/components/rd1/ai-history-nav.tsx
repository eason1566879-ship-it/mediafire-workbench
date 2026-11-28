import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { rd1 } from '@/lib/rd1-api';
import type { ReviewTaskSummary } from '../../../../server/src/domain/content-review-contracts';
import type { AiAnalysisRun } from '../../../../server/src/domain/ai-workspace-contracts';
import type { TagRun } from '../../../../server/src/domain/tagging-contracts';
import { resourceTaskReturn, safeTaskReturn } from './task-return';

const labels = {
  tagging: '账号打标记录',
  analysis: '项目条件分析记录',
  review: '逐篇复核记录',
};
type HistoryKind = keyof typeof labels;

// The history pages share the same cache entries as their individual result lists.
export function accountHistoryQuery(projectId: string) {
  const query = projectId ? '?projectId=' + encodeURIComponent(projectId) : '';
  return { queryKey: ['rd1', 'tagging-runs', projectId], queryFn: () => rd1<TagRun[]>('/tagging/runs' + query) };
}
export function conditionHistoryQuery(projectId: string) {
  const query = projectId ? '?projectId=' + encodeURIComponent(projectId) : '';
  return { queryKey: ['analysis-runs', projectId], queryFn: () => rd1<AiAnalysisRun[]>('/ai-workspace/runs' + query) };
}
export const reviewHistoryQuery = {
  queryKey: ['content-review', 'tasks'],
  queryFn: () => rd1<ReviewTaskSummary[]>('/content-review/tasks'),
};

export function historyDestinations(origin: string, projectId: string) {
  const returnTo = safeTaskReturn(origin) ?? '/resources';
  const query = new URLSearchParams({projectId, returnTo});
  const projectPath = '/projects/' + encodeURIComponent(projectId);
  const account = new URL(
    projectId ? (returnTo.split('?')[0] === projectPath ? returnTo : projectPath) : resourceTaskReturn(returnTo, false),
    'http://localhost',
  );
  if (projectId) account.searchParams.set('tab', 'roster');
  account.searchParams.set('tagging','1');
  account.searchParams.set('tagMode','history');
  account.searchParams.delete('tagRun');
  account.searchParams.set('historyReturn',returnTo);
  return {
    tagging: account.pathname + account.search,
    analysis: '/resources/ai?' + new URLSearchParams([...query, ['tab','tagging'], ['run',''], ['history','1']]),
    review: '/resources/content-review?' + new URLSearchParams([...query, ['history','1']]),
  };
}

export function AiHistoryNav({current, origin, projectId = ''}: {
  current: HistoryKind; origin: string; projectId?: string;
}) {
  const options = {staleTime: 15_000, retry: false};
  const account = useQuery({...accountHistoryQuery(projectId), ...options});
  const analysis = useQuery({...conditionHistoryQuery(projectId), ...options});
  const review = useQuery({...reviewHistoryQuery, ...options});
  const targets = historyDestinations(origin, projectId);
  const counts = {
    tagging: account.data?.length,
    analysis: analysis.data?.length,
    review: review.data?.filter(task => !projectId || task.projectId === projectId).length,
  };
  const errors = {tagging: account.isError, analysis: analysis.isError, review: review.isError};
  return <nav aria-label={projectId ? '本项目的 AI 任务记录' : '全部 AI 任务记录'} className="flex flex-wrap items-center gap-2">
    {(Object.keys(labels) as HistoryKind[]).map(kind => {
      const count = errors[kind] ? '数量未读到' : counts[kind] ?? '读取中';
      const label = <>{labels[kind]} <span className="tabular-nums">· {count}</span></>;
      return kind === current
        ? <span key={kind} aria-current="page" className="rounded-md bg-primary/10 px-3 py-2 text-sm font-medium text-primary">{label}</span>
        : <Link key={kind} to={targets[kind]} className="rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground">{label}</Link>;
    })}
  </nav>;
}
