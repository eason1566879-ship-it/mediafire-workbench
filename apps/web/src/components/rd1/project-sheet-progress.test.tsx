import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CreatorProjectSheets } from './project-sheet-progress';
import { ProjectPage } from './project-page';
import type { ProjectSheetRow, ProjectSheetSource } from '../../../../server/src/domain/project-sheet-contracts';

const source: ProjectSheetSource = {
  id:'s', projectId:'p',projectName:'合成项目',url:'',sheetId:'s',sheetTitle:'提报',headers:[],
  mapping:{ fields:{brand:'客户选择',accept:'意向',confirmed:'二核',review:'稿件'},oneMeansYes:{brand:true,confirmed:true} },
  scope:null,syncedAt:'2026-11-29',lastAttemptAt:null,lastError:null,version:1,
};
function row(name:string,values:Record<string,string>):ProjectSheetRow {
  return {key:name,sourceId:'s',projectId:'p',projectName:'合成项目',sheetTitle:'提报',rowNo:2,sourceUrl:'',creatorId:null,name,status:'已提交',schedule:null,publishedAt:null,attention:[],values};
}
const records=[row('拒接样本',{客户选择:'1',意向:'否'}),row('合作样本',{客户选择:'1',意向:'是',二核:'1',稿件:'已发布'})];
function project(search:string, linked=true) {
  const client=new QueryClient();
  client.setQueryData(['rd1','project','p'],{id:'p',name:'合成项目',status:'active'});
  client.setQueryData(['rd1','cooperations','p'],[]);
  client.setQueryData(['rd1','project-sheets','p'],{sources:linked?[source]:[],rows:linked?records:[],changes:[]});
  return renderToStaticMarkup(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/projects/p'+search]}><Routes>
    <Route path="/projects/:projectId" element={<ProjectPage/>}/>
  </Routes></MemoryRouter></QueryClientProvider>);
}
describe('项目提号进度',()=>{
  it.each(['','?tab=followup','?tab=confirm','?tab=commerce'])('飞书项目及旧入口进入同一只读进度表 %s',search=>{
    const html=project(search);
    expect(html).toContain('合作样本');
    expect(html).toContain('拒接样本');
    expect(html).not.toContain('项目跟进');
    expect(html).not.toContain('合作范围待补');
    expect(html).toContain('选人和打标');
  });
  it('可从工作台查看客户已选但达人拒接的原行',()=>{
    const html=project('?tab=sheets&stage=unavailable');
    expect(html).toContain('拒接样本');
    expect(html).not.toContain('合作样本');
    expect(html).toMatch(/ps-brandApproved[^>]*>客户认可/);
    expect(html).toMatch(/ps-unavailable[^>]*>达人不可接/);
  });
  it('二核、发布与搜索共同作用',()=>{
    expect(project('?stage=confirmed')).toContain('合作样本');
    expect(project('?stage=published&q=拒接')).not.toContain('>拒接样本<');
  });
  it('未连表的项目从连接开始',()=>{
    const html=project('?tab=followup',false);
    expect(html).toContain('连接飞书提号表');
    expect(html).not.toContain('记录跟进');
  });
});

it('档案沿用提号记录的独立判断，空项不占位',()=>{
  const client=new QueryClient();
  client.setQueryData(['rd1','creator-project-sheets','test'],{sources:[source],rows:[records[0]],changes:[]});
  const html=renderToStaticMarkup(<QueryClientProvider client={client}><MemoryRouter><CreatorProjectSheets creatorId="test"/></MemoryRouter></QueryClientProvider>);
  expect(html).toContain('客户认可 · 达人不可接');
  expect(html).not.toContain('未填写');
});
