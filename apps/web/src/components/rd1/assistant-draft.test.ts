import {describe,it,expect,vi} from 'vitest';
import {DeskDraft} from './assistant-draft';

describe('会话草稿写入',()=>{
  it('preserves new input typed before the delayed initial database read and uses the stored version',async()=>{
    let finish!:(v:{text:string;version:number})=>void;
    const save=vi.fn(async(input:{text:string;version:number})=>({...input,version:input.version+1}));
    const editor=new DeskDraft(()=>new Promise(done=>{finish=done;}),save);
    const read=editor.load();editor.edit('本轮新输入');finish({text:'旧草稿',version:4});await read;await editor.flush();
    expect(save).toHaveBeenCalledWith({text:'本轮新输入',version:4});expect(editor.state.dirty).toBe(false);
  });
  it('clears accepted input after an earlier pending write, and retains later edits for this conversation',async()=>{
    let finish!:()=>void;
    const values:string[]=[];
    const editor=new DeskDraft(async()=>({text:'',version:0}),async(input)=>{
      values.push(input.text);if(values.length===1)await new Promise<void>(done=>{finish=done;});return {...input,version:input.version+1};
    });
    await editor.load();editor.edit('已发送');const write=editor.flush();
    await vi.waitFor(()=>expect(values).toEqual(['已发送']));
    editor.edit('',true);expect(editor.state.submitted).toBe(true);finish();await write;
    editor.edit('未发送的追问');await editor.flush();
    expect(values).toEqual(['已发送','','未发送的追问']);expect(editor.state.submitted).toBe(false);
  });
  it('keeps a conflict visible and never recreates a deleted conversation draft',async()=>{
    const save=vi.fn(async()=>{throw Error('版本冲突');});
    const editor=new DeskDraft(async()=>({text:'旧版本',version:2}),save);
    await editor.load();editor.edit('新版本');await expect(editor.flush()).rejects.toThrow('冲突');
    expect(editor.state).toMatchObject({text:'新版本',dirty:true,error:'版本冲突'});
    editor.markDeleted();editor.edit('迟到的输入');await editor.flush();expect(save).toHaveBeenCalledTimes(1);
  });
});
