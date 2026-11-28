import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {Link,useSearchParams} from 'react-router-dom';
import {useQuery} from '@tanstack/react-query';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogDescription,DialogTitle,DialogTrigger} from '@/components/ui/dialog';
import {contentLabels} from './projects-page';
import {Input} from '@/components/ui/input';
import {rd1,type Cooperation} from '@/lib/rd1-api';
import type {ProjectRoster as RosterData,ProjectRosterItem,ProjectResourceCandidates} from '../../../../server/src/domain/tagging-contracts';
import {TagHistory} from './tag-history';
import {TaggingDialog} from './tagging-dialog';
import {filterRoster,rosterSearchMatch,rosterTagOptions,type RosterFilter} from './tagging-state';
import {ProjectTagPicker,ProjectTagSelect} from './project-tag-picker';
import {finderSelection} from './library-find-state';
import {rosterStatusParams,proposalParams,rosterStatusCounts,addedRosterIds,rosterBulkSelection,clearRosterFilters,rosterResourceSearch} from './roster-navigation';

function RosterSearch({value,reset,onCommit}:{value:string;reset:number;onCommit:(value:string)=>void}){
 const [draft,setDraft]=useState(value);
 const input=useRef<HTMLInputElement>(null),composing=useRef(false),published=useRef(value);
 useLayoutEffect(()=>{
  if(value===published.current)return;
  composing.current=false;published.current=value;setDraft(value);
 },[value]);
 useLayoutEffect(()=>{
  if(!reset)return;
  composing.current=false;published.current='';setDraft('');input.current?.focus();
 },[reset]);
 function commit(text:string){
  if(text===published.current)return;
  published.current=text;onCommit(text);
 }
 return <Input ref={input} type="search" className="h-9 w-full sm:w-64" placeholder="搜本项目姓名、账号或 AI 标签" aria-label="搜索项目达人" value={draft}
  onCompositionStart={()=>{composing.current=true;}}
  onCompositionEnd={e=>{composing.current=false;const text=e.currentTarget.value;setDraft(text);commit(text);}}
  onChange={e=>{const text=e.currentTarget.value;setDraft(text);if(!composing.current&&!(e.nativeEvent as InputEvent).isComposing)commit(text);}}/>;
}

function ResourceCandidates({projectId,params,term}:{projectId:string;params:URLSearchParams;term:string}){
 const [ready,setReady]=useState(false);
 useEffect(()=>{
  const timer=window.setTimeout(()=>setReady(true),250);
  return ()=>window.clearTimeout(timer);
 },[]);
 const query=useQuery({
  queryKey:['rd1','project-resource-candidates',projectId,term],
  queryFn:()=>rd1<ProjectResourceCandidates>(`/projects/${encodeURIComponent(projectId)}/resource-candidates?${new URLSearchParams({q:term})}`),
  enabled:ready,gcTime:0,staleTime:0,retry:false,refetchOnWindowFocus:true,
 });
 if(!ready||query.isFetching)return <p role="status" className="text-sm text-muted-foreground">正在资源库查找姓名或账号…</p>;
 if(query.isError)return <div role="alert" className="flex flex-wrap items-center justify-center gap-2 text-sm">暂时无法查询资源库。<Button size="sm" variant="link" onClick={()=>query.refetch()}>重新查询</Button></div>;
 if(!query.data?.items.length)return <p role="status" className="text-sm text-muted-foreground">资源库中也没有找到匹配的姓名或账号。</p>;
 const {items,total}=query.data;
 return <section aria-label="资源库匹配达人" className="w-full max-w-xl rounded-lg border text-left">
  <header className="border-b bg-muted/30 px-4 py-3">
   <h3 className="text-sm font-semibold" role="status">资源库中找到 {total} 位匹配达人</h3>
   <p className="mt-1 text-xs text-muted-foreground">按姓名或账号查找，尚未加入本项目{total>items.length?` · 显示前 ${items.length} 位`:''}</p>
  </header>
  <ul className="divide-y">{items.map(person=><li key={person.creatorId} className="flex items-center gap-3 px-4 py-3">
   <div className="min-w-0 flex-1 break-words text-sm font-medium">{person.creatorName}
    {person.matchedName&&person.matchedName!==person.creatorName&&<p className="mt-1 text-xs font-normal text-muted-foreground">{person.matchedName}</p>}
   </div>
   <Button size="sm" variant="outline" asChild><Link to={rosterResourceSearch(projectId,params,term,person.creatorId)}>加入本项目</Link></Button>
  </li>)}</ul>
 </section>;
}

