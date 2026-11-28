import {renderToStaticMarkup} from 'react-dom/server';
import {MemoryRouter} from 'react-router-dom';
import {describe,expect,it} from 'vitest';
import type {AiCreatorAnalysis} from '../../../../server/src/domain/ai-workspace-contracts';
import {AnalysisCard} from './ai-workspace-page';

const item:AiCreatorAnalysis={
 id:'analysis',runId:'run',creatorId:'creator',creatorName:'示例',status:'ready',results:[],
 suggestedTags:['旧自由标签','探店'],acceptedTags:[],evidence:[],coverage:'',version:1,updatedAt:'2026-11-28T08:00:00Z'
};
function show(fields:Partial<AiCreatorAnalysis>){
 return renderToStaticMarkup(<MemoryRouter><AnalysisCard item={{...item,...fields}} group="match"
  onUpdated={()=>{}} onEvidence={()=>{}} onSelect={()=>{}} selected={false}/></MemoryRouter>);
}

describe('复核结果采用标签',()=>{
 it('服务未提供可采用列表时仅查阅原建议，不按同名标签推断采用资格',()=>{
  const html=show({});
  expect(html).toContain('原建议（仅查看） · 旧自由标签、探店');
  expect(html).not.toMatch(/采用所选标签|保存所选标签|撤销本次采用/);
  expect(html.match(/type="checkbox"/g)).toHaveLength(1);
 });
 it('只为服务允许的建议显示选择框，其他历史建议仍可查看',()=>{
  const html=show({eligibleSuggestedTags:['探店']});
  expect(html).toContain('原建议（仅查看） · 旧自由标签');
  expect(html).toContain('采用所选标签');
  expect(html.match(/type="checkbox"/g)).toHaveLength(2);
 });
 it('已采用的旧建议仍可保留或撤销，已撤销项不能再通过旧建议重新采用',()=>{
  const retained=show({acceptedTags:['旧自由标签'],eligibleSuggestedTags:[]});
  expect(retained).toContain('本次已采用 · 旧自由标签');
  expect(retained).toContain('撤销后不可重新采用');
  expect(retained).toContain('撤销本次采用');
  expect(retained).not.toContain('采用所选标签');
  expect(show({acceptedTags:[],eligibleSuggestedTags:[]})).not.toMatch(/撤销本次采用|采用所选标签/);
 });
});
