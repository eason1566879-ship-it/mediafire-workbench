import {useEffect, useMemo, useSyncExternalStore} from 'react';
import {useQueryClient, type QueryClient} from '@tanstack/react-query';
import {rd1} from '@/lib/rd1-api';
import {useNavigationSave} from './projects-page';

interface Stored {text:string;version:number}
type DraftState = {text:string;ready:boolean;dirty:boolean;error:string;submitted:boolean};
export class DeskDraft {
  private version=0;
  private saved='';
  private edited=false;
  private deleted=false;
  private reading?:Promise<void>;
  private writing?:Promise<void>;
  private listeners=new Set<()=>void>();
  edits=0;
  state:DraftState={text:'',ready:false,dirty:false,error:'',submitted:false};
  constructor(private read:()=>Promise<Stored>,private save:(input:Stored)=>Promise<Stored>,seed='') {
    this.state={...this.state,text:seed};
  }
  snapshot=()=>this.state;
  subscribe=(cb:()=>void)=>{this.listeners.add(cb);return()=>{this.listeners.delete(cb);};};
  private patch(patch:Partial<DraftState>) {
    this.state={...this.state,...patch};for(const cb of this.listeners)cb();
  }
  load() {
    if(this.deleted || this.state.ready)return Promise.resolve();
    if(!this.reading)this.reading=this.read().then(stored=>{
      if(this.deleted)return;
      const text=this.edited ? this.state.text : stored.version>0 ? stored.text : this.state.text;
      this.version=stored.version;this.saved=stored.text;
      this.patch({text,ready:true,dirty:text!==this.saved,error:''});
    }).catch(e=>{this.patch({error:e.message});throw e;}).finally(()=>{this.reading=undefined;});
    return this.reading;
  }
  edit(text:string,submitted=false) {
    if(this.deleted)return;
    this.edits++;this.edited=true;this.patch({text,dirty:!this.state.ready || text!==this.saved,submitted,error:''});
  }
  markDeleted(){this.deleted=true;this.patch({dirty:false,text:'',error:''});}
  flush():Promise<void> {
    if(this.deleted)return Promise.resolve();
    if(!this.writing)this.writing=this.drain().finally(()=>{this.writing=undefined;});
    return this.writing;
  }
  private async drain() {
    await this.load();
    try {
      while(!this.deleted && this.state.dirty) {
        const text=this.state.text;
        const result=await this.save({text,version:this.version});
        if(this.deleted)return;
        this.saved=result.text;this.version=result.version;
        this.patch({dirty:this.state.text!==this.saved,error:''});
      }
    }catch(e){this.patch({error:(e as Error).message});throw e;}
  }
  async reload() {
    if(this.deleted)return;
    await this.writing?.catch(()=>{});
    this.edited=false;this.patch({ready:false,dirty:false,error:''});await this.load();
  }
}
const stores=new WeakMap<QueryClient,Map<string,DeskDraft>>();
async function draftPath(scope:string) {
  if(scope.startsWith('chat:'))return '/assistant-drafts/'+encodeURIComponent(scope.slice(5));
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(scope));
  return '/assistant-drafts/new-'+[...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,'0')).join('');
}
export function discardDeskDraft(cache:QueryClient,id:string) {
  const drafts=stores.get(cache),key='chat:'+id;
  drafts?.get(key)?.markDeleted();drafts?.delete(key);
}
export function deskDraftFor(cache:QueryClient,scope:string,seed='') {
    let drafts=stores.get(cache);if(!drafts){drafts=new Map();stores.set(cache,drafts);}
    let d=drafts.get(scope);
    if(!d){
      d=new DeskDraft(async()=>rd1<Stored>(await draftPath(scope)),async input=>rd1<Stored>(await draftPath(scope),input,'PUT'),seed);
      drafts.set(scope,d);
    }
    return d;
}
export function useDeskDraft(scope:string,seed:string,entryKey:string) {
  const cache=useQueryClient();
  const draft=useMemo(()=>deskDraftFor(cache,scope,seed),[scope,cache]);
  const state=useSyncExternalStore(draft.subscribe,draft.snapshot,draft.snapshot);
  useEffect(()=>{
    let active=true;const initialEdits=draft.edits;
    void draft.load().then(async()=>{
      const nav=window.history.state;
      if(!active || !seed || nav?.key!==entryKey || nav?.usr?.finderDraft!==seed)return;
      if(draft.edits===initialEdits)draft.edit(seed);
      await draft.flush();
      const saved=window.history.state;
      if(saved?.key===entryKey && saved?.usr?.finderDraft===seed){
        const usr={...saved.usr};delete usr.finderDraft;
        window.history.replaceState({...saved,usr},'');
      }
    }).catch(()=>{});
    return ()=>{active=false;if(draft.state.dirty)void draft.flush().catch(()=>{});};
  },[draft,seed,entryKey]);
  useEffect(()=>{
    if(!state.ready || !state.dirty || state.error)return;
    const timer=window.setTimeout(()=>{void draft.flush().catch(()=>{});},220);
    return ()=>window.clearTimeout(timer);
  },[draft,state]);
  useNavigationSave(state.dirty && !state.submitted,()=>draft.flush(),()=>{});
  return {draft,state};
}
