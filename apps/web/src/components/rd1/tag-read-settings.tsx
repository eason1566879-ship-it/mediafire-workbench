import {useId,useState} from 'react';
import type {TagReadSettings} from '../../../../server/src/domain/tagging-contracts';
import {Button} from '@/components/ui/button';

export function readPaceLabel(settings:TagReadSettings){
 return settings.mode==='manual'?'手动读取下一篇':`笔记打开间隔至少 ${settings.intervalSeconds} 秒`;
}

export function readInterval(value:string){
 if(!/^\d+$/.test(value))return null;
 const seconds=Number(value);
 return Number.isInteger(seconds)&&seconds>=3&&seconds<=3600?seconds:null;
}

export function TagReadSettingsEditor({settings,busy,onSave,onCancel}:{settings:TagReadSettings;busy:boolean;onSave:(next:TagReadSettings)=>void;onCancel:()=>void}){
 const id=useId(),[mode,setMode]=useState(settings.mode),[text,setText]=useState(String(settings.intervalSeconds));
 const seconds=mode==='manual'?settings.intervalSeconds:readInterval(text);
 return <fieldset disabled={busy} className="rounded-md border p-3 text-sm space-y-2">
  <legend className="px-1 font-medium">读取设置</legend>
  <label className="flex items-center gap-2"><input type="radio" name={id} checked={mode==='manual'} onChange={()=>setMode('manual')}/>手动读取下一篇</label>
  <label className="flex items-center gap-2"><input type="radio" name={id} checked={mode==='interval'} onChange={()=>setMode('interval')}/>按间隔读取</label>
  {mode==='interval'&&<label className="flex flex-wrap items-center gap-2">两篇之间的间隔<input type="number" min={3} max={3600} step={1} value={text} onChange={event=>setText(event.target.value)} aria-invalid={seconds===null} aria-describedby={id+'-range'} className="h-8 w-24 rounded border bg-background px-2"/>秒<span id={id+'-range'} className="text-xs text-muted-foreground">3 至 3600 秒，填写整数。</span></label>}
  <p className="text-xs text-muted-foreground">{mode==='manual'?'手动模式的首篇随任务开始读取，之后每次点击只打开一篇。':'打开下一篇之前会等待所设间隔。'} 切换账号后沿用本次节奏。</p>
  <div className="flex gap-2"><Button type="button" size="sm" disabled={busy||seconds===null} onClick={()=>{if(seconds!==null)onSave({mode,intervalSeconds:seconds});}}>{busy?'正在保存…':'保存读取设置'}</Button><Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>取消修改</Button></div>
 </fieldset>;
}
