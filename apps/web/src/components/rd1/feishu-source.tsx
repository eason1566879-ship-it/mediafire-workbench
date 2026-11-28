import { useCallback, useEffect, useRef, useState, type Ref } from 'react';
import { ArrowUpRight, Link2, RefreshCw, Settings2, Table2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { ApiError } from '@/lib/api/client';
import { rd1 } from '@/lib/rd1-api';

export interface FeishuSheet {
  sheetId:string;title:string;kind:'suppliers'|'cooperation'|'submission'|'case'|'review'|'creators'|'other';
  total:number;headers:string[];hidden:boolean;
}
export interface FeishuSourceStatus {
  url:string; headerRow:number; nameColumn:string; profileColumn:string; configured:boolean;
  credentialSource:'environment'|'local'|'none'; syncedUrl:string|null; syncedAt:string|null;
  title:string|null; headers:string[]; generation:number;
  receipt:{added:number;updated:number;removed:number;unchanged:number;total:number;syncedAt:string}|null;
  connector?:{available:boolean;connected:boolean;status:string};
  defaultSheetId?:string|null;sheets?:FeishuSheet[];sortSourceKey?:string|null;
}

type SourceDraft = Pick<FeishuSourceStatus,'url'|'headerRow'|'nameColumn'|'profileColumn'|'generation'>;
const editSource=(source:FeishuSourceStatus):SourceDraft=>({
  url:source.url, headerRow:source.headerRow, nameColumn:source.nameColumn,
  profileColumn:source.profileColumn, generation:source.generation,
});
const at=(date:string)=>new Date(date).toLocaleString('zh-CN',{hour12:false});
export function sameFeishuDocument(a:string,b:string){
  try{const left=new URL(a),right=new URL(b);return left.origin===right.origin&&left.pathname===right.pathname;}
  catch{return a===b;}
}
export function FeishuSheetReceipt({sheets}:{sheets:ReadonlyArray<Pick<FeishuSheet,'sheetId'|'title'|'total'|'hidden'>>}){
  if(!sheets.length)return null;
  return <details className="w-full rounded border px-3 py-2 text-left text-xs">
    <summary className="cursor-pointer">各工作表行数（{sheets.length} 张）</summary>
    <dl className="mt-2 grid gap-1.5">{sheets.map(sheet=><div key={sheet.sheetId} className="flex items-baseline justify-between gap-4"><dt className="min-w-0 break-words">{sheet.title}{sheet.hidden?'（隐藏页）':''}</dt><dd className="shrink-0 tabular-nums">{sheet.total.toLocaleString('zh-CN')} 行</dd></div>)}</dl>
  </details>;
}
export const emptyConfirmation=(error:unknown)=>error instanceof ApiError && error.status===409 &&
  (error.code==='FEISHU_EMPTY_REQUIRES_CONFIRMATION'||error.message==='本次工作表没有数据行。请核对来源并确认是否清空飞书来源名单。');
const changedGenerationMessages=new Set([
  '来源设置已更新，请刷新后重新核对','来源设置已变化，请重新读取','来源或同步结果已更新，请刷新后重试',
  '来源配置或镜像已更新，请重新读取后同步。','同步期间配置已更新，请重新读取。',
]);
export const generationConflict=(error:unknown)=>error instanceof ApiError&&error.status===409&&changedGenerationMessages.has(error.message);

export function FeishuCredentials({source,appId,secret}:{source:FeishuSourceStatus['credentialSource'];appId:Ref<HTMLInputElement>;secret:Ref<HTMLInputElement>}){
  if(source==='environment')return <details className="rounded border p-3 text-sm"><summary className="cursor-pointer">高级 · 应用凭据</summary><p className="mt-2 text-xs text-muted-foreground">应用凭据来自启动环境。更换应用时请更新环境变量，并重新启动工作台。</p></details>;
  const fields=<div className="mt-2 grid gap-2">
    <p className="text-xs leading-relaxed text-muted-foreground">在开发者后台创建企业自建应用，开通电子表格只读权限。知识库链接还需读取知识库节点的权限。发布生效后，将目标文档的阅读权限授予该应用。</p>
    <div className="flex gap-3 text-xs text-primary">
      <a href="https://open.feishu.cn/app" target="_blank" rel="noreferrer">飞书开发者后台 ↗</a>
      <a href="https://open.feishu.cn/document/ukTMukTMukTM/uQjN3QjL0YzN04CN2cDN?lang=zh-CN" target="_blank" rel="noreferrer">申请权限说明 ↗</a>
    </div>
    <label className="grid gap-1">应用 ID（App ID）<Input ref={appId} type="password" autoComplete="new-password"/></label>
    <label className="grid gap-1">应用密钥（App Secret）<Input ref={secret} type="password" autoComplete="new-password"/></label>
  </div>;
  return <details className="rounded border p-3 text-sm"><summary className="cursor-pointer">{source==='local'?'高级 · 更换已保存的应用凭据':'高级 · 使用自建应用凭据'}</summary>{fields}{source==='local'&&<p className="mt-2 text-xs text-muted-foreground">两项均留空时保留本机凭据。</p>}</details>;
}

type ReadColumns=(signal:AbortSignal)=>Promise<string[]>;
export function compareHeaderNames(headers:string[],library:string[]){
  const source=new Set(headers),local=new Set(library);
  return {shared:[...source].filter(x=>local.has(x)),sourceOnly:[...source].filter(x=>!local.has(x)),localOnly:[...local].filter(x=>!source.has(x))};
}

function HeaderComparison({headers,readColumns}:{headers:string[];readColumns:ReadColumns}){
  const [open,setOpen]=useState(false),[local,setLocal]=useState<string[]>(),[error,setError]=useState('');
  const [attempt,retry]=useState(0);
  useEffect(()=>{
    if(!open)return;
    const abort=new AbortController();setError('');
    readColumns(abort.signal).then(names=>{if(!abort.signal.aborted)setLocal(names);}).catch(e=>{if(!abort.signal.aborted)setError(e.message);});
    return()=>abort.abort();
  },[open,readColumns,attempt]);
  const groups=local?compareHeaderNames(headers,local):undefined;
  return <details className="rounded border p-3 text-xs" onToggle={e=>setOpen(e.currentTarget.open)}><summary className="cursor-pointer">对照已有达人字段</summary>
    <p className="my-2 text-muted-foreground">按完整列名对照上次同步的起始工作表。栏目同名不代表值相同或达人已关联。</p>
    {error?<p role="alert">{error}<Button type="button" variant="link" size="sm" onClick={()=>retry(n=>n+1)}>重试</Button></p>:!groups?<p role="status">正在读取字段…</p>:
      <dl className="grid gap-2">{([['两边同名',groups.shared],['仅飞书原表',groups.sourceOnly],['仅达人资料',groups.localOnly]] as const).map(([label,names])=><div key={label}><dt className="font-medium">{label}（{names.length}）</dt><dd className="mt-1 break-words text-muted-foreground">{names.join('、')||'无'}</dd></div>)}</dl>}
  </details>;
}
type Authorization={message:string;authorizationUrl?:string;setupUrl?:string};
const applicationSetupUrl='https://open.feishu.cn/app';
export function officialAuthorizationUrl(raw:unknown){
  if(typeof raw!=='string')return;
  try{
    const url=new URL(raw);
    if(url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&/(^|\.)(feishu\.cn|larksuite\.com)$/.test(url.hostname))return url.href;
  }catch{/* An invalid or unexpected address should never be opened. */}
}
export function FeishuConnectionCard({source,pending,busy,checking,error,onConnect,onCheck}:{source:FeishuSourceStatus;pending:Authorization|null;busy:boolean;checking:boolean;error:string;onConnect:()=>void;onCheck:()=>void}){
  const connection=source.connector,connected=connection?.connected===true;
  const setup=pending?.setupUrl===applicationSetupUrl;
  const href=setup?undefined:officialAuthorizationUrl(pending?.authorizationUrl);
  const label=connected&&error?'连接状态待核对':connected?'已连接':setup?'需配置应用':href?'等待授权':'未连接';
  const hint=connection?.status&&connection.status!==label?connection.status:'';
  return <section aria-label="飞书账号连接" className="space-y-3 rounded-xl border bg-background p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-3"><span className="grid size-10 shrink-0 place-items-center rounded-xl bg-blue-50 text-blue-600"><Table2 aria-hidden className="size-5"/></span>
        <div><h3 className="text-base font-semibold">飞书</h3><p className="flex items-center gap-1.5 text-xs text-muted-foreground"><span aria-hidden className={'size-2 rounded-full '+(connected&&!error?'bg-emerald-500':'bg-slate-300')}/>{label}</p></div>
      </div>
      {connected||href?<Button type="button" size="sm" variant="outline" disabled={busy||checking} onClick={onCheck}>{checking?'读取中…':'检查连接'}</Button>
        :connection?.available?<Button type="button" size="sm" disabled={busy} onClick={onConnect}><Link2 aria-hidden/>{busy?'请稍候…':'连接飞书'}</Button>:null}
    </div>
    {error?<p role="alert" className="text-xs text-destructive">{error}</p>:setup&&!connected?<p className="text-xs text-muted-foreground">{pending?.message||'配置本机飞书 CLI 的应用后，返回这里连接账号。'}</p>:href&&!connected?<p role="status" className="text-xs text-muted-foreground">请在飞书授权页确认，返回后会检查连接。</p>:hint?<p className="text-xs text-muted-foreground">{hint}</p>:!connection?.available&&!connected?<p className="text-xs text-muted-foreground">此工作台暂未提供账号授权，可在高级设置中使用应用凭据。</p>:null}
    {setup&&!connected&&<a href={applicationSetupUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-primary underline">打开飞书应用设置<ArrowUpRight aria-hidden className="size-3.5"/></a>}
    {href&&!connected&&<div className="flex flex-wrap items-center gap-4"><a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-primary underline">打开飞书授权页<ArrowUpRight aria-hidden className="size-3.5"/></a>{connection?.available&&<button type="button" className="text-xs text-muted-foreground underline" disabled={busy} onClick={onConnect}>重新发起授权</button>}</div>}
  </section>;
}
export function FeishuSource({source,onStatus,onSynced,readCreatorColumns,setupRequested,onSetupClosed}:{source:FeishuSourceStatus|null|undefined;onStatus:(value:FeishuSourceStatus|null)=>void;onSynced:(previousUrl:string|null,next:FeishuSourceStatus)=>void;readCreatorColumns:ReadColumns;setupRequested:boolean;onSetupClosed:()=>void}){
  const [open,setOpen]=useState(false),[draft,setDraft]=useState<SourceDraft>();
  const [operation,setOperation]=useState<''|'save'|'sync'|'connect'>(''), [loadAttempt,retry]=useState(0);
  const [authorization,setAuthorization]=useState<Authorization|null>(null),[connectError,setConnectError]=useState(''),[checking,setChecking]=useState(false);
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[confirmGeneration,setConfirmGeneration]=useState<number|null>(null);
  const [receiptGeneration,setReceiptGeneration]=useState<number|null>(null);
  const appId=useRef<HTMLInputElement>(null),secret=useRef<HTMLInputElement>(null);
  const active=useRef(false),locked=useRef(false),setupHandled=useRef(false),checkingRef=useRef(false),readVersion=useRef(0);
  const syncedHandler=useRef(onSynced);syncedHandler.current=onSynced;
  useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
  const read=useCallback(async(signal?:AbortSignal)=>{
    const version=++readVersion.current;
    const next=await rd1<FeishuSourceStatus>('/feishu');
    if(!signal?.aborted&&active.current&&version===readVersion.current)onStatus(next);
    return next;
  },[onStatus]);
  useEffect(()=>{
    const controller=new AbortController();
    read(controller.signal).catch(e=>{if(!controller.signal.aborted){onStatus(null);setError(e.message);}});
    return()=>controller.abort();
  },[read,onStatus,loadAttempt]);
  useEffect(()=>{
    if(!setupRequested){setupHandled.current=false;return;}
    if(source&&!setupHandled.current){setupHandled.current=true;setDraft(editSource(source));setError('');setNotice('');setOpen(true);}
  },[setupRequested,source]);
  const checkConnection=useCallback(async()=>{
    if(locked.current||checkingRef.current)return;
    checkingRef.current=true;setChecking(true);
    try{await read();if(active.current)setConnectError('');}
    catch(e){if(active.current)setConnectError((e as Error).message);}
    finally{checkingRef.current=false;if(active.current)setChecking(false);}
  },[read]);
  useEffect(()=>{
    if(!authorization||!open)return;
    if(source?.connector?.connected){setAuthorization(null);setConnectError('');return;}
    if(!authorization.authorizationUrl)return;
    const check=()=>{if(document.visibilityState==='visible')void checkConnection();};
    const timer=window.setInterval(check,5000);
    window.addEventListener('focus',check);
    return()=>{window.clearInterval(timer);window.removeEventListener('focus',check);};
  },[authorization,open,source?.connector?.connected,checkConnection]);
  function manage(){
    if(!source){setError('');retry(n=>n+1);return;}
    setDraft(editSource(source));setNotice('');setError('');setConnectError('');setOpen(true);
    if(source.connector)void checkConnection();
  }
  function close(){
    if(locked.current)return;
    const changed=draft&&source&&JSON.stringify(draft)!==JSON.stringify(editSource(source));
    if((changed||appId.current?.value||secret.current?.value)&&!window.confirm('放弃尚未保存的飞书来源设置？'))return;
    if(setupRequested)onSetupClosed();setDraft(undefined);setOpen(false);setError('');setConnectError('');
  }
  async function connect(){
    if(locked.current||!source?.connector?.available||source.connector.connected)return;
    if(!open){setDraft(editSource(source));setOpen(true);}
    locked.current=true;setOperation('connect');setAuthorization(null);setConnectError('');setError('');setNotice('');
    let popup:Window|null=null;
    try{
      // Reserve the tab inside the click. The returned official link remains available when popups are blocked.
      try{popup=window.open('about:blank','_blank');if(popup){popup.opener=null;popup.document.title='正在前往飞书授权';popup.document.body.textContent='正在获取飞书授权地址…';}}catch{popup?.close();popup=null;}
      const next=await rd1<Authorization>('/feishu/connect',{});
      if(!active.current){popup?.close();return;}
      const href=officialAuthorizationUrl(next.authorizationUrl);
      if(next.authorizationUrl&&!href)throw new Error('未收到有效的飞书官方授权地址，请重新连接。');
      if(next.setupUrl&&(next.setupUrl!==applicationSetupUrl||href))throw new Error('未收到有效的飞书应用设置地址，请重新连接。');
      if(href&&popup&&!popup.closed){
        try{const link=popup.document.createElement('a');link.href=href;link.rel='noreferrer';popup.document.body.appendChild(link);link.click();}catch{popup.close();}
      }else if(!href)popup?.close();
      if(href||next.setupUrl)setAuthorization({message:next.message,authorizationUrl:href,setupUrl:next.setupUrl});
      try{
        const status=await read();
        if(active.current&&!href&&!next.setupUrl&&!status.connector?.connected){
          setConnectError(next.message&&!next.message.includes('已连接')?next.message:'未取得飞书账号授权，请再次连接。');
        }
      }catch(e){if(active.current)setConnectError((e as Error).message);}
    }catch(e){popup?.close();if(active.current)setConnectError((e as Error).message);}
    finally{locked.current=false;if(active.current)setOperation('');}
  }
  async function save(e:React.FormEvent){
    e.preventDefault();if(!draft||locked.current)return;
    const id=appId.current?.value.trim(), key=secret.current?.value;
    if(!!id!==!!key){setError('请同时填写应用 ID 和应用密钥，或都留空沿用当前凭据。');return;}
    locked.current=true;setOperation('save');setError('');setNotice('');
    try{
      const next=await rd1<FeishuSourceStatus>('/feishu',{...draft,url:draft.url.trim(),nameColumn:draft.nameColumn.trim(),profileColumn:draft.profileColumn.trim(),...(id&&key?{appId:id,appSecret:key}:{})},'PUT');
      if(!active.current)return;
      ++readVersion.current;onStatus(next);if(setupRequested)onSetupClosed();setOpen(false);setDraft(undefined);
      setNotice(next.configured||next.connector?.connected?'来源设置已保存。点击“更新飞书”读取原表。':next.connector?.available?'工作表链接已保存。连接飞书后即可更新原表。':'工作表链接已保存。在高级设置中配置应用凭据后即可更新原表。');
    }catch(e){
      if(!active.current)return;
      setError((e as Error).message);
      if(generationConflict(e)){try{const latest=await read();if(active.current){if(appId.current)appId.current.value='';if(secret.current)secret.current.value='';setDraft(editSource(latest));setError('来源已由其他页面修改。已载入最新设置，请核对后再保存。');}}catch{/* existing error remains actionable */}}
    }finally{locked.current=false;if(active.current)setOperation('');}
  }
  async function sync(generation:number,allowEmpty=false){
    if(locked.current)return;
    locked.current=true;setOperation('sync');setError('');setNotice('');
    try{
      const next=await rd1<FeishuSourceStatus>('/feishu/sync',{generation,...(allowEmpty?{allowEmpty:true}:{})});
      if(!active.current)return;
      ++readVersion.current;onStatus(next);setConfirmGeneration(null);syncedHandler.current(source?.syncedUrl??null,next);
      const r=next.receipt;
      setReceiptGeneration(r?next.generation:null);
      setNotice(r?`更新完成 · 共 ${r.total} 行，新增 ${r.added}、变更 ${r.updated}、移除 ${r.removed}、未变 ${r.unchanged}。`:'飞书原表已更新。');
    }catch(e){
      if(!active.current)return;
      if(!allowEmpty&&emptyConfirmation(e)){setConfirmGeneration(generation);return;}
      setConfirmGeneration(null);setError((e as Error).message);
      if(generationConflict(e)){try{await read();}catch{/* Keep the existing snapshot visible. */}}
    }finally{locked.current=false;if(active.current)setOperation('');}
  }
  const canSync=!!(source?.configured||source?.connector?.connected)&&!!source?.url;
  const needsConnect=!!source?.connector?.available&&!source.connector.connected&&!source.configured;
  function update(){if(canSync&&source)void sync(source.generation);else if(needsConnect&&!authorization)void connect();else manage();}
  const changedSource=!!source?.syncedUrl&&source.url!==source.syncedUrl;
  return <>
    <div className="flex flex-wrap items-center gap-1" aria-label="飞书来源操作">
      <Button size="sm" variant="outline" disabled={!!operation||source===undefined} onClick={update}>{canSync?<RefreshCw aria-hidden className={operation==='sync'?'animate-spin':''}/>:<Link2 aria-hidden/>}{operation==='sync'?'更新中…':canSync?'更新飞书':needsConnect&&!authorization?'连接飞书':authorization?.setupUrl?'查看飞书设置':authorization?'查看飞书授权':'飞书来源'}</Button>
      <Button size="icon" className="size-8" variant="ghost" aria-label="管理飞书来源" title="管理飞书来源" disabled={!!operation||!source} onClick={manage}><Settings2 aria-hidden/></Button>
    </div>
    {!open&&error&&<div role="alert" className="basis-full text-right text-sm text-destructive">{error} {source===null&&<Button size="sm" variant="link" onClick={manage}>重新读取</Button>}</div>}
    {notice&&!open&&<p role="status" className="basis-full text-right text-xs text-muted-foreground">{notice}</p>}
    {!open&&notice&&receiptGeneration===source?.generation&&!!source?.sheets?.length&&<FeishuSheetReceipt sheets={source.sheets}/>}
    {changedSource&&!open&&<p className="basis-full text-right text-xs text-amber-800">当前展示上次同步的「{source.title||'飞书原表'}」。{sameFeishuDocument(source.url,source.syncedUrl!)?'更新成功后按新链接确定起始页。':'更新成功后会切换到新文档。'}</p>}
    <Dialog open={open} onOpenChange={value=>{if(!value)close();}}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-lg">
        <DialogTitle>飞书来源</DialogTitle>
        <DialogDescription>粘贴电子表格链接即可同步整份文档。链接中的工作表会作为默认打开的起始页。</DialogDescription>
        {source&&<FeishuConnectionCard source={source} pending={authorization} busy={!!operation} checking={checking} error={connectError} onConnect={()=>void connect()} onCheck={()=>void checkConnection()}/>}
        {draft&&source&&<form onSubmit={save}><fieldset disabled={!!operation} className="grid min-w-0 gap-4">
          <label className="grid gap-1 text-sm">工作表链接<Input required type="url" autoComplete="off" value={draft.url} onChange={e=>setDraft({...draft,url:e.target.value})} placeholder="粘贴飞书电子表格或知识库表格链接"/></label>
          {source.url&&<a className="w-fit text-xs text-primary hover:underline" href={source.url} target="_blank" rel="noreferrer">打开飞书原表 ↗</a>}
          <details className="rounded border p-3 text-sm"><summary className="cursor-pointer">起始页的表头与列映射</summary>
          <p className="mt-2 text-xs leading-relaxed text-muted-foreground">默认从第 1 行读取表头。名称列和主页列留空时会按常用列名识别。若同类列有多个，请填写原表的准确列名。主页未识别的行仍保留在原表中。</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <label className="grid gap-1 text-sm">表头行<Input required type="number" min={1} max={1000} step={1} value={draft.headerRow||''} onChange={e=>setDraft({...draft,headerRow:Number(e.target.value)})}/></label>
            <label className="grid gap-1 text-sm">达人名称列<Input list="feishu-known-headers" value={draft.nameColumn} onChange={e=>setDraft({...draft,nameColumn:e.target.value})} placeholder="自动识别"/></label>
            <label className="grid gap-1 text-sm">主页链接列<Input list="feishu-known-headers" value={draft.profileColumn} onChange={e=>setDraft({...draft,profileColumn:e.target.value})} placeholder="自动识别"/></label>
          </div>
          <datalist id="feishu-known-headers">{source.headers.map(h=><option key={h} value={h}/>)}</datalist>
          </details>
          {source.syncedAt&&<details className="rounded border p-3 text-xs"><summary className="cursor-pointer">上次同步 · {source.title||'飞书原表'} · {at(source.syncedAt)}</summary>
            <p className="my-2 break-all text-muted-foreground">{source.syncedUrl}</p>
            {!!source.sheets?.length&&<FeishuSheetReceipt sheets={source.sheets}/>}
            <p className="mt-2">起始页表头（{source.headers.length} 列）</p><p className="mt-1 break-words">{source.headers.join('、')||'无列'}</p>
          </details>}
          {!!source.syncedAt&&<HeaderComparison headers={source.headers} readColumns={readCreatorColumns}/>}
          <FeishuCredentials source={source.credentialSource} appId={appId} secret={secret}/>
          {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={!!operation} onClick={close}>取消</Button><Button type="submit" disabled={!!operation}>{operation==='save'?'正在保存…':'保存来源'}</Button></div>
        </fieldset></form>}
      </DialogContent>
    </Dialog>
    <Dialog open={confirmGeneration!==null} onOpenChange={value=>{if(!value&&!locked.current)setConfirmGeneration(null);}}>
      <DialogContent><DialogTitle>用空表更新飞书名单？</DialogTitle><DialogDescription>整份文档的工作表合计 0 行。继续更新将清空本地飞书来源名单，已建立的达人档案与项目记录仍保留。</DialogDescription>
        <div className="flex justify-end gap-2"><Button variant="outline" disabled={!!operation} onClick={()=>setConfirmGeneration(null)}>保留上次名单</Button><Button variant="destructive" disabled={!!operation} onClick={()=>{if(confirmGeneration!==null)void sync(confirmGeneration,true);}}>确认清空飞书来源名单</Button></div>
      </DialogContent>
    </Dialog>
  </>;
}
