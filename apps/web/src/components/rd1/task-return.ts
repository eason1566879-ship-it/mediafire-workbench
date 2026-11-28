export function safeTaskReturn(raw:string):string|null {
  return raw.length<=16000&&!/[\x00-\x20\x7f\\#]/.test(raw)&&/^\/(?:assistant|resources(?:\/(?:ai|content-review))?|projects\/[a-zA-Z0-9_-]+)(?:\?[^\\#]*)?$/.test(raw)?raw:null;
}

/** Preserve the resource scope and conversation while choosing which surface to reopen. */
export function resourceTaskReturn(raw: string, openFinder: boolean): string {
  const safe = safeTaskReturn(raw);
  const url = new URL(safe?.split('?')[0] === '/resources' ? safe : '/resources', 'http://localhost');
  if (safe?.startsWith('/projects/')) {
    url.searchParams.set('projectId', safe.split('?')[0].slice('/projects/'.length));
    url.searchParams.set('returnTo', safe);
  }
  if (openFinder) url.searchParams.set('resourceTool', 'find');
  else url.searchParams.delete('resourceTool');
  return url.pathname + url.search;
}

export function taskReturnLabel(target: string): string {
  const url = new URL(safeTaskReturn(target) ?? '/resources', 'http://localhost');
  if (url.pathname.startsWith('/projects/')) return '返回项目名单';
  if (url.pathname === '/assistant') return '返回 AI 工作台';
  if (url.pathname === '/resources/ai') return '返回项目条件分析';
  if (url.pathname === '/resources/content-review') return '返回逐篇复核';
  return url.searchParams.get('resourceTool') === 'find' ? '返回找人对话' : '返回资源库';
}
