import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { CooperationPage } from './cooperation-page';

function oldBookmark(path: string) {
  const client = new QueryClient();
  client.setQueryData(['rd1', 'cooperation', 'old'], {
    id: 'old', projectId: 'p1', creatorName: '达人 A', creatorId: 'r1', title: '第1次合作',
    sequence: 1, deliverables: [], archived: false, opportunityId: 'o1',
    nextAction: { text: '已约下周沟通', dueAt: null },
  });
  client.setQueryData(['rd1', 'followups', 'old'], [{
    id: 'f1', occurredAt: '2026-10-01', summary: '首次沟通历史', contactName: null, channel: null,
  }]);
  return renderToStaticMarkup(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}>
    <Routes><Route path="/cooperations/:cooperationId" element={<CooperationPage/>}/></Routes>
  </MemoryRouter></QueryClientProvider>);
}

describe('历史合作书签', () => {
  it.each(['?tab=history','?tab=scope','?tab=commerce','?fromBatch=old#confirmation-history'])(
    '从 %s 可回看历史或直达该达人进展，保留只读行为', search => {
      const html = oldBookmark('/cooperations/old' + search);
      expect(html).toContain('首次沟通历史');
      expect(html).toContain('已约下周沟通');
      expect(html).toContain('/projects/p1?tab=sheets&amp;q=' + encodeURIComponent('达人 A'));
      expect(html).not.toMatch(/记录跟进|新增报价版本|建立确认|新增独立合作|保存跟进|改期|补充合作范围/);
    },
  );
});
