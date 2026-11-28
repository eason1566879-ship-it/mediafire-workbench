import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { ExternalLink, Link2, RefreshCw, Search, Settings2 } from 'lucide-react';
import { projectProgress, progressStageLabels, type ProgressStage } from '../../../../server/src/domain/project-sheet-progress';
import './project-sheet-progress.css';
import type { ProjectSheetRow, ProjectSheetView, ProjectSheetSource } from '../../../../server/src/domain/project-sheet-contracts';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { rd1 } from '@/lib/rd1-api';
import { ProjectSheetConnection } from './project-sheet-connection';

const sheetBase = (id: string) => '/projects/' + encodeURIComponent(id) + '/sheets';
const sheetKey = (id: string) => ['rd1','project-sheets',id];
const refreshInterval = 60_000;
const stages = Object.entries(progressStageLabels) as [ProgressStage,string][];
export function useProjectSheets(id: string) {
  return useQuery({queryKey: sheetKey(id), queryFn: () => rd1<ProjectSheetView>(sheetBase(id)), refetchInterval: refreshInterval});
}
function rowLink(row: ProjectSheetRow) {
  const query = new URLSearchParams({tab: 'sheets', sheetRow: row.key, source: row.sourceId});
  return '/projects/' + encodeURIComponent(row.projectId) + '?' + query;
}
function dateInfo(row: ProjectSheetRow) {
  if (row.publishedAt) return '发布 ' + row.publishedAt;
  if (row.status.includes('已发布')) return row.schedule ? '发布日期待同步 · 档期 ' + row.schedule : '发布日期待同步';
  return row.schedule ? '档期 ' + row.schedule : '—';
}
function timeLabel(raw: string) {
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? raw : date.toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
}
function SheetValue({value}: {value:string}) {
  const rich = /^(.*?)（(https?:\/\/[^\s（）]+)）$/u.exec(value);
  const href = rich?.[2] ?? (/^https?:\/\/[^\s（）]+$/i.test(value) ? value : undefined);
  return href ? <a href={href} rel="noreferrer" target="_blank" className="break-all text-primary hover:underline">{rich?.[1] || href}</a> : <>{value || '—'}</>;
}

function RowDialog({row, source, onClose}: {row: ProjectSheetRow; source?: ProjectSheetSource; onClose: () => void}) {
  const facts = source && projectProgress(row,source);
  const fields = source?.mapping.fields ?? {};
  const filled = Object.keys(row.values).filter(h => row.values[h]?.trim());
  const used = new Set(Object.values(fields).filter(Boolean));
  const other = filled.filter(h => !used.has(h));
  const delivery = other.filter(h => /稿|寄|物流|下单|授权|投流|报备|收货|交付|回收|验收|结案|回传|收录/.test(h));
  const sections = [
    {title:'提号与反馈', headers:[fields.submitted,fields.brandNote]},
    {title:'合作执行', headers:[fields.format,fields.schedule,fields.publishedAt,fields.publishedUrl,...delivery]},
    {title:'合作费用', headers:[fields.quote,fields.fee,fields.settlement]},
    {title:'项目其他资料', headers:other.filter(h=>!delivery.includes(h))}
  ];
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}><DialogContent className="max-h-[88dvh] overflow-y-auto bg-card sm:max-w-2xl">
    <DialogTitle>{row.name}</DialogTitle><DialogDescription>{row.projectName} · {row.sheetTitle} · 第 {row.rowNo} 行</DialogDescription>
    {facts && <dl className="ps-decisions">{[['客户反馈',facts.brand],['达人接单',facts.accept],['二核合作',facts.confirmed],['审稿 / 发布',facts.execution]].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
    {sections.map(({title,headers}) => {
      const active = [...new Set(headers)].filter((h): h is string=>!!h && !!row.values[h]?.trim());
      if(!active.length) return null;
      const contents = <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-t pt-3 text-sm">{active.map(header=><div className="min-w-0" key={header}>
          <dt className="text-xs text-muted-foreground">{header}</dt><dd className="mt-1 break-words">{header===fields.publishedAt&&!row.publishedAt?'日期待同步':<SheetValue value={row.values[header]}/>}</dd></div>)}</dl>;
      return title==='项目其他资料'?<details key={title}><summary className="cursor-pointer text-sm font-medium">{title}（{active.length}）</summary>{contents}</details>:<section key={title}><h3 className="mb-2 text-sm font-semibold">{title}</h3>{contents}</section>;
    })}
    <details className="text-sm"><summary className="cursor-pointer text-primary">查看原表全部 {Object.keys(row.values).length} 列</summary>
      <dl className="mt-2 divide-y">{Object.entries(row.values).map(([header,value]) => <div key={header} className="grid grid-cols-[minmax(6rem,.8fr)_minmax(0,1.4fr)] gap-3 py-2">
        <dt className="text-muted-foreground">{header}</dt><dd className="whitespace-pre-wrap break-words"><SheetValue value={value}/></dd></div>)}</dl>
    </details>
    <div className="flex flex-wrap justify-end gap-2">
      {row.creatorId && <Button variant="outline" asChild><Link to={'/resources/' + encodeURIComponent(row.creatorId) + '?' + new URLSearchParams({returnTo:rowLink(row)})}>达人档案</Link></Button>}
      {/^https:\/\//i.test(row.sourceUrl) && <Button asChild><a href={row.sourceUrl} target="_blank" rel="noreferrer">打开飞书原行<ExternalLink size={14}/></a></Button>}
    </div>
  </DialogContent></Dialog>;
}

