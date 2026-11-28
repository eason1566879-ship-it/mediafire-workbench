export type * from '../../../server/src/domain/rd1-contracts';
import {ApiError} from './api/client';
// These POSTs look up accounts or open a local window. Refetching workspace data
// on their success would invalidate the account query that issued the lookup.
const postsWithoutWorkspaceChanges=new Set(['/library/filter-values','/library/query','/tagging/accounts','/content-review/accounts','/tagging/browser/open','/feishu/connect']);
export async function rd1<T>(path: string, body?: unknown, method?: string): Promise<T> {
  const verb=(method??(body===undefined?'GET':'POST')).toUpperCase();
  const savingSort=verb==='PUT'&&path.startsWith('/library/sort-preferences/');
  const response = await fetch('/api/rd1' + path, {
    method: verb,
    headers: body instanceof FormData ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    ...(savingSort?{keepalive:true}:{}),
  });
  const result = await response.json();
  if (!response.ok) throw new ApiError(typeof result.error==='string'?result.error:result.error?.code??'INTERNAL',result.error?.message??result.message??'操作失败，请重试',response.status,result.error?.details);
  const viewPreference=savingSort||(verb==='PUT'&&path.startsWith('/library/column-preferences/'));
  const isDraft=path.startsWith('/ui-drafts/')||path.startsWith('/assistant-drafts/');
  const changesWorkspace=!['GET','HEAD'].includes(verb)&&!isDraft&&!viewPreference&&!(verb==='POST'&&(postsWithoutWorkspaceChanges.has(path.split('?')[0]) || /^\/projects\/[^/]+\/sheets\/preview$/.test(path)));
  if(changesWorkspace)window.dispatchEvent(new CustomEvent('rd1-data-changed'));
  return result.data as T;
}
export const requestKey = () => crypto.randomUUID();
