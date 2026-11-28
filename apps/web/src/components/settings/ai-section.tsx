import {useEffect, useState} from 'react';
import {Box, Check, Plus} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {aiApi, type AiConfigStatus} from '@/lib/api/ai';
import {fetchModelProfiles, saveModelProfile, setDefaultModel, testModelProfile, type ModelProfile, type ModelProfiles} from '@/lib/api/model-profiles';

type Props={onDirtyChange?:(dirty:boolean)=>void;onSaved?:(status:AiConfigStatus)=>void;onReturn?:()=>void;returnLabel?:string};
const blank={id:'',label:'',endpoint:'',model:'',hasKey:false,enabled:true,contextWindow:null};

export function AiSection({onDirtyChange,onSaved,onReturn,returnLabel='返回原任务'}:Props={}) {
  const [list,setList]=useState<ModelProfiles>(),[editing,setEditing]=useState<ModelProfile|null>(null);
  const [initial,setInitial]=useState<ModelProfile|null>(null),[key,setKey]=useState(''),[busy,setBusy]=useState(false);
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[attempt,setAttempt]=useState(0);
  const dirty=!!editing&&(JSON.stringify(initial)!==JSON.stringify(editing)||!!key);
  useEffect(()=>{onDirtyChange?.(dirty);return()=>onDirtyChange?.(false);},[dirty,onDirtyChange]);
  useEffect(()=>{let live=true;setError('');fetchModelProfiles().then(next=>{if(live)setList(next);}).catch(e=>{if(live)setError(e.message);});return()=>{live=false;};},[attempt]);
  function edit(profile:ModelProfile|null){
    setInitial(profile);setEditing(profile);setKey('');setNotice('');setError('');
  }
  const addressChanged=!!initial?.hasKey&&editing?.endpoint.trim().replace(/\/+$/,'')!==initial.endpoint.trim().replace(/\/+$/,'');
  async function act(action:()=>Promise<void>){
    if(busy)return;
    setError('');setNotice('');setBusy(true);
    try{await action();}catch(e){setError((e as Error).message);}finally{setBusy(false);}
  }
  async function updateList(next:ModelProfiles){
    setList(next);
    if(onSaved)onSaved(await aiApi.status());
  }
  function save(clearKey=false){
    if(!editing)return;
    const {id,label,endpoint,model,enabled,contextWindow}=editing;
    void act(async()=>{
      const next=await saveModelProfile({id:id||undefined,label:label.trim()||model.trim(),endpoint:endpoint.trim(),model:model.trim(),enabled,contextWindow,apiKey:clearKey?undefined:key||undefined,clearKey});
      await updateList(next);edit(null);setNotice(clearKey?'已清除这个模型的密钥。':'模型已保存。');
    });
  }
  return <section className="max-w-3xl space-y-4">
    <header className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-lg font-semibold">我的模型</h2><p className="mt-1 text-sm text-muted-foreground">保存常用模型。新任务使用默认模型，找人时也可以单独选择。</p></div>
      {list&&!editing&&<Button size="sm" onClick={()=>edit({...blank})}><Plus size={15}/>添加模型</Button>}</header>
    {error&&<p role="alert" className="text-sm text-destructive">{error} {!list&&<Button variant="link" onClick={()=>setAttempt(x=>x+1)}>重试</Button>}</p>}
    {notice&&<p role="status" className="text-sm text-muted-foreground">{notice}</p>}
    {!list&&!error&&<p role="status">正在读取模型…</p>}
    {list&&!editing&&<div className="divide-y rounded-lg border">{!list.profiles.length&&<p className="p-4 text-sm text-muted-foreground">还没有保存模型。</p>}
      {list.profiles.map(p=><div key={p.id} className="flex flex-wrap items-center gap-3 p-4"><Box aria-hidden="true" size={19} className="text-primary"/>
        <div className="min-w-36 flex-1"><div className="flex flex-wrap items-center gap-2"><strong className="text-sm">{p.label}</strong>
        {list.defaultId===p.id&&<span className="inline-flex items-center gap-1 text-xs text-primary"><Check size={13}/>默认</span>}</div>
        <p className="break-all text-xs text-muted-foreground">{p.label!==p.model&&p.model+' · '}{!p.enabled?'已停用':!p.hasKey?'待填写密钥':p.endpoint}</p></div>
        {list.defaultId!==p.id&&<Button size="sm" variant="ghost" disabled={busy||!p.hasKey||!p.enabled} onClick={()=>void act(async()=>{await updateList(await setDefaultModel(p.id));setNotice('默认模型已切换到 '+p.label+'。');})}>设为默认</Button>}
        <Button size="sm" variant="outline" disabled={busy} onClick={()=>edit(p)}>编辑</Button></div>)}
    </div>}
    {editing&&<form className="space-y-4 rounded-lg border bg-muted/20 p-4" onSubmit={e=>{e.preventDefault();save();}}>
      <h3 className="font-semibold">{editing.id?'编辑模型':'添加模型'}</h3>
      <div className="grid gap-3 sm:grid-cols-2"><label className="grid gap-1 text-sm">显示名称<Input autoFocus value={editing.label} placeholder="如 日常找人" onChange={e=>setEditing({...editing,label:e.target.value})}/></label>
      <label className="grid gap-1 text-sm">模型 ID<Input required value={editing.model} placeholder="服务商提供的模型名称" onChange={e=>setEditing({...editing,model:e.target.value})}/></label></div>
      <label className="grid gap-1 text-sm">服务地址<Input required type="url" value={editing.endpoint} placeholder="https://…/v1" onChange={e=>setEditing({...editing,endpoint:e.target.value})}/></label>
      <label className="grid gap-1 text-sm">API 密钥<Input type="password" autoComplete="new-password" value={key} onChange={e=>setKey(e.target.value)} placeholder={addressChanged?'请填写新服务的密钥':editing.hasKey?'已保存，留空沿用':'粘贴此服务的密钥'}/></label>
      <details><summary className="cursor-pointer text-sm text-muted-foreground">更多设置</summary><div className="mt-3 grid gap-3">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={editing.enabled} onChange={e=>setEditing({...editing,enabled:e.target.checked})}/>启用这个模型</label>
        <label className="grid max-w-xs gap-1 text-sm">上下文窗口（tokens，可选）<Input type="number" min="1" step="1" value={editing.contextWindow??''} placeholder="以服务商公布的上限为准" onChange={e=>setEditing({...editing,contextWindow:e.target.value?Number(e.target.value):null})}/></label>
        {editing.hasKey&&<button type="button" className="w-fit text-sm text-destructive" disabled={busy} onClick={()=>{if(window.confirm('清除这个模型在本机保存的密钥？'))save(true);}}>清除密钥</button>}</div></details>
      <div className="flex flex-wrap items-center gap-2"><Button size="sm" disabled={busy||!editing.model.trim()||!editing.endpoint.trim()||!!(addressChanged&&!key&&editing.enabled)}>保存模型</Button>
        <Button size="sm" type="button" variant="ghost" disabled={busy} onClick={()=>{if(!dirty||window.confirm('放弃尚未保存的修改？'))edit(null);}}>取消</Button>
        {editing.id&&<Button size="sm" type="button" variant="link" title="仅发送合成测试消息" disabled={busy||dirty||!editing.hasKey||!editing.enabled} onClick={()=>void act(async()=>{const verified=await testModelProfile(editing.id);setNotice(verified.model+' 已验证连接与 JSON 响应，耗时 '+verified.latencyMs+' ms。');})}>测试连接</Button>}</div>
    </form>}
    {onReturn&&!editing&&<Button type="button" variant="outline" onClick={onReturn}>{returnLabel}</Button>}
    <details className="text-xs text-muted-foreground"><summary className="w-fit cursor-pointer">模型能看到哪些资料？</summary><p className="mt-2 leading-6">找人时发送问题、最近的对话和查询条件，名单在本机查询。内容复核按任务范围发送已选笔记。测试连接只发送一条合成消息。密钥保存在本机。</p></details>
  </section>;
}
