import { useEffect, useRef, useState } from 'react';
import { Check, ListFilter, Search, Settings2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { rd1 } from '@/lib/rd1-api';
import type { LibraryColumn, LibraryFilter, LibraryFilterValues, LibraryQuery } from '../../../../server/src/domain/library-contracts';

// Choose one visible field per concept. A Feishu header keeps its original meaning and spelling.
const fieldGroups = [
  ['accountOriginal:达人类型','original:达人类型','original:达人分类','original:博主类型','original:达人垂类','tags','original:供应商类型','original:机构类型','type'],
  ['original:合作平台','original:账号平台','original:平台','original:所属平台','platform'],
  ['aiCurrentTags'],
  ['original:项目名称','original:合作项目','original:项目','projectName'],
  ['original:合作形式','original:内容形式','contentType','sentiment','aiTagState'],
];

export function quickFilterColumns(columns:LibraryColumn[]) {
  const result:LibraryColumn[]=[];
  for(const keys of fieldGroups){
    const key=keys.find(key=>columns.some(column=>column.key===key));
    const column=columns.find(column=>column.key===key);
    if(column) result.push(column);
  }
  return result.slice(0,4);
}

// Replace a single equality, leaving all advanced conditions and scope restrictions intact.
export function quickFieldScope(query:LibraryQuery,field:string) {
  const all=query.filters??[];
  const indexes=all.flatMap((filter,index)=>filter.field===field&&filter.op==='eq'?[index]:[]);
  const index=indexes.length===1?indexes[0]:-1;
  const filters=all.filter((_,i)=>i!==index);
  return {query:{...query,filters,page:1},selected:all[index]?.value,index};
}

type Props={
  query:LibraryQuery;
  columns:LibraryColumn[];
  onApply:(filters:LibraryFilter[])=>void;
  onAdvanced:(trigger:HTMLButtonElement)=>void;
};

export function LibraryQuickFilter({query,columns,onApply,onAdvanced}:Props){
  const fields=quickFilterColumns(columns);
  const [open,setOpen]=useState(false);
  const [field,setField]=useState('');
  const [search,setSearch]=useState('');
  const [composing,setComposing]=useState(false);
  const [retry,setRetry]=useState(0);
  const [loaded,setLoaded]=useState<{key:string;result?:LibraryFilterValues;error?:string}>();
  const trigger=useRef<HTMLButtonElement>(null);
  const transferFocus=useRef(false);
  const current=fields.find(c=>c.key===field)??fields[0];
  const scope=quickFieldScope(query,current?.key??'');
  const count=query.filters?.length??0;
  const advancedOnly=!fields.length||query.match==='any'&&count>0||count>=50;
  const body=JSON.stringify({query:scope.query,field:current?.key,search:search.trim(),limit:30});
  const requestKey=JSON.stringify([body,retry]);

  useEffect(()=>{
    if(!open||!current||composing)return;
    let active=true;
    const timeout=window.setTimeout(()=>{
      rd1<LibraryFilterValues>('/library/filter-values',JSON.parse(body)).then(result=>{
        if(active)setLoaded({key:requestKey,result});
      }).catch((e:Error)=>{if(active)setLoaded({key:requestKey,error:e.message});});
    },search.trim()?180:0);
    return ()=>{active=false;window.clearTimeout(timeout);};
  },[open,current?.key,composing,body,requestKey,search]);

  function changeOpen(next:boolean) {
    if(next){
      setField(fields.find(c=>query.filters?.some(f=>f.field===c.key&&f.op==='eq'))?.key??fields[0]?.key??'');
      setLoaded(undefined);
      setSearch('');
      setComposing(false);
    }
    setOpen(next);
  }
  function choose(value?:string) {
    if(!current)return;
    const filters=[...(query.filters??[])];
    if(value===undefined){
      if(scope.index>=0)filters.splice(scope.index,1);
    }else{
      const replacement:LibraryFilter={field:current.key,op:'eq',value};
      if(scope.index<0)filters.push(replacement);
      else filters[scope.index]=replacement;
    }
    setOpen(false);
    onApply(filters);
  }
  const state=!composing&&loaded?.key===requestKey?loaded:undefined;
  const button=<Button type="button" ref={trigger} size="sm" variant={count?'secondary':'outline'} aria-haspopup="dialog" disabled={!columns.length&&!count}
    onClick={advancedOnly?e=>onAdvanced(e.currentTarget):undefined}>
    <ListFilter aria-hidden="true"/>筛选{count>0&&<span className="text-xs tabular-nums">{count}</span>}
  </Button>;
  if(advancedOnly)return button;
  return <Popover open={open} onOpenChange={changeOpen}><PopoverTrigger asChild>{button}</PopoverTrigger>
    <PopoverContent align="start" aria-label="快捷筛选" className="w-[23rem] max-w-[calc(100vw-1.5rem)] overflow-hidden p-0"
      onCloseAutoFocus={e=>{if(transferFocus.current){e.preventDefault();transferFocus.current=false;}}}>
      <div aria-label="筛选字段" role="group" className="flex flex-wrap gap-1 border-b p-2">
        {fields.map(column=><Button type="button" size="sm" className="h-7 px-2 text-xs" variant={current?.key===column.key?'secondary':'ghost'}
          key={column.key} aria-pressed={current?.key===column.key} onClick={()=>{setField(column.key);setSearch('');setComposing(false);}}>
          {column.origin==='original'?column.key.slice('original:'.length):column.label}
        </Button>)}
      </div>
      <div className="relative mx-3 my-2">
        <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-2 size-4 text-muted-foreground"/>
        <Input type="search" aria-label="搜索筛选值" placeholder="搜索选项" maxLength={200} className="h-8 pl-8 text-sm" value={search}
          onChange={e=>setSearch(e.target.value)} onCompositionStart={()=>setComposing(true)} onCompositionEnd={()=>setComposing(false)}/>
      </div>
      <div role="group" aria-label="可选值" className="max-h-[min(17rem,36vh)] overflow-y-auto px-2 pb-2">
        {scope.index>=0&&<Button type="button" variant="ghost" className="h-8 w-full justify-start text-primary" onClick={()=>choose()}>不限{current?.origin==='original'?current.key.slice(9):current?.label}</Button>}
        {!state?<p role="status" className="px-2 py-3 text-sm text-muted-foreground">{composing?'正在输入…':'正在读取选项…'}</p>
        :state.error?<div role="alert" className="px-2 py-2 text-sm">{state.error} <Button size="sm" variant="link" onClick={()=>setRetry(n=>n+1)}>重试</Button></div>
        :state.result?.values.length?<>{state.result.values.map(({value,count:matches})=><button type="button" key={value} aria-pressed={scope.selected===value} title={value}
          className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-primary aria-pressed:bg-secondary aria-pressed:text-primary"
          onClick={()=>choose(value)}>
          <span className="min-w-0 flex-1 break-words">{value}</span>{scope.selected===value&&<Check aria-hidden="true" className="size-3.5"/>}
          <span className="text-xs tabular-nums text-muted-foreground" aria-label={matches+' 条记录'}>{matches.toLocaleString('zh-CN')}</span>
        </button>)}{state.result.more&&<p className="px-2.5 py-2 text-xs text-muted-foreground">搜索可查找更多选项</p>}</>
        :<p role="status" className="px-2 py-3 text-sm text-muted-foreground">{search.trim()?'没有匹配的选项':'当前范围没有可选值'}</p>}
      </div>
      <div className="border-t px-2 py-1">
        <Button type="button" variant="ghost" size="sm" onClick={()=>{if(trigger.current){transferFocus.current=true;setOpen(false);onAdvanced(trigger.current);}}}>
          <Settings2 aria-hidden="true"/>高级筛选
        </Button>
      </div>
    </PopoverContent>
  </Popover>;
}
