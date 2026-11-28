import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, FolderOpen, Link2, Plus, Search } from 'lucide-react';
import { rd1 } from '@/lib/rd1-api';
import { Button } from '@/components/ui/button';
import { ProjectEditor } from './projects-page';
import './workbench.css';

interface ProjectProgress {
  projectId: string;
  projectName: string;
  total: number;
  sources: number;
  people: number;
  brandApproved: number;
  unavailable: number;
  confirmed: number;
  published: number;
  syncError: boolean;
}

const indicators = [
  ['brandApproved', '客户认可'],
  ['unavailable', '达人不可接'],
  ['confirmed', '二核确认合作'],
  ['published', '已发布'],
] as const;

function ProjectCard({ project }: { project: ProjectProgress }) {
  const path = '/projects/' + encodeURIComponent(project.projectId) + '?tab=sheets';
  const connected = project.sources > 0;
  return <article className={connected ? 'wb-card' : 'wb-card wb-unconnected'}>
    <header className="wb-card-head">
      <div><h3><Link to={path}>{project.projectName}</Link></h3>
        <p>{connected ? `${project.total.toLocaleString('zh-CN')} 条提号记录` : '尚未连接项目提号表'}</p></div>
      <Link className="wb-open" to={connected ? path : path + '&connect=1'}>
        {connected ? '查看项目' : '连接提号表'}{connected ? <ArrowUpRight size={16}/> : <Link2 size={16}/>}
      </Link>
    </header>
    {connected && <div className="wb-metrics">{indicators.map(([stage, label]) => <Link key={stage}
      aria-label={`${project.projectName} · ${label}，${project[stage]} 条记录`}
      className={'wb-metric wb-' + stage} to={path + '&stage=' + stage}>
      <span>{label}</span><div><strong>{project[stage].toLocaleString('zh-CN')}</strong><small>条</small></div>
    </Link>)}</div>}
    {project.syncError && <p className="wb-sync-error" role="status">最近同步失败，当前显示上次成功同步的记录。</p>}
  </article>;
}

export function WorkbenchPage() {
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const overview = useQuery({
    queryKey: ['rd1', 'project-sheets', 'overview'],
    queryFn: () => rd1<{ projects: ProjectProgress[] }>('/project-sheets/overview'),
    refetchInterval: 60_000,
  });
  return <div className="wb-page">
    <header className="wb-heading"><h1>工作台</h1><div className="wb-header-actions">
      <Button asChild variant="outline"><Link to="/resources?view=creators"><Search size={16}/>找达人</Link></Button>
      <Button ref={trigger} variant="outline" onClick={() => setCreating(true)}><Plus size={16}/>新建项目</Button>
    </div></header>
    <section aria-labelledby="wb-section">
      <div className="wb-section-head"><h2 id="wb-section">项目进展</h2><Link to="/projects">全部项目 <ArrowUpRight size={14}/></Link></div>
      {overview.isLoading && <p className="wb-message" role="status">正在读取项目进展…</p>}
      {overview.error && <div role="alert" className="wb-message">项目进展读取失败。<Button variant="link" onClick={() => overview.refetch()}>重新读取</Button></div>}
      {overview.data && (overview.data.projects.length ? <>
        <div className="wb-grid">{overview.data.projects.filter(p=>p.sources>0).map(project=>
          <ProjectCard key={project.projectId} project={project}/>)}</div>
        <div className="wb-pending">{overview.data.projects.filter(p=>p.sources===0).map(project=>
          <ProjectCard key={project.projectId} project={project}/>)}</div>
      </> : <div className="wb-empty">
        <FolderOpen aria-hidden size={26}/><h3>暂无进行中的项目</h3><p>新建项目并连接飞书提号表，即可查看合作进展。</p>
      </div>)}
    </section>
    {creating && <ProjectEditor returnFocusTo={trigger} onClose={() => setCreating(false)} onSaved={project => {
      setCreating(false); navigate('/projects/' + encodeURIComponent(project.id) + '?tab=sheets&connect=1');
    }}/>}
  </div>;
}