export function ProjectSheetProgress({projectId, data, readonly, focusRow, focusSource, closeRow}: {
  projectId: string; data: ProjectSheetView; readonly: boolean; focusRow: string | null; focusSource: string | null; closeRow: () => void;
}) {
  const cache = useQueryClient();
  const [picked, setPicked] = useState<{key:string;sourceId:string}>();
  const [params,setParams] = useSearchParams();
  const search = params.get('q') ?? '';
  const [draft,setDraft]=useState(search);
  const composing=useRef(false);
  useEffect(()=>{if(!composing.current)setDraft(search);},[search]);
  const activeStage = stages.find(([id])=>id===params.get('stage'))?.[0];
  function filter(key:'stage'|'q', value:string) {
    setPage(1);
    setParams(old=>{
      const next=new URLSearchParams(old);
      next.set('tab','sheets');
      if(value)next.set(key,value);else next.delete(key);
      return next;
    },{replace:true});
  }
  const [page, setPage] = useState(1);
  const [settings, setSettings] = useState(false);
  const [connecting, setConnecting] = useState<ProjectSheetSource | 'new'>();
  const [busy, setBusy] = useState(false);
  const [error,setError] = useState('');
  const {rows,sources,changes} = data;
  const projected = useMemo(()=>{
    const sourceIndex=new Map(sources.map(s=>[s.id,s]));
    return rows.map(row=>{
      const source=sourceIndex.get(row.sourceId);
      return {row, facts:source && projectProgress(row,source)};
    });
  },[rows,sources]);
  const counts=useMemo(()=>{
    const result:Record<ProgressStage,number>={brandApproved:0,unavailable:0,confirmed:0,published:0};
    for(const {facts} of projected)for(const key of facts?.stages??[]) result[key]++;
    return result;
  },[projected]);
  const needle=search.trim().toLocaleLowerCase();
  const filtered = projected.filter(({row,facts})=>(!activeStage||facts?.stages.includes(activeStage))&&row.name.toLocaleLowerCase().includes(needle));
  const pageSize = 50;
  const pages = Math.max(1,Math.ceil(filtered.length/pageSize));
  const shownPage = Math.min(page,pages);
  const shown = filtered.slice((shownPage-1)*pageSize,shownPage*pageSize);
  const selected = rows.find(r => picked ? r.key === picked.key && r.sourceId === picked.sourceId : r.key === focusRow && (!focusSource || r.sourceId === focusSource));
  function receive(result: ProjectSheetView) {
    cache.setQueryData(sheetKey(projectId), result);
    void cache.invalidateQueries({queryKey:['rd1','creator-project-sheets']});
    void cache.invalidateQueries({queryKey:['rd1','project-sheets','overview']});
  }
  async function sync() {
    setBusy(true); setError('');
    const failures: string[] = [];
    try {
      for (const source of sources) {
        try { receive(await rd1<ProjectSheetView>(sheetBase(projectId) + '/' + encodeURIComponent(source.id) + '/sync', {})); }
        catch (e) { failures.push(source.sheetTitle + ' · ' + (e as Error).message); }
      }
      if (failures.length) setError(failures.join('；'));
      await cache.invalidateQueries({queryKey: sheetKey(projectId)});
    } finally { setBusy(false); }
  }
  const recent = sources.map(s => s.syncedAt).filter(Boolean).sort().at(-1);
  return <section aria-label="飞书提号名单" className="min-w-0 overflow-hidden rounded-lg border bg-card">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
      <div><h2 className="font-semibold">提号记录</h2><p className="mt-1 text-xs text-muted-foreground">{sources.length === 1 ? [sources[0].workbookTitle, sources[0].sheetTitle].filter(Boolean).join(' / ') : sources.length + ' 张工作表'}{recent && ' · 最近同步 ' + timeLabel(recent)}</p></div>
      <div className="flex items-center gap-1">{!readonly && sources.length > 0 && <Button size="sm" variant="outline" disabled={busy} onClick={() => void sync()}><RefreshCw size={14} className={busy?'animate-spin':''}/>{busy?'正在更新…':'更新飞书'}</Button>}
        <Button size="icon" variant="ghost" title="来源与同步记录" aria-label="来源与同步记录" aria-expanded={settings} onClick={() => setSettings(!settings)}><Settings2 size={16}/></Button>
      </div>
    </header>
    {error && <p role="alert" className="px-4 pt-3 text-sm text-destructive">{error}</p>}
    {sources.filter(s => s.lastError).map(s => <p key={s.id} role="alert" className="px-4 pt-3 text-sm text-amber-800">{s.sheetTitle} 更新失败，显示上次同步结果。{s.lastError}</p>)}
    {settings && <div className="grid gap-3 border-b bg-muted/25 p-4 text-sm"><div className="flex justify-between"><strong>已连接的工作表</strong>
      {!readonly && <Button size="sm" variant="outline" onClick={()=>setConnecting('new')}><Link2 size={14}/>连接另一张表</Button>}</div>
      {sources.map(s => <div className="flex flex-wrap items-center justify-between gap-2" key={s.id}><div>{[s.workbookTitle, s.sheetTitle].filter(Boolean).join(' / ')}<span className="ml-2 text-xs text-muted-foreground">{s.scope ? s.scope.field + ' = ' + s.scope.value : '整个工作表'} · {timeLabel(s.syncedAt)}</span></div>
        {!readonly && <Button size="sm" variant="ghost" onClick={() => setConnecting(s)}>配置来源</Button>}</div>)}
      {changes.length > 0 && <details><summary className="cursor-pointer">查看近期变化</summary><ul className="mt-2 grid max-h-48 gap-1 overflow-auto">{changes.map((c,i)=><li key={c.sourceId+c.key+c.at+i}>{timeLabel(c.at)} · {c.name} · {{added:'新增',updated:'更新',removed:'已移出原表'}[c.kind]} {c.fields.join('、')}</li>)}</ul></details>}
    </div>}
    <div className="ps-toolbar">
      <div className="ps-stages" role="group" aria-label="按提号记录筛选">
        <button aria-pressed={!activeStage} onClick={()=>filter('stage','')}>全部 <b>{rows.length}</b></button>
        {stages.map(([id,label])=><button key={id} aria-pressed={activeStage===id} onClick={()=>filter('stage',id)}>{label} <b>{counts[id]}</b></button>)}
      </div>
      <div className="relative"><Search size={14} className="absolute left-2.5 top-3 text-muted-foreground"/><Input type="search" className="h-9 w-full pl-8 sm:w-44" aria-label="搜索提号名单" placeholder="搜索达人" value={draft} onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={e=>{composing.current=false;filter('q',e.currentTarget.value);}} onChange={e=>{setDraft(e.target.value);if(!composing.current)filter('q',e.target.value);}}/></div>
    </div>
    {shown.length > 0 ? <div className="overflow-x-auto"><table className="ps-table w-full text-left text-sm"><thead><tr>
      {['达人','客户反馈','达人接单','二核合作','审稿 / 发布','档期'].map(col=><th scope="col" key={col}>{col}</th>)}</tr></thead>
      <tbody>{shown.map(({row:r,facts}) => <tr key={r.sourceId+r.key}><th scope="row"><button onClick={()=>setPicked({key:r.key,sourceId:r.sourceId})} className="text-left font-medium text-primary hover:underline">{r.name}</button>{sources.length>1&&<small className="block font-normal text-muted-foreground">{r.sheetTitle}</small>}</th>
        {([['brandApproved','客户反馈',facts?.brand],['unavailable','达人接单',facts?.accept],['confirmed','二核合作',facts?.confirmed],['published','审稿 / 发布',facts?.execution]] as const).map(([id,label,value])=>{
          const empty=!value || value==='未填写' || value==='无对应列';
          return <td key={id} className={empty?'ps-empty-value':undefined} data-label={label}>
            {empty?<span className="ps-plain" aria-label={value} title={value}>—</span>:<span className={facts?.stages.includes(id)?'ps-fact ps-'+id:'ps-plain'}>{value}</span>}
          </td>;
        })}
        <td className={r.schedule?undefined:'ps-empty-value'} data-label="档期">{r.schedule||'—'}</td></tr>)}</tbody>
    </table></div> : <p className="px-4 py-8 text-center text-sm text-muted-foreground">{rows.length ? '没有符合条件的提号记录。' : '当前工作表范围内还没有提号记录。'}</p>}
    {pages > 1 && <div className="flex items-center justify-end gap-3 border-t p-2 text-sm"><Button variant="ghost" size="sm" disabled={shownPage===1} onClick={()=>setPage(shownPage-1)}>上一页</Button><span>{filtered.length} 条 · {shownPage} / {pages} 页</span><Button variant="ghost" size="sm" disabled={shownPage===pages} onClick={()=>setPage(shownPage+1)}>下一页</Button></div>}
    {selected && <RowDialog row={selected} source={sources.find(s => s.id === selected.sourceId)} onClose={()=>{setPicked(undefined);if(focusRow)closeRow();}}/>}
    {focusRow && !selected && !picked && <div className="border-t p-3 text-sm">这条记录已移出当前提号名单。<Button variant="link" onClick={closeRow}>知道了</Button></div>}
    {connecting && <ProjectSheetConnection projectId={projectId} source={connecting==='new'?undefined:connecting} onClose={()=>setConnecting(undefined)} onSaved={next=>{receive(next);setConnecting(undefined);}}/>}
  </section>;
}

