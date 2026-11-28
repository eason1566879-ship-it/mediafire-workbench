import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api/client';
import type { AiConfigStatus, AiResult, BriefDraft, ScriptDraft, SummaryDraft, ScriptMode } from '@/lib/api/ai';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useDirtyProtection } from './projects-page';
import { AiSection } from '@/components/settings/ai-section';

type Kind='brief'|'script'|'summary';
type Draft=BriefDraft|ScriptDraft|SummaryDraft;
const labels:Record<Kind,string>={brief:'AI 提取需求条件',script:'AI 起草沟通话术',summary:'AI 整理沟通摘要'};
function draftText(kind:Kind,draft:Draft):string {
 if(kind==='script')return (draft as ScriptDraft).text;
 if(kind==='summary')return (draft as SummaryDraft).summary??'';
 const d=draft as BriefDraft;
 return [d.platform&&`平台：${d.platform}`,d.domain&&`内容方向：${d.domain}`,d.budgetText&&`预算：${d.budgetText}`,d.targetCount!=null&&`目标人数：${d.targetCount}`,d.deadline&&`截止日：${d.deadline}`,d.followersMin!=null&&`粉丝下限：${d.followersMin}`,d.followersMax!=null&&`粉丝上限：${d.followersMax}`,...d.conditions.map(c=>`${c.field}：${c.suggestion??'待确认'}${c.evidence?`（依据：${c.evidence}）`:''}`)].filter(Boolean).join('\n');
}

