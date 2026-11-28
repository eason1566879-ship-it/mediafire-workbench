import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {renderToStaticMarkup} from 'react-dom/server';
import {MemoryRouter} from 'react-router-dom';
import {describe,expect,it} from 'vitest';
import type {ProjectRosterItem,ProjectTagPickerResult} from '../../../../server/src/domain/tagging-contracts';
import {ProjectRoster} from './project-roster';

const base:ProjectRosterItem={
 creatorId:'one',creatorName:'甲',opportunityId:'o',cooperationIds:[],intake:'new',batchIds:[],
 originalTags:[],aiTags:[],lastTaggedAt:null,firstImportedAt:null,submitted:false,confirmed:false
};
function render(items:ProjectRosterItem[],params:URLSearchParams,readonly=false){
 const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
 client.setQueryData(['rd1','project-roster','p'],{items,batches:[],counts:{total:items.length}});
 const catalog={options:[{label:'测评',count:2}],items:[],total:0,inProject:0,page:1,pageSize:30};
 client.setQueryData(['rd1','project-tag-picker','p','',1],catalog);
 const members=['甲','项目外乙'].map((creatorName,i)=>({creatorName,inProject:i===0,creatorId:String(i),
  accounts:[{accountId:'a'+i,accountName:creatorName,tags:['测评']}]}));
 client.setQueryData<ProjectTagPickerResult>(['rd1','project-tag-picker','p','测评',1],{...catalog,items:members,total:2,inProject:1});
 return renderToStaticMarkup(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/projects/p?'+params]}>
  <ProjectRoster projectId="p" cooperations={[]} cooperationError={false} onRetryCooperations={()=>{}} onChanged={()=>{}} readonly={readonly}/>
 </MemoryRouter></QueryClientProvider>);
}
describe('项目名单的项目范围和账号结果',()=>{
 it('distinguishes a search outside the project from an existing creator outside the receipt; archives keep the picker closed',()=>{
  const rows=[base,{...base,creatorId:'two',creatorName:'乙'}];
  const params=new URLSearchParams({tab:'roster',rosterQ:'丙',addedCreators:'["one"]',selectedCreators:'["one"]'});
  const html=render(rows,params);
  expect(html).toContain('全项目 2 位 · 当前匹配 0 位');
  expect(html).toContain('项目名单中没有与“丙”匹配的达人。');
  expect(html).toContain('正在资源库查找姓名或账号');
  expect(html).toContain('测评（2 位）');
  expect(html).not.toContain('风格更新早于');
  expect(html).toContain('去资源库搜索');
  expect(render(rows,params,true)).not.toContain('去资源库搜索');
  expect(render(rows,params,true)).not.toContain('正在资源库查找');
  params.set('rosterQ','乙');
  const outside=render(rows,params);
  expect(outside).toContain('项目中有匹配的达人，但不在本次加入范围内。');
  expect(outside).not.toContain('去资源库搜索');
  expect(outside).not.toContain('正在资源库查找');
 });
 it('only looks in the wider library when there is a term and no project member matches it',()=>{
  expect(render([],new URLSearchParams())).not.toContain('正在资源库查找');
  const typed=render([],new URLSearchParams({rosterQ:'库外艺名'}));
  expect(typed).toContain('项目还没有达人。');
  expect(typed).toContain('正在资源库查找姓名或账号');
  const existing=render([base],new URLSearchParams({rosterQ:'甲',rosterTag:'测评'}));
  expect(existing).toContain('当前名单范围内没有符合全部条件的达人');
  expect(existing).not.toContain('正在资源库查找');
 });
 it('keeps account evidence scoped and uses the library catalog even when the roster is scoped to a receipt',()=>{
  const first={...base,accountTagResults:[
   {accountId:'a',accountName:'账号甲一',tags:['风格甲'],lastTaggedAt:null},
   {accountId:'b',accountName:'账号甲二',tags:['风格乙'],lastTaggedAt:null},
  ]};
  const second={...base,creatorId:'two',aiTags:['其他项目范围的标签']};
  const html=render([first,second],new URLSearchParams({tab:'roster',addedCreators:'["one"]'}));
  expect(html).toContain('测评（2 位）');
  expect(html).not.toContain('风格甲（1 位）');
  expect(html.indexOf('title="账号甲一"')).toBeLessThan(html.indexOf('aria-label="风格甲，'));
  expect(html.indexOf('aria-label="风格甲，')).toBeLessThan(html.indexOf('title="账号甲二"'));
  expect(html).toContain('aria-label="风格乙，');
  expect(html).not.toContain('其他项目范围的标签');
  const named=render([first,second],new URLSearchParams({tab:'roster',rosterQ:'账号甲一',rosterTag:'风格乙'}));
  expect(named).toContain('更多筛选 · 1');
  expect(named).toContain('当前名单范围内没有符合全部条件的达人');
 });
 it('shows global tag matches independently of saved roster filters and forbids reselecting a project member',()=>{
  const params=new URLSearchParams({libraryTag:'测评',rosterQ:'项目中没有的姓名',rosterTag:'旧条件',addedCreators:'[]',selectedCreators:'["旧勾选"]'});
  const html=render([base],params);
  expect(html).toContain('资源库 · 测评');
  expect(html).toContain('全库 2 位 · 已在本项目 1 位');
  expect(html).toMatch(/aria-label="选择 甲" disabled/);
  expect(html).toMatch(/aria-label="选择 项目外乙"\s*\/>/);
  expect(html).not.toContain('已选达人操作');
  expect(html).not.toContain('项目名单中没有与');
  expect(html).not.toContain('发布核对');
  expect(render([base],params,true)).not.toContain('按标签查找资源库达人');
 });
});
