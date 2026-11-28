import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { WorkbenchPage } from './workbench-page';

const project = { projectId: 'p1', projectName: '样本项目', total: 3, sources: 1, people: 2, brandApproved: 3, unavailable: 1, confirmed: 2, published: 1, syncError: false };

function render(projects: (typeof project)[]) {
  const client = new QueryClient();
  client.setQueryData(['rd1', 'project-sheets', 'overview'], { projects });
  return renderToStaticMarkup(<QueryClientProvider client={client}><MemoryRouter><WorkbenchPage/></MemoryRouter></QueryClientProvider>);
}

describe('飞书项目工作台', () => {
  it('四项独立记录数可直达相应名单，旧的手工任务与缺日期提醒退役', () => {
    const html = render([project]);
    for (const stage of ['brandApproved','unavailable','confirmed','published']) {
      expect(html).toContain('/projects/p1?tab=sheets&amp;stage=' + stage);
    }
    expect(html).toContain('3 条提号记录');
    expect(html).toContain('达人不可接，1 条记录');
    expect(html).not.toMatch(/跟进日程|记录跟进|发布日期待同步/);
  });
  it('未接入的项目直接连接提号表，避免把未知的数据展示为零', () => {
    const html = render([{ ...project, sources: 0 }]);
    expect(html).toContain('/projects/p1?tab=sheets&amp;connect=1');
    expect(html).not.toContain('stage=');
  });
  it('同步出错时明确显示上次数据', () => {
    expect(render([{ ...project, syncError: true }])).toContain('上次成功同步');
  });
  it('无项目时仍可建项目、找达人和浏览项目', () => {
    const html = render([]);
    expect(html).toContain('暂无进行中的项目');
    expect(html).toContain('新建项目');
    expect(html).toContain('/resources?view=creators');
    expect(html).toContain('href="/projects"');
  });
});
