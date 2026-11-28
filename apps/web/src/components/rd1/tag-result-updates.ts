import {useEffect, useRef} from 'react';
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {useLocation} from 'react-router-dom';
import {rd1} from '@/lib/rd1-api';

type ResultState = {workspace:string; revision:number; active:boolean};
export const tagResultChangeEvent = 'rd1-tag-results-changed';

// Background tasks can finish after their dialog closes or in another browser tab.
// Checking the revision avoids reading all tasks or reloading rows for progress alone.
export function useTagResultUpdates(){
 const {pathname}=useLocation(), cache=useQueryClient();
 const enabled=/^\/(projects|resources)(\/|$)/.test(pathname);
 const {data}=useQuery({
  queryKey:['rd1','tag-result-state'],
  queryFn:()=>rd1<ResultState>('/tagging/result-state'),
  enabled,refetchInterval:q=>q.state.data?.active?2000:15000,refetchOnWindowFocus:'always',
 });
 const last=useRef<ResultState|null>(null);
 useEffect(()=>{
  if(!enabled||!data)return;
  const previous=last.current;
  last.current=data;
  const changed=previous?previous.workspace!==data.workspace||previous.revision!==data.revision:data.revision>0;
  if(!changed)return;
  for(const key of ['project-roster','project-tag-picker','tag-history','tag-activity']){
   void cache.invalidateQueries({queryKey:['rd1',key]});
  }
  window.dispatchEvent(new Event(tagResultChangeEvent));
 },[cache,enabled,data]);
}
