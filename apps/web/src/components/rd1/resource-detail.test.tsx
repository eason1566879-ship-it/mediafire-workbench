import {describe,expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {MemoryRouter} from 'react-router-dom';
import {HistoryList,type HistoryFact} from './resource-detail';

const fact:HistoryFact={
 id:'fact-example',kind:'submission',creatorId:'creator-example',accountId:null,organizationId:null,title:'春季提报',
 projectName:'春季项目',dateValue:'2026-04',datePrecision:'month',priceCents:0,rebate:null,workUrl:null,reason:null,
 tags:[],payload:{},sources:[{note:'示例来源'}],version:1,retractedAt:null,assets:[],revisions:[]
};
const render=(record:HistoryFact,compact:boolean)=>renderToStaticMarkup(
 <MemoryRouter><HistoryList facts={[record]} compact={compact} onReload={()=>{}}/></MemoryRouter>
);

describe('达人档案的业务记录',()=>{
 it('keeps the actual submission and its source entry visible before secondary maintenance actions',()=>{
  const html=render(fact,true);
  expect(html).toContain('春季提报');
  expect(html).toContain('春季项目');
  expect(html).toContain('2026-04');
  expect(html).toContain('详情与来源');
  expect(html).not.toContain('>更正<');
  expect(html).not.toContain('>撤回<');
  expect(html).not.toContain('/resources/creator-example');
 });
 it('avoids a blank media panel on a case without assets while keeping its source entry',()=>{
  const html=render({...fact,kind:'case'},true);
  expect(html).toContain('优质案例');
  expect(html).toContain('详情与来源');
  expect(html).not.toContain('暂无案例图片');
 });
 it('preserves the creator link and case media state in other history lists',()=>{
  const html=render({...fact,kind:'case'},false);
  expect(html).toContain('详情与来源');
  expect(html).toContain('暂无案例图片');
  expect(html).toContain('/resources/creator-example');
 });
});