/** AI output stays in this local draft until the user explicitly copies or applies it. */
export function AiAssistance({kind,targetVersion,onApply,disabled=false,onDirty}:{kind:Kind;targetVersion:string|number;onApply?:(text:string)=>void;disabled?:boolean;onDirty?:()=>void}){
 const [open,setOpen]=useState(false),[source,setSource]=useState(''),[reviewed,setReviewed]=useState(false),[mode,setMode]=useState<ScriptMode>('first_contact'),[busy,setBusy]=useState(false),[status,setStatus]=useState<AiConfigStatus|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[result,setResult]=useState<AiResult<Draft>|null>(null),[output,setOutput]=useState(''),[resultVersion,setResultVersion]=useState<string|number>('');
 const [configOpen,setConfigOpen]=useState(false),[configDirty,setConfigDirty]=useState(false);
 const generation=useRef(0);useDirtyProtection(open&&!!(source||output||configDirty));
 const requestSource=useRef('');
 useEffect(()=>()=>{generation.current++;},[]);
 useEffect(()=>{if(!open)return;let live=true;api.get<AiConfigStatus>('/api/ai/status').then(s=>{if(live)setStatus(s);}).catch(e=>{if(live)setError((e as Error).message);});return()=>{live=false;};},[open]);
 const stale=!!result&&(targetVersion!==resultVersion||requestSource.current!==JSON.stringify([source,mode]));
 async function generate(){const run=++generation.current;setBusy(true);setError('');setNotice('');setResult(null);setOutput('');requestSource.current=JSON.stringify([source,mode]);const version=targetVersion;
  try{const endpoint=kind==='brief'?'extract-brief':kind==='summary'?'summarize':'script';const body=kind==='brief'?{briefText:source}:kind==='summary'?{rawText:source}:{mode,project:{conditions:source}};const response=await api.post<AiResult<Draft>>(`/api/ai/${endpoint}`,body);if(run!==generation.current)return;setResult(response);setResultVersion(version);if(response.status==='ready'&&response.draft)setOutput(draftText(kind,response.draft));}
  catch(e){if(run===generation.current)setError((e as Error).message);}finally{if(run===generation.current)setBusy(false);}
 }
 function cancel(){generation.current++;setBusy(false);setNotice('已停止等待，本次返回结果将被丢弃。已发出的生成请求无法撤回。');}
 if(!open)return <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={()=>setOpen(true)}>{labels[kind]}（可选）</Button>;
 return <section className="rounded-lg border bg-muted/20 p-4 space-y-3 text-sm"><div className="flex items-center justify-between gap-2"><h3 className="font-semibold">{labels[kind]}</h3><Button type="button" size="sm" variant="ghost" onClick={()=>{if((source||output||configDirty)&&!window.confirm('关闭会丢弃此处未保存的 AI 配置和未采用的草稿，确定吗？'))return;generation.current++;setConfigOpen(false);setConfigDirty(false);setOpen(false);setBusy(false);setSource('');setOutput('');setResult(null);setReviewed(false);}}>关闭</Button></div>
 <p className="text-xs text-muted-foreground">只发送你在下方选择粘贴的文本。请先删除姓名、联系方式和私密备注；服务端还会遮蔽可识别的手机号、邮箱和微信号。AI 建议需人工复核。</p>
 {status&&!status.configured&&<div role="status" className="rounded-md border p-3 space-y-2"><p>AI 未配置或已关闭。可以在这里完成配置，项目表单和已写内容会保留。</p><Button type="button" variant="outline" size="sm" onClick={()=>setConfigOpen(true)}>配置 AI 服务</Button></div>}
 {status?.configured&&!configOpen&&<Button type="button" variant="ghost" size="sm" disabled={busy} onClick={()=>setConfigOpen(true)}>查看或验证 AI 配置</Button>}
 {configOpen&&<div className="space-y-2"><AiSection onDirtyChange={setConfigDirty} onSaved={setStatus} onReturn={()=>{setConfigDirty(false);setConfigOpen(false);}} returnLabel="保存并回到草稿"/><Button type="button" variant="ghost" size="sm" onClick={()=>{if(configDirty&&!window.confirm('放弃尚未保存的 AI 配置并回到草稿？'))return;setConfigDirty(false);setConfigOpen(false);}}>回到草稿</Button></div>}
 {kind==='script'&&<label className="block text-xs">用途<select className="mt-1 h-9 w-full rounded-md border bg-card px-2" disabled={busy} value={mode} onChange={e=>{setMode(e.target.value as ScriptMode);setReviewed(false);}}><option value="first_contact">初次联系</option><option value="inquiry">询价</option><option value="followup">跟进</option></select></label>}
 <label className="block space-y-1">{kind==='brief'?'待提取的需求文本':kind==='summary'?'待整理的沟通片段':'本次话术所需的最少背景'}<Textarea value={source} disabled={busy} onChange={e=>{setSource(e.target.value);setReviewed(false);onDirty?.();}} placeholder="仅粘贴本次确实需要使用的信息"/></label>
 <label className="flex gap-2 text-xs items-start"><input type="checkbox" checked={reviewed} disabled={busy} onChange={e=>setReviewed(e.target.checked)}/>我已检查以上发送内容，同意将其发给设置中的 AI 服务。</label>
 <div className="flex gap-2"><Button type="button" size="sm" disabled={disabled||busy||!reviewed||!source.trim()||!status?.configured} onClick={generate}>{busy?'生成中…':'生成草稿'}</Button>{busy&&<Button type="button" size="sm" variant="outline" onClick={cancel}>停止等待</Button>}</div>
 {error&&<p role="alert" className="text-destructive">{error}。输入已保留，可稍后重试。</p>}{notice&&<p role="status" className="text-xs text-muted-foreground">{notice}</p>}
 {result&&result.status!=='ready'&&<p role="alert" className="text-destructive">{result.message}</p>}
 {result?.status==='ready'&&<div className="space-y-3 border-t pt-3"><p className="font-medium">待复核草稿 · 未保存、未发送给联系人</p><Textarea aria-label="AI 草稿" className="min-h-[140px]" value={output} onChange={e=>setOutput(e.target.value)}/>{kind==='summary'&&result.draft&&<dl className="text-xs space-y-2">{([['报价原文',(result.draft as SummaryDraft).quoteText],['档期原文',(result.draft as SummaryDraft).schedule],['限制条件',(result.draft as SummaryDraft).constraints],['下一步建议',(result.draft as SummaryDraft).nextActionCandidate]] as const).filter(([,v])=>v).map(([label,value])=><div key={label}><dt className="text-muted-foreground">{label}</dt><dd>{value}</dd></div>)}<div><dt className="text-muted-foreground">原文依据</dt><dd>{(result.draft as SummaryDraft).evidenceSnippets.join('；')||'未提供，请对照原文'}</dd></div></dl>}{stale&&<p role="alert" className="text-destructive">输入内容或目标资料已变化，请重新生成并复核后再采用。</p>}<div className="flex flex-wrap gap-2"><Button type="button" variant="outline" size="sm" disabled={!output.trim()} onClick={async()=>{try{await navigator.clipboard.writeText(output);setNotice('草稿已复制，尚未发送给联系人。');}catch{setError('复制失败，请手动选取草稿文本');}}}>复制草稿</Button>{onApply&&<Button type="button" size="sm" disabled={disabled||stale||!output.trim()} onClick={()=>{onApply(output);setNotice('已填入表单，仍需检查并点击表单保存。');setResult(null);setOutput('');setSource('');setReviewed(false);}}>{kind==='brief'?'追加到需求摘要':'填入本次沟通结果'}</Button>}</div></div>}
 </section>;
}