export function CreatorProjectSheets({creatorId}: {creatorId: string}) {
  const query = useQuery({queryKey:['rd1','creator-project-sheets',creatorId],queryFn:()=>rd1<ProjectSheetView>('/resources/'+encodeURIComponent(creatorId)+'/sheets'),refetchInterval:refreshInterval});
  if (query.error && !query.data) return <p role="alert" className="text-sm">项目提号记录读取失败。<Button variant="link" onClick={()=>void query.refetch()}>重试</Button></p>;
  if (!query.data?.rows.length) return null;
  const sourceById = new Map(query.data.sources.map(source=>[source.id,source]));
  return <section className="min-w-0 rounded-lg border bg-card">
    <h2 className="border-b px-4 py-3 font-semibold">项目提号记录</h2>
    <ul className="divide-y">{query.data.rows.map(row=>{
      const source=sourceById.get(row.sourceId);
      const facts=source&&projectProgress(row,source);
      const details=facts?[facts.brand,facts.accept,facts.confirmed,facts.execution].filter(value=>value && value!=='未填写' && value!=='无对应列'):[];
      return <li key={row.sourceId+row.key} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2 px-4 py-3 text-sm">
        <div><Link to={rowLink(row)} className="font-medium text-primary hover:underline">{row.projectName}</Link>
          <p className="mt-1 text-xs text-muted-foreground">{row.sheetTitle} · 第 {row.rowNo} 行</p></div>
        <span className="flex-1">{details.length?[...new Set(details)].join(' · '):'暂无进度信息'}</span>
        {(row.publishedAt||row.schedule)&&<span className="text-muted-foreground">{dateInfo(row)}</span>}
      </li>;
    })}</ul>
  </section>;
}