export function RosterTags({row}:{row:ProjectRosterItem}){
 const accounts=row.accountTagResults;
 if(accounts&&!accounts.length&&!row.tagAccountId&&!row.latestTagActivity&&!row.aiTags.length){
  return <span className="text-muted-foreground">暂无适用账号的打标记录</span>;
 }
 const fallback={accountId:row.tagAccountId??row.latestTagActivity?.accountId,
  accountName:row.latestTagActivity?.accountName??(row.tagAccountId&&row.accountNames?.length===1?row.accountNames[0]:undefined),
  tags:row.aiTags,latestTagActivity:row.latestTagActivity,lastTaggedAt:row.lastTaggedAt};
 return <>{(accounts?.length?accounts:[fallback]).map(account=><div key={account.accountId??'creator'} className="space-y-1 py-1 first:pt-0 last:pb-0 [&+div]:mt-2 [&+div]:border-t [&+div]:pt-2">
  {account.accountName&&(account.accountName!==row.creatorName||(accounts?.length??0)>1)&&<p className="truncate text-xs font-medium" title={account.accountName}>{account.accountName}</p>}
  <TagHistory creatorId={row.creatorId} accountId={account.accountId} accountName={account.accountName} tags={account.tags} latestActivity={account.latestTagActivity} lastTaggedAt={account.lastTaggedAt}/>
 </div>)}</>;
}

function TagFilter({label,placeholder,empty,value,choices,onChange}:{label:string;placeholder:string;empty:string;value:string;choices:{label:string;count:number}[];onChange:(value:string)=>void}){
 return <label className="inline-flex max-w-full items-center gap-2 text-sm"><span className="shrink-0">{label}</span>
  <select aria-label={label} value={value} disabled={!choices.length&&!value} onChange={e=>onChange(e.target.value)} className="h-9 min-w-0 max-w-56 rounded-md border bg-card px-2 text-sm disabled:text-muted-foreground">
   <option value="">{choices.length||value?placeholder:empty}</option>
   {value&&!choices.some(choice=>choice.label===value)&&<option value={value}>{value}（当前范围 0 位）</option>}
   {choices.map(choice=><option key={choice.label} value={choice.label}>{choice.label}（{choice.count} 位）</option>)}
  </select>
 </label>;
}

