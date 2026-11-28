import { describe, expect, it } from 'vitest';
import { candidateReceiptUrl, detailJoinUrl, feishuCreatorRowsUrl, legacyIntakeTarget, safeResourceReturn, withResourceReturn } from './resource-return';

const local = (value: string) => new URL(value, 'http://localhost');

describe('资源与项目名单返回', () => {
  it('保留项目、跨页已选达人、条件、页码和底表来源', () => {
    const state = { query: { dataset: 'feishu', page: 3, feishuSheetId: 'sheet-1', filters: [{ field: '笔记', op: 'contains', value: '咖啡' }] } };
    const list = '/resources?' + new URLSearchParams({ projectId: 'p1', state: JSON.stringify(state), selectedCreators: '["c1","c2"]' });
    const linked = local(withResourceReturn('/resources/c3', list));
    expect(safeResourceReturn(linked.searchParams.get('returnTo'))).toBe(list);
    const join = local(detailJoinUrl('c3', list));
    expect(join.searchParams.get('projectId')).toBe('p1');
    expect(join.searchParams.get('projectCreator')).toBe('c3');
    expect(join.searchParams.get('returnTo')).toBe(list);
    expect(join.searchParams.has('selectedCreators')).toBe(false);
  });

  it('从项目档案发起单人加入时锁定原项目，保留返回时的选择范围', () => {
    const roster = '/projects/p1?tab=roster&addedCreators=%5B%22a%22%5D&rosterStatus=pending';
    const join = local(detailJoinUrl('c1', roster));
    expect(join.searchParams.get('projectId')).toBe('p1');
    expect(safeResourceReturn(join.searchParams.get('returnTo'))).toBe(roster);
  });

  it('旧上传链接打开飞书原表，项目链接直接选人并保留原名单条件', () => {
    expect(legacyIntakeTarget(new URLSearchParams({job:'obsolete'}))).toBe('/resources?view=feishu');
    const returnTo='/projects/p?tab=roster&rosterQ=abc&selectedCreators=%5B%22a%22%5D&batchId=old&intake=new';
    const target=local(legacyIntakeTarget(new URLSearchParams({projectId:'p',returnTo,job:'obsolete'})));
    expect(target.pathname).toBe('/resources');
    expect(Object.fromEntries(target.searchParams)).toEqual({view:'creators',projectId:'p',returnTo:'/projects/p?tab=roster&rosterQ=abc&selectedCreators=%5B%22a%22%5D'});
    for(const bad of ['https://outside.test','/projects/another','/resources?view=source']){
      expect(local(legacyIntakeTarget(new URLSearchParams({projectId:'p',returnTo:bad}))).searchParams.get('returnTo')).toBe('/projects/p?tab=roster');
    }
    expect(legacyIntakeTarget(new URLSearchParams({projectId:'../example'}))).toBe('/resources?view=feishu');
  });

  it('达人来源链接指向选中的工作表及当前达人，并保留项目返回范围', () => {
    const project='/projects/p1?tab=roster&selectedCreators=%5B%22c1%22%5D';
    const target=local(feishuCreatorRowsUrl('c1','sheet+two',project));
    expect(target.pathname).toBe('/resources');
    expect(Object.fromEntries(target.searchParams)).toEqual({view:'feishu',creatorId:'c1',feishuSheetId:'sheet+two',returnTo:project});
  });

  it.each(['https://other.test/resources','//other.test/resources','/projects/../settings','/resources/ai','/resources/another-person','/projects/p1#x','/resources\\oops'])('拒绝非列表地址 %s', raw => {
    expect(safeResourceReturn(raw, '/resources?view=suppliers')).toBe('/resources?view=suppliers');
  });

  it('只用已提交事务的服务端回执构建本次名单', () => {
    const target = local(candidateReceiptUrl('p1', { creatorIds: ['a','b','c'], addedCount: 1, existingCount: 2 }));
    expect(target.pathname).toBe('/projects/p1');
    expect(Object.fromEntries(target.searchParams)).toEqual({
      tab: 'roster', addedCreators: '["a","b","c"]', addedCount: '1', existingCount: '2',
    });
  });
});
