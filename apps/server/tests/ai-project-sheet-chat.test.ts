import {expect,it} from 'vitest';
import {openDatabase,runMigrations} from '../src/db/connection.js';
import {createConversation,sendLibraryMessage} from '../src/services/ai-library-chat.js';
import {bindProjectSheet,syncProjectSheet} from '../src/services/project-sheets.js';
import {createProject} from '../src/services/rd1-projects.js';

it('answers from synced per-project sheets, keeps the project boundary in follow-ups and never puts rows or old answers into planner input',async()=>{
  const db=openDatabase(':memory:');
  try{
    runMigrations(db);
    const p=createProject(db,{name:'私有项目甲',idempotencyKey:'a'}), other=createProject(db,{name:'私有项目乙',idempotencyKey:'b'});
    const url='https://example.feishu.cn/sheets/abcdefghi';
    let revision='1', date='#REF!';
    const read=async()=>({sheets:[{sheetId:'Sheet1',title:'私有测试工作表',revision,rows:[
      ['达人昵称','审稿进度','发布时间','备注','记录ID'],['私有合成昵称','已发布',date,'不得外发的值','private-key-1']
    ]}]});
    const v=await bindProjectSheet(db,p.id,{url,sheetId:'Sheet1'},read);
    await bindProjectSheet(db,other.id,{url:url+'2',sheetId:'Sheet1'},read);
    const chat=createConversation(db,{idempotencyKey:'chat'});let n=0;
    async function send(text:string,plan:Record<string,unknown>){
      return (await sendLibraryMessage(db,chat.id,{text,consent:true,projectId:p.id,idempotencyKey:'request'+(++n)},{
        callJson:async(system,input)=>{
          expect(system).toContain('query_project_sheet');expect(input).toHaveProperty('projectSheets.rows.raw:备注');
          expect(JSON.stringify(input)).not.toMatch(/不得外发的值|私有项目|私有合成昵称|私有测试工作表/);
          return {intent:'query_project_sheet',...plan};
        }
      })).messages!.at(-1)!;
    }
    const initial=await send('哪些已经发布了，什么时候发的？',{fields:['name','status','publishedAt','raw:备注'],filters:[{field:'status',op:'eq',value:'已发布'}]});
    expect(initial.text).toContain('私有合成昵称');expect(initial.text).toContain('发布日期 待同步');expect(initial.text).toContain('私有项目甲');expect(initial.text).not.toContain('私有项目乙');
    date='2026-10-02';revision='2';
    await syncProjectSheet(db,p.id,v.sources[0].id,read);
    const after=await send('那现在日期呢？',{inheritFilters:true,fields:['publishedAt']});
    expect(after.text).toContain('2026-10-02');expect(after.text).not.toContain('待同步');
    const changes=await send('更新了什么？',{table:'changes',fields:['name','changedFields'],filters:[{field:'change',op:'eq',value:'更新'}]});
    expect(changes.text).toContain('变化的原列 发布时间');
  }finally{db.close();}
});



