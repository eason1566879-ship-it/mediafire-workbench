import type {AiChatMessage} from '../../../../server/src/domain/ai-workspace-contracts';
import {libraryViewParams} from './library-page';
import type {ColumnView} from './library-column-preferences';
import {safeFinderReturn} from './library-find-state';
import {safeTaskReturn} from './task-return';
import {appliesToTable} from './finder-replies';

export function deskResourceReturn(raw:unknown):string | null {
  return typeof raw==='string' && safeTaskReturn(raw) ? safeFinderReturn(raw) : null;
}
export function clearReturnedConversation(raw:string | null,id:string):string | null {
  const safe=deskResourceReturn(raw);
  if(!safe)return null;
  const url=new URL(safe,'http://localhost');
  if(url.searchParams.get('findConversation')!==id)return safe;
  url.searchParams.delete('findConversation');url.searchParams.delete('findMessage');
  return url.pathname+url.search;
}

export function returnWithDeskReply(raw:string,conversationId:string,reply?:AiChatMessage) {
  const safe=deskResourceReturn(raw);
  if(!safe)return null;
  let params=new URL(safe,'http://localhost').searchParams;
  if(appliesToTable(reply)) {
    const query=reply.plan.query;
    let config:ColumnView={query,columns:[]};
    try {
      const previous=JSON.parse(params.get('state')??'null') as ColumnView | null;
      if(previous?.query?.dataset===query.dataset && Array.isArray(previous.columns))config={...previous,query};
    }catch{/* Invalid old layout can be replaced by the confirmed query. */}
    params=libraryViewParams(params,config,'');
  }
  if(reply)params.set('findMessage',reply.id);
  else params.delete('findMessage');
  params.set('findConversation',conversationId);
  return '/resources?'+params;
}
