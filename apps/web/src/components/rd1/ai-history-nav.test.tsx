import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {renderToStaticMarkup} from 'react-dom/server';
import {MemoryRouter} from 'react-router-dom';
import {describe, expect, it} from 'vitest';
import {AiHistoryNav, accountHistoryQuery, conditionHistoryQuery, historyDestinations, reviewHistoryQuery} from './ai-history-nav';
import {resourceTaskReturn, taskReturnLabel} from './task-return';
import {AiWorkspacePage} from './ai-workspace-page';

const url = (path:string)=>new URL(path,'http://localhost');

describe('三类 AI 历史与找人返回',()=>{
  it('保留原会话、勾选和项目；选人和回到对话有不同入口',()=>{
    const origin='/resources?projectId=p&findConversation=c&findMessage=m&selectedCreators=%5B%22a%22%5D&feishuSheetId=s';
    const dialog=resourceTaskReturn(origin,true);
    expect(taskReturnLabel(dialog)).toBe('返回找人对话');
    const links=historyDestinations(dialog,'p');
    for(const route of [links.analysis,links.review]) {
      expect(url(route).searchParams.get('returnTo')).toBe(dialog);
      expect(url(route).searchParams.get('projectId')).toBe('p');
    }
    expect(url(links.tagging).pathname).toBe('/projects/p');
    expect(url(links.tagging).searchParams.get('tagMode')).toBe('history');
    expect(url(links.tagging).searchParams.get('historyReturn')).toBe(dialog);
    const list=resourceTaskReturn(dialog,false);
    expect(url(list).searchParams).toEqual(url(origin).searchParams);
    expect(taskReturnLabel(list)).toBe('返回资源库');
    expect(taskReturnLabel('/projects/p')).toBe('返回项目名单');
    expect(resourceTaskReturn('https://elsewhere.invalid',false)).toBe('/resources');
  });
  it('打开账号历史时不在下面叠加找人对话，项目名单保留原筛选',()=>{
    const personal=historyDestinations('/resources?view=feishu&resourceTool=find','');
    expect(url(personal.tagging).searchParams.has('resourceTool')).toBe(false);
    expect(url(personal.tagging).searchParams.get('view')).toBe('feishu');
    const fromProject='/projects/p?tab=roster&batchId=b';
    expect(url(historyDestinations(fromProject,'p').tagging).searchParams.get('batchId')).toBe('b');
    expect(url(resourceTaskReturn(fromProject,false)).searchParams.get('returnTo')).toBe(fromProject);
  });
  it('按项目显示各自数量；无分析记录仍能看到账号打标，历史页不加载任务草稿表单',()=>{
    const cache=new QueryClient();
    cache.setQueryData(accountHistoryQuery('p').queryKey, Array(7).fill({}));
    cache.setQueryData(conditionHistoryQuery('p').queryKey, []);
    cache.setQueryData(reviewHistoryQuery.queryKey, [{projectId:'other'}]);
    const initial=historyDestinations('/resources','p').analysis;
    const html=renderToStaticMarkup(<QueryClientProvider client={cache}><MemoryRouter initialEntries={[initial]}><AiWorkspacePage/></MemoryRouter></QueryClientProvider>);
    expect(html).toMatch(/账号打标记录 <span[^>]*>· 7/);
    expect(html).toMatch(/逐篇复核记录 <span[^>]*>· 0/);
    expect(html).toContain('还没有项目条件分析记录');
    expect(html).not.toContain('任务草稿');
    cache.clear();
  });
  it('统计尚未取得时不将未知的数量显示成零',()=>{
    const cache=new QueryClient();
    const html=renderToStaticMarkup(<QueryClientProvider client={cache}><MemoryRouter><AiHistoryNav origin="/resources" current="review"/></MemoryRouter></QueryClientProvider>);
    expect(html.match(/读取中/g)).toHaveLength(3);
    expect(html).not.toContain('· 0');
    cache.clear();
  });
});
