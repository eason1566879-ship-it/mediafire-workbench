import {useState} from 'react';
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Plus} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {customFieldsApi, type CustomFieldEntity, type CustomFieldType} from '@/lib/api/creators';

const subjects = [
  {key:'creator', title:'达人资料', where:'达人档案 → 补充字段', example:'常驻城市'},
  {key:'account', title:'平台账号', where:'达人档案 → 补充字段 → 对应账号', example:'是否可以直播'},
  {key:'opportunity', title:'项目中的达人', where:'项目达人名单 → 合作详情 → 项目达人补充字段', example:'寄样进度'},
] as const;
const types: Record<CustomFieldType,string> = {text:'文本',number:'数字',date:'日期',single_select:'单选',multi_select:'多选',boolean:'是 / 否'};

export function FieldsSection() {
  const [entity,setEntity] = useState<CustomFieldEntity>('creator');
  return <section className="max-w-3xl space-y-5">
    <header><h2 className="text-lg font-semibold">自定义字段</h2>
      <p className="mt-1 text-sm text-muted-foreground">给本机档案补充团队需要记录的信息。先选择要把这项资料记在哪里。</p>
    </header>
    <div className="inline-flex flex-wrap gap-1 rounded-lg bg-muted p-1" aria-label="资料归属">
      {subjects.map(s=><button type="button" key={s.key} aria-pressed={s.key===entity} onClick={()=>setEntity(s.key)}
        className={'rounded-md px-3 py-1.5 text-sm '+(s.key===entity?'bg-background font-medium text-primary shadow-sm':'text-muted-foreground')}>{s.title}</button>)}
    </div>
    {subjects.map(s=><div key={s.key} hidden={entity!==s.key}><FieldList subject={s} active={entity===s.key}/></div>)}
  </section>;
}

function FieldList({subject,active}:{subject:typeof subjects[number];active:boolean}) {
  const qc=useQueryClient();
  const fields=useQuery({queryKey:['custom-fields',subject.key],queryFn:()=>customFieldsApi.list(subject.key),enabled:active});
  const [creating,setCreating]=useState(false),[name,setName]=useState(''),[kind,setKind]=useState<CustomFieldType>('text'),[options,setOptions]=useState('');
  const [renaming,setRenaming]=useState(''),[renameValue,setRenameValue]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const choice=kind==='single_select'||kind==='multi_select';
  const choices=options.split(/[,，、\n]/).map(value=>value.trim()).filter(Boolean);
  async function change(action:()=>Promise<unknown>,done:()=>void,message:string){
    if(busy)return;
    setBusy(true);setError('');setNotice('');
    try{await action();done();await qc.invalidateQueries({queryKey:['custom-fields']});setNotice(message);}
    catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }
  function create(){
    void change(()=>customFieldsApi.create({entityType:subject.key,displayName:name.trim(),fieldType:kind,options:choice?choices:[]}),()=>{
      setName('');setKind('text');setOptions('');setCreating(false);
    },'已添加字段，可在对应档案填写。');
  }
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
      <div><h3 className="font-medium">{subject.title}的补充字段</h3>
        <p className="mt-1 text-sm text-muted-foreground">填写位置 · {subject.where}</p>
        {subject.key==='opportunity'&&<p className="text-xs text-muted-foreground">同一达人在这个项目里的各次合作共用。</p>}</div>
      {!creating&&<Button size="sm" onClick={()=>{setError('');setNotice('');setCreating(true);}}><Plus size={15}/>新增字段</Button>}
    </div>
    {creating&&<form className="grid gap-3 rounded-lg border bg-muted/25 p-4" onSubmit={e=>{e.preventDefault();if(name.trim()&&(!choice||choices.length))create();}}>
      <div className="grid gap-3 sm:grid-cols-[1fr_9rem]"><label className="grid gap-1 text-sm">字段名称<Input autoFocus value={name} onChange={e=>setName(e.target.value)} placeholder={'如'+subject.example} required disabled={busy}/></label>
        <label className="grid gap-1 text-sm">填写方式<select className="h-9 rounded-md border bg-background px-2" value={kind} disabled={busy} onChange={e=>setKind(e.target.value as CustomFieldType)}>{Object.entries(types).map(([key,title])=><option key={key} value={key}>{title}</option>)}</select></label></div>
      {choice&&<label className="grid gap-1 text-sm">可选值<Input value={options} onChange={e=>setOptions(e.target.value)} placeholder="多个选项用逗号隔开" disabled={busy} required/></label>}
      <div className="flex gap-2"><Button size="sm" type="submit" disabled={busy||!name.trim()||(choice&&!choices.length)}>保存字段</Button><Button size="sm" type="button" variant="ghost" disabled={busy} onClick={()=>{setCreating(false);setError('');}}>收起</Button></div>
    </form>}
    {fields.isPending?<p role="status">正在读取字段…</p>:fields.error?<p role="alert">{fields.error.message} <Button variant="link" onClick={()=>fields.refetch()}>重试</Button></p>:!fields.data.length&&!creating?<p className="py-3 text-sm text-muted-foreground">还没有补充字段。可以从「{subject.example}」开始。</p>:null}
    {fields.data?.map(f=><div key={f.id} className="flex flex-wrap items-center justify-between gap-3 border-b pb-3 text-sm">
      {renaming===f.id?<form className="flex flex-wrap items-center gap-2" onSubmit={e=>{e.preventDefault();if(renameValue.trim())void change(()=>customFieldsApi.rename(f.id,renameValue.trim()),()=>setRenaming(''),'已更新字段名称。');}}>
        <Input aria-label="新的字段名称" value={renameValue} onChange={e=>setRenameValue(e.target.value)} autoFocus/>
        <Button size="sm" disabled={busy||!renameValue.trim()}>保存名称</Button><Button size="sm" type="button" variant="ghost" onClick={()=>setRenaming('')}>取消</Button>
      </form>:<><div><strong className="font-medium">{f.displayName}</strong><span className="ml-3 text-muted-foreground">{types[f.fieldType]}{!f.active?' · 已停用，历史值保留':''}</span>
      {!!f.options?.length&&<p className="text-xs text-muted-foreground">{f.options.join('、')}</p>}</div>
      <div className="flex gap-1"><Button size="sm" variant="ghost" disabled={busy} onClick={()=>{setRenameValue(f.displayName);setRenaming(f.id);}}>改名</Button>
      {f.active&&<Button size="sm" variant="ghost" disabled={busy} onClick={()=>{if(window.confirm('停用「'+f.displayName+'」？已填写的值会保留。'))void change(()=>customFieldsApi.deactivate(f.id),()=>{},'字段已停用。');}}>停用</Button>}</div></>}
    </div>)}
    {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}{notice&&<p role="status" className="text-sm text-muted-foreground">{notice}</p>}
  </div>;
}
