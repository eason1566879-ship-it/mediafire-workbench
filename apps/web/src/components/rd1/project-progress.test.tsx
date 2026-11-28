import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ProjectPage } from './project-page';
import { ProjectsPage } from './projects-page';
import { projectPeople, projectProgress, type ProjectCooperation } from './project-progress';

function cooperation(id: string, creatorId: string, state: 'all' | 'partial' | 'none', projectId = 'project-a', hasConfirmation = state !== 'none'): ProjectCooperation {
  return { id, projectId, creatorId, creatorName: creatorId, opportunityId: `${projectId}-${creatorId}`, sequence: id === 'alice-second' ? 2 : 1, title: id,
    communicationStatus: 'to_contact', primaryContactId: null, archived: false, version: 1, deliverables: [], nextAction: null,
    workSummary: { hasConfirmation, activeDeliveryCount: state === 'partial' ? 2 : 1, confirmedCount: state === 'none' ? 0 : 1, confirmationState: state, unquotedCount: 0, pendingFeedbackCount: 0, quoteCount: 0, blockers: [] } };
}
const coops = [cooperation('alice-first', 'Alice', 'partial'), cooperation('alice-second', 'Alice', 'none'), cooperation('bob-first', 'Bob', 'none'), cooperation('old-confirmation', 'Legacy', 'none', 'project-a', true), cooperation('foreign-project', 'Foreign', 'all', 'project-b')];

describe('project creator progress', () => {
  it('deduplicates creators across cooperations and includes partial confirmations in the confirmed list', () => {
    const people = projectPeople('project-a', coops, 'confirmed');
    expect(people.map(person => person.creatorId)).toEqual(['Alice', 'Legacy']);
    expect(people[0].cooperations.map(item => item.id)).toEqual(['alice-first', 'alice-second']);
  });

  it('uses effective confirmation records instead of treating full delivery confirmation as the headcount', () => {
    const people = projectPeople('project-a', coops, 'confirmed');
    expect(people.find(person => person.creatorId === 'Legacy')).toBeDefined();
    expect(people.find(person => person.creatorId === 'Bob')).toBeUndefined();
    expect(projectPeople('project-a', [cooperation('revoked', 'Revoked', 'all', 'project-a', false)], 'confirmed')).toEqual([]);
  });

  it('shows all project candidates once and never includes another project', () => {
    expect(projectPeople('project-a', coops, 'candidates').map(person => person.creatorId)).toEqual(['Alice', 'Bob', 'Legacy']);
    expect(projectPeople('project-b', coops, 'confirmed').map(person => person.creatorId)).toEqual(['Foreign']);
    expect(projectPeople('project-c', coops, 'candidates')).toEqual([]);
  });

  it('keeps an unknown target distinct from zero and clamps the shortfall when over target', () => {
    expect(projectProgress(null, 2)).toEqual({ target: null, remaining: null, excess: 0 });
    expect(projectProgress(undefined, 2)).toEqual({ target: null, remaining: null, excess: 0 });
    expect(projectProgress(0, 2)).toEqual({ target: 0, remaining: 0, excess: 2 });
    expect(projectProgress(1, 2)).toEqual({ target: 1, remaining: 0, excess: 1 });
    expect(projectProgress(5, 2)).toEqual({ target: 5, remaining: 3, excess: 0 });
  });
});

function renderProject(projectId = 'project-a', target: number | null = 5, mode = 'confirmed', cachePrevious = false, status = 'active') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['rd1', 'project', projectId], { id: projectId, name: '测试项目', status, candidateCount: 3, cooperationCount: 4, confirmedCreatorCount: 2, targetCreatorCount: target });
  client.setQueryData(['rd1', 'cooperations', 'project-a'], coops.filter(item => item.projectId === 'project-a'));
  if (!cachePrevious) client.setQueryData(['rd1','project-sheets',projectId], {sources:[],rows:[],changes:[]});
  return renderToStaticMarkup(<QueryClientProvider client={client}><MemoryRouter initialEntries={[`/projects/${projectId}?people=${mode}`]}><Routes><Route path="/projects/:projectId" element={<ProjectPage />} /></Routes></MemoryRouter></QueryClientProvider>);
}

describe('project progress drilldown', () => {
  it.each(['confirmed','candidates'])('旧人数链接进入项目提号进度 %s',mode => {
    const html = renderProject('project-a',5,mode);
    expect(html).toContain('连接飞书提号表');
    expect(html).toContain('选人和打标');
    expect(html).not.toContain('跟进日程');
  });

  it('waits for the new project source without leaking the previous project', () => {
    const html = renderProject('project-b', 5, 'confirmed', true);
    expect(html).toContain('正在读取项目');
    expect(html).not.toContain('Alice');
    expect(html).not.toContain('Legacy');
  });

  it('keeps an archived project read only even before a sheet has been connected', () => {
    const html = renderProject('project-a', null, 'confirmed', false, 'archived');
    expect(html).not.toContain('>连接飞书提号表<');
    expect(html).toContain('已归档，全部业务只读');
  });

  it('expands the same confirmed list directly within the project list', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['rd1', 'projects'], [{ id: 'project-a', name: '列表项目', status: 'active', candidateCount: 3, cooperationCount: 4, confirmedCreatorCount: 2, targetCreatorCount: 1 }]);
    client.setQueryData(['rd1', 'cooperations', 'project-a'], coops.filter(item => item.projectId === 'project-a'));
    const html = renderToStaticMarkup(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/projects?peopleProject=project-a&people=confirmed']}><ProjectsPage /></MemoryRouter></QueryClientProvider>);
    expect(html).toContain('已超出 1 人');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('已确认名单');
    expect(html.match(/data-project-creator="Alice"/g)).toHaveLength(1);
    expect(html).not.toContain('data-project-creator="Bob"');
    expect(html).toContain('href="/cooperations/alice-second"');
    expect(html).toContain('href="/resources?projectId=project-a"');
  });
});
