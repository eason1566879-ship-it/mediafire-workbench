import {Link,useLocation} from 'react-router-dom';
import {LayoutDashboard,Users,FolderKanban,Settings,PanelsTopLeft,Sparkles} from 'lucide-react';
import {useQuery} from '@tanstack/react-query';
const navigation=[{to:'/',label:'工作台',icon:LayoutDashboard},{to:'/resources',label:'资源库',icon:Users},{to:'/projects',label:'项目',icon:FolderKanban},{to:'/settings',label:'设置',icon:Settings}];
export function AppShell({children}:{children:React.ReactNode}){
 const location=useLocation();
 const health=useQuery({queryKey:['health'],queryFn:async()=>{const res=await fetch('/api/health');if(!res.ok)throw Error('服务连接失败');return res.json() as Promise<{preview:boolean}>;},staleTime:60000});
 const params=new URLSearchParams(location.search);
 const projectId=location.pathname.match(/^\/projects\/([^/]+)$/)?.[1] ?? params.get('projectId');
 const assistantActive=location.pathname==='/assistant';
 const assistantUrl=assistantActive?location.pathname+location.search:'/assistant'+(projectId?'?'+new URLSearchParams({projectId}):'');
 const fromProject=(location.pathname==='/resources'&&params.has('projectId'))||location.pathname.startsWith('/resources/')&&params.get('returnTo')?.startsWith('/projects/');
 const section=fromProject||location.pathname.startsWith('/cooperations')?'项目':location.pathname.startsWith('/suppliers')?'资源库':navigation.find(n=>n.to!=='/'&&location.pathname.startsWith(n.to))?.label??'工作台';
 return <div className="rd-shell">
  <a className="rd-skip" href="#main-content" onClick={event=>{event.preventDefault();document.getElementById('main-content')?.focus();}}>跳到主要内容</a>
  <aside className="rd-sidebar">
   <Link to="/" className="rd-brand" aria-label="MediaFire 工作台"><span><PanelsTopLeft size={18}/></span><b>MediaFire</b></Link>
   <nav aria-label="主导航">{navigation.map(n=>
    <Link key={n.to} to={n.to} aria-current={!assistantActive&&n.label===section?'page':undefined} className={!assistantActive&&n.label===section?'active':''}>
     <n.icon size={17} aria-hidden="true"/><span>{n.label}</span>
    </Link>)}<Link to={assistantUrl} aria-label="AI 工作台" aria-current={assistantActive?'page':undefined} className={'rd-ai-mobile '+(assistantActive?'active':'')}><Sparkles size={16}/>AI</Link></nav>
   <div className="rd-sidebar-bottom"><span className="rd-local-dot"/>{health.data?.preview?'隔离体验空间':'本地工作空间'}</div>
  </aside>
  <section className="rd-main">
   {health.data?.preview&&<div role="status" className="border-b bg-amber-50 px-4 py-2 text-xs text-amber-900">隔离体验空间 · 体验数据独立保存</div>}
   <main id="main-content" tabIndex={-1}>{children}</main>
  </section>
  <nav aria-label="AI 工具" className="rd-ai-rail">
    <Link to={assistantUrl} aria-label="AI 工作台" title="AI 工作台" aria-current={assistantActive?'page':undefined}><Sparkles size={19}/><span>AI</span></Link>
  </nav>
 </div>;
}
