import {describe,expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {MemoryRouter} from 'react-router-dom';
import {AssistantResults,togglePageChoices} from './assistant-results';
import type {AiChatMessage} from '../../../../server/src/domain/ai-workspace-contracts';

const person=(id:string)=>({id,name:'合成'+id});
describe('对话结果勾选',()=>{
  it('adds each linked identity once and cancels only this page',()=>{
    const before=[person('off'),person('b')],page=[person('a'),person('b'),person('a'),person('')];
    const after=togglePageChoices(before,page).choices;
    expect(after).toEqual([...before,person('a')]);
    expect(togglePageChoices(after,page).choices).toEqual([person('off')]);
  });
  it('rejects selecting a whole page above the limit without losing earlier selections',()=>{
    const before=Array.from({length:99},(_,i)=>person(String(i)));
    expect(togglePageChoices(before,[person('x'),person('y')])).toMatchObject({choices:before,error:expect.stringContaining('100')});
    expect(togglePageChoices(before,[person('x')]).choices).toHaveLength(100);
  });
  it('shows precisely the people mentioned in the answer, including an identity outside the first page',()=>{
    const message:AiChatMessage={id:'a',role:'assistant',text:'推荐两位',createdAt:'now',discussedCreators:[person('甲'),person('乙')],
      plan:{query:{dataset:'creators'},explanation:'',unresolved:[]},result:{grain:'账号',sources:[],total:325,totalBeforeFilter:400,page:1,pageSize:30,columns:[],
        items:[{id:'r',creatorId:'丙',values:{displayName:'其他人'}}]}};
    const html=renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><MemoryRouter><AssistantResults conversationId="chat" projectId="" message={message} onSelection={()=>{}} onTag={()=>{}}/></MemoryRouter></QueryClientProvider>);
    for(const word of ['本页全选','选择 合成甲','选择 合成乙','核对这2位达人的打标账号','查看全部查询结果'])expect(html).toContain(word);
    expect(html).not.toContain('其他人');expect(html).not.toContain('查看下一页');
  });
});