export function ProjectRoster({projectId,cooperations,cooperationError,onRetryCooperations,readonly=false,selectionOnly=false,onChanged}:{projectId:string;cooperations?:Cooperation[];cooperationError:boolean;onRetryCooperations:()=>void;readonly?:boolean;selectionOnly?:boolean;onChanged:()=>void}){
 const [filtersOpen,setFiltersOpen]=useState(false),[reviewSelected,setReviewSelected]=useState(false);
 const selectAllRef=useRef<HTMLInputElement>(null);
 const [params,setParams]=useSearchParams(),selected=finderSelection(params);
 const query=useQuery({queryKey:['rd1','project-roster',projectId],queryFn:()=>rd1<RosterData>(`/projects/${encodeURIComponent(projectId)}/roster`)});
 useEffect(()=>{const changed=()=>void query.refetch();window.addEventListener('rd1-data-changed',changed);return()=>window.removeEventListener('rd1-data-changed',changed);},[projectId]);
 function put(patch:Record<string,string>){setParams(old=>{const next=new URLSearchParams(old);if('tagging' in patch||'selectedCreators' in patch){next.delete('tagAccounts');next.delete('tagScope');}for(const [key,value] of Object.entries(patch)){if(value)next.set(key,value);else next.delete(key);}next.set('tab','roster');return next;},{replace:true});}
 const status=params.get('rosterStatus');
 const filter:RosterFilter={status:selectionOnly?'all':status==='pending'||status==='submitted'||status==='confirmed'?status:'all',untagged:params.get('untagged')==='1',unsubmitted:!selectionOnly&&params.get('unsubmitted')==='1',search:params.get('rosterQ')??'',taggedBefore:params.get('taggedBefore')??'',styleTag:params.get('rosterTag')??'',activity:params.get('rosterActivity')??''};
 const [searchReset,setSearchReset]=useState(0);
 function clearConditions(){
  setSearchReset(n=>n+1);setParams(clearRosterFilters,{replace:true});
 }
 const scopeKey=params.get('addedCreators');
 const receiptIds=useMemo(()=>addedRosterIds(scopeKey),[scopeKey]);
 const items=useMemo(()=>{
  const all=query.data?.items??[];
  return receiptIds?all.filter(row=>receiptIds.has(row.creatorId)):all;
 },[query.data,receiptIds]);
 const tagOptions=filtersOpen?rosterTagOptions(items,filter):null;
 const byCooperation=new Map(cooperations?.map(c=>[c.id,c]));
 const creatorNames=Object.fromEntries([...(cooperations??[]),...(query.data?.items??[])].map(r=>[r.creatorId,r.creatorName]));
 const currentPath=`/projects/${encodeURIComponent(projectId)}?${params}`;
 const returnQuery=new URLSearchParams({returnTo:currentPath}).toString();
 const rows=filterRoster(items,filter);
 function choose(ids:string[]){put({selectedCreators:JSON.stringify([...new Set(ids)].slice(0,100))});}
 function countFilter(value:RosterFilter['status'],wholeProject=false){setParams(old=>rosterStatusParams(old,value,wholeProject),{replace:true});}
 const statusCounts=rosterStatusCounts(items,filter);
 const visibleIds=rows.map(r=>r.creatorId),visibleSet=new Set(visibleIds),bulk=rosterBulkSelection(selected,visibleIds);
 const outside=selected.filter(id=>!visibleSet.has(id)).length;
 useEffect(()=>{if(selectAllRef.current)selectAllRef.current.indeterminate=bulk.mixed;},[bulk.mixed,query.isLoading]);
 const refresh=()=>{void query.refetch();onChanged();};
 const advancedCount=Number(filter.untagged)+Number(filter.unsubmitted)+Number(!!filter.taggedBefore)+Number(!!filter.activity)+Number(!!filter.styleTag);
 const hasConditions=!!filter.search||advancedCount>0||filter.status!=='all';
 const projectTotal=query.data?.counts.total??0,term=filter.search.trim();
 const noProjectMatch=!!query.data&&!rows.length&&!!term&&!query.data.items.some(row=>rosterSearchMatch(row,term));
 const outsideScopeMatch=!!receiptIds&&!rows.length&&!!term&&!noProjectMatch&&!items.some(row=>rosterSearchMatch(row,term));
 const libraryTag=params.get('libraryTag')?.trim()??'';
 function changeLibraryTag(tag:string){setFiltersOpen(false);put({libraryTag:tag});}
 if(libraryTag&&!readonly)return <ProjectTagPicker key={JSON.stringify([projectId,libraryTag])} projectId={projectId} tag={libraryTag} onTag={changeLibraryTag} onChanged={refresh}/>;
 return <div className="space-y-4">
  <section aria-label="本项目达人名单" className="overflow-hidden rounded-lg border bg-card">
   <div className="flex flex-wrap items-center justify-between gap-x-4 border-b px-4">
    {selectionOnly?<h2 className="py-3 font-semibold">候选达人</h2>:<div className="flex flex-wrap gap-5" aria-label="名单状态">
     {([['all','全部'],['pending','待筛选'],['submitted','已提报'],['confirmed','已确认']] as const).map(([key,label])=><button key={key} aria-pressed={filter.status===key} onClick={()=>countFilter(key)} title="查看当前筛选范围内的达人，已提报与已确认人数可重合" className={`flex items-center gap-2 border-b-2 py-3 text-sm ${filter.status===key?'border-primary font-medium text-primary':'border-transparent text-muted-foreground hover:text-foreground'}`}>{label}<span className="rounded bg-muted px-1.5 py-0.5 text-xs tabular-nums">{query.data?statusCounts[key]:'—'}</span></button>)}
    </div>}
    <Button size="sm" variant="ghost" onClick={()=>put({tagging:'1',tagRun:'',tagMode:'history'})}>账号打标记录</Button>
   </div>
   <div className="space-y-3 border-b p-4">
    <div className="flex flex-wrap items-center gap-2">
     <RosterSearch value={filter.search} reset={searchReset} onCommit={value=>put({rosterQ:value})}/>
     {!readonly&&<ProjectTagSelect projectId={projectId} onChange={changeLibraryTag}/>}
     <Dialog open={filtersOpen} onOpenChange={setFiltersOpen}>
      <DialogTrigger asChild><Button size="sm" variant={advancedCount?'secondary':'ghost'}>更多筛选{advancedCount?` · ${advancedCount}`:''}</Button></DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
       <DialogTitle>项目名单筛选</DialogTitle><DialogDescription>筛选当前项目名单中的达人。</DialogDescription>
       {tagOptions&&<div className="grid gap-4 text-sm">
        <TagFilter label="最新 AI 风格标签" placeholder="全部风格" empty="当前范围暂无可选风格" value={filter.styleTag??''} choices={tagOptions.styles} onChange={value=>put({rosterTag:value})}/>
        <TagFilter label="发布核对" placeholder="全部发布核对" empty="当前范围暂无核对记录" value={filter.activity??''} choices={tagOptions.activities} onChange={value=>put({rosterActivity:value})}/>
        <label className="flex items-center gap-2"><input type="checkbox" checked={filter.untagged} onChange={e=>put({untagged:e.target.checked?'1':''})}/>暂无风格标签</label>
        {!selectionOnly&&<label className="flex items-center gap-2"><input type="checkbox" checked={filter.unsubmitted} onChange={e=>put({unsubmitted:e.target.checked?'1':''})}/>尚未向本项目提报</label>}
        <label className="flex flex-wrap items-center gap-2">风格更新早于<Input className="h-8 w-40" aria-label="风格更新早于日期" type="date" value={filter.taggedBefore} onChange={e=>put({taggedBefore:e.target.value})}/></label>
       </div>}
       <div className="flex items-center justify-between"><span className="text-sm text-muted-foreground" role="status">{query.data?`当前匹配 ${rows.length} 位`:''}</span><Button size="sm" onClick={()=>setFiltersOpen(false)}>完成</Button></div>
      </DialogContent>
     </Dialog>
     {hasConditions&&<Button variant="ghost" size="sm" onClick={clearConditions}>清除本轮筛选</Button>}
     {receiptIds&&<Button variant="ghost" size="sm" onClick={()=>countFilter('all',true)}>查看全项目</Button>}
     <span className="ml-auto text-xs text-muted-foreground" role="status">{query.isLoading?'读取中…':query.data&&<>{selectionOnly?'候选':'全项目'} {projectTotal} 位{(hasConditions||receiptIds)&&` · 当前匹配 ${rows.length} 位`}</>}</span>
    </div>
    {receiptIds&&<p className="text-xs text-primary" role="status">本次加入范围 {receiptIds.size} 位{params.has('addedCount')&&params.has('existingCount')&&` · 新增 ${params.get('addedCount')} 位 · 已有 ${params.get('existingCount')} 位`}</p>}
   </div>
   {selected.length>0&&<div className="flex flex-wrap items-center gap-3 border-b bg-primary/5 px-4 py-2 text-sm" aria-label="已选达人操作">
    <span>已选 <strong>{selected.length}</strong> 位{outside>0&&<span className="ml-1 text-xs text-muted-foreground">（含筛选外 {outside} 位）</span>}</span>
    <Button size="sm" variant="ghost" onClick={()=>setReviewSelected(true)}>核对名单</Button>
    <Button size="sm" variant="outline" disabled={readonly} onClick={()=>put({tagging:'1',tagRun:'',tagMode:'new'})}>AI 打标</Button>
    {!selectionOnly&&<Button size="sm" disabled={readonly} onClick={()=>setParams(old=>proposalParams(old))}>准备提报</Button>}
    {outside>0&&<Button size="sm" variant="ghost" onClick={()=>choose(selected.filter(id=>visibleIds.includes(id)))}>只保留当前可见的已选达人</Button>}
    <Button size="sm" variant="ghost" onClick={()=>choose([])}>取消选择</Button>
    {selected.length>=100&&<span className="text-xs text-muted-foreground">单次最多选择 100 位</span>}
   </div>}
  {query.isLoading?<p className="p-8" role="status">正在读取项目名单…</p>:query.error?<div className="p-8" role="alert">{query.error.message}<Button variant="outline" onClick={()=>query.refetch()}>重试</Button></div>:!rows.length?<div className="grid justify-items-center gap-3 px-4 py-8 text-center">
    <p className="max-w-full break-words text-sm text-muted-foreground">{!projectTotal?(selectionOnly?'候选名单为空。':'项目还没有达人。'):noProjectMatch?`项目名单中没有与“${term}”匹配的达人。`:receiptIds&&!items.length?'本次加入范围内没有可显示的达人。':outsideScopeMatch?'项目中有匹配的达人，但不在本次加入范围内。':'当前名单范围内没有符合全部条件的达人。'}</p>
    {!readonly&&noProjectMatch&&<ResourceCandidates key={JSON.stringify([projectId,term])} projectId={projectId} params={params} term={term}/>}
    {!readonly&&(!projectTotal||noProjectMatch)&&<Button size="sm" variant="outline" asChild><Link to={rosterResourceSearch(projectId,params,term)}>{term?'去资源库搜索':'从资源库选择'}</Link></Button>}
   </div>:<div className="overflow-x-auto"><table className={`w-full text-left text-sm ${selectionOnly?'min-w-[380px]':'min-w-[830px]'}`}>
   <thead className="bg-muted/30 text-xs text-muted-foreground"><tr>
    <th className="w-10 p-3"><input ref={selectAllRef} type="checkbox" aria-label={bulk.remove?'取消当前范围已选达人':`再选当前范围 ${bulk.available} 位达人`} checked={bulk.checked} disabled={readonly||!bulk.remove&&!bulk.available} onChange={()=>choose(bulk.next)}/></th>
    <th className="p-3">达人 / 原表分类</th><th className="p-3">最新 AI 标签</th>{!selectionOnly&&<><th className="p-3">本次合作范围</th><th className="p-3">本项目状态</th></>}
   </tr></thead>
   <tbody>{rows.map(row=>{
    const isSelected=selected.includes(row.creatorId);
    return <tr key={row.creatorId} className={`border-t align-middle hover:bg-muted/20 ${isSelected?'bg-primary/5':''}`}>
     <td className="p-3"><input type="checkbox" aria-label={`选择达人 ${row.creatorName}`} checked={isSelected} disabled={readonly||selected.length>=100&&!isSelected} onChange={e=>choose(e.target.checked?[...selected,row.creatorId]:selected.filter(id=>id!==row.creatorId))}/></td>
     <td className="p-3 max-w-56"><Link className="font-semibold text-primary" to={`/resources/${encodeURIComponent(row.creatorId)}?${returnQuery}`}>{row.creatorName}</Link><p className="mt-1 truncate text-xs text-muted-foreground" title={row.originalTags.join('、')}>{row.originalTags.join('、')||'原表分类未记录'}</p></td>
     <td className="p-3 max-w-52"><RosterTags row={row}/></td>
     {!selectionOnly&&<><td className="p-3 max-w-72">{row.cooperationIds.map(id=>{
      const c=byCooperation.get(id),active=c?.deliverables.filter(d=>!d.cancelled);
      const scope=active?.map(d=>`${contentLabels[d.contentType]} ×${d.quantity}`).join('、');
      return <Link key={id} className="block py-0.5 text-primary hover:underline" to={`/cooperations/${encodeURIComponent(id)}?${returnQuery}`}>{c?`第 ${c.sequence} 次 · ${scope||'待补合作范围'}`:'查看本次合作'}</Link>;
     })}{!row.cooperationIds.length&&<span className="text-xs text-muted-foreground">尚无合作</span>}</td>
     <td className="p-3"><span className={`rounded px-2 py-1 text-xs ${row.confirmed?'bg-emerald-50 text-emerald-800':row.submitted?'bg-primary/10 text-primary':'bg-muted text-muted-foreground'}`}>{row.confirmed?'已确认':row.submitted?'已提报':'待筛选'}</span>{row.confirmed&&row.submitted&&<p className="mt-1 text-xs text-muted-foreground">已提报</p>}</td></>}
    </tr>;
   })}</tbody></table></div>}
   {!selectionOnly&&cooperationError&&<p role="alert" className="border-t p-3 text-sm">合作范围读取失败。<Button size="sm" variant="link" onClick={onRetryCooperations}>重新读取范围</Button></p>}
  </section>
  {reviewSelected&&<Dialog open onOpenChange={setReviewSelected}><DialogContent className="max-h-[85vh] overflow-y-auto"><DialogTitle>核对已选名单 · {selected.length} 位</DialogTitle><DialogDescription>{selectionOnly?'已选择以下候选达人。':'本次打标或提报使用以下达人。'}</DialogDescription><ul className="divide-y">{selected.map(id=><li key={id} className="flex items-center justify-between gap-3 py-2"><div>{creatorNames[id]??'达人资料待核实'}<small className="ml-2 text-muted-foreground">{visibleSet.has(id)?'当前范围':'筛选范围外'}</small></div><Button size="sm" variant="ghost" onClick={()=>choose(selected.filter(value=>value!==id))}>移除</Button></li>)}</ul><Button onClick={()=>setReviewSelected(false)}>返回名单</Button></DialogContent></Dialog>}
  {params.get('tagging')==='1'&&<TaggingDialog creatorNames={creatorNames} readonly={readonly} creatorIds={readonly?[]:selected} projectId={projectId} initialMode={params.get('tagMode')==='history'?'history':'new'} runId={params.get('tagRun')??undefined} onClose={()=>put({tagging:'',tagRun:'',tagMode:'',historyReturn:''})} onChanged={refresh}/>}
 </div>;
}
