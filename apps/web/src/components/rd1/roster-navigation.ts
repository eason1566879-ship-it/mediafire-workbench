import type {ProjectRosterItem} from '../../../../server/src/domain/tagging-contracts';
import {filterRoster,type RosterFilter} from './tagging-state';

export function projectWorkingParams(params:URLSearchParams){
 const next=new URLSearchParams(params);
 next.delete('batchId');
 next.delete('intake');
 return next;
}
export function clearRosterFilters(params:URLSearchParams){
 const next=new URLSearchParams(params);
 for(const key of ['rosterStatus','untagged','unsubmitted','rosterQ','taggedBefore','rosterTag','rosterActivity'])next.delete(key);
 next.set('tab','roster');
 return next;
}
export function rosterResourceSearch(projectId:string,params:URLSearchParams,search:string,creatorId?:string){
 const next=new URLSearchParams({view:'creators',projectId,returnTo:'/projects/'+encodeURIComponent(projectId)+'?'+params});
 if(search.trim())next.set('q',search.trim());
 if(creatorId)next.set('projectCreator',creatorId);
 return '/resources?'+next;
}
export function rosterStatusParams(params:URLSearchParams,status:RosterFilter['status'],wholeProject=false){
 const next=projectWorkingParams(wholeProject?clearRosterFilters(params):params);
 if(wholeProject)for(const key of ['addedCreators','addedCount','existingCount'])next.delete(key);
 next.set('rosterStatus',status);next.set('tab','roster');
 return next;
}

/** An explicit, invalid receipt scope must never expand to the whole project. */
export function addedRosterIds(raw:string|null): Set<string>|null {
 if(raw===null)return null;
 try {
  const ids:unknown=JSON.parse(raw);
  return new Set(Array.isArray(ids)&&ids.length<=100&&ids.every(id=>typeof id==='string')?ids:[]);
 }catch{return new Set();}
}

export function rosterBulkSelection(selected:string[],visible:string[]){
 const chosen=new Set(selected),shown=new Set(visible);
 const present=visible.filter(id=>chosen.has(id)).length;
 const available=Math.max(0,100-chosen.size);
 const remove=present>0&&(present===visible.length||available===0);
 return {
  checked:present>0&&present===visible.length,
  mixed:present>0&&present<visible.length,
  available:Math.min(available,visible.length-present),
  remove,
  next:remove?selected.filter(id=>!shown.has(id)):[...chosen,...visible.filter(id=>!chosen.has(id)).slice(0,available)]
 };
}
export function proposalParams(params:URLSearchParams){
 const next=projectWorkingParams(params);
 for(const key of ['tagging','tagRun','tagAccounts','tagScope','tagMode'])next.delete(key);
 next.set('tab','commerce');next.set('prepare','1');
 return next;
}
export function rosterStatusCounts(items:ProjectRosterItem[],filter:RosterFilter){
 const scope=filterRoster(items,{...filter,status:'all'});
 return {all:scope.length,pending:scope.filter(r=>!r.submitted&&!r.confirmed).length,submitted:scope.filter(r=>r.submitted).length,confirmed:scope.filter(r=>r.confirmed).length};
}
