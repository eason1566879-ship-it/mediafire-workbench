import {useEffect,useState,useSyncExternalStore} from 'react';
import {rd1} from '@/lib/rd1-api';
import type {LibraryQuery} from '../../../../server/src/domain/library-contracts';

export type TableSort=NonNullable<LibraryQuery['sort']>;
type Preference={sort:TableSort|null};
export function tableSortPath(dataset:LibraryQuery['dataset'],sheetId?:string,sourceKey?:string){
 if(dataset==='source')return null;
 const path='/library/sort-preferences/'+dataset;
 if(dataset!=='feishu')return path;
 if(!sheetId||!sourceKey)return null;
 return path+'?'+new URLSearchParams({sheetId,sourceKey});
}
export function validTableSort(value:unknown):value is TableSort{
 if(!value||typeof value!=='object')return false;
 const sort=value as Partial<TableSort>;
 return typeof sort.field==='string'&&!!sort.field.trim()&&(sort.direction==='asc'||sort.direction==='desc');
}
export function effectiveTableSort(route:unknown,explicitDefault:boolean,stored:TableSort|null,known?:ReadonlySet<string>){
 const selected=route!==undefined?route:explicitDefault?null:stored;
 return validTableSort(selected)&&(!known||known.has(selected.field))?selected:undefined;
}
type Snapshot={sort:TableSort|null;status:'loading'|'ready'|'saving'|'readError'|'writeError';error:string};
const initial:Snapshot={sort:null,status:'loading',error:''};
type Entry={state:Snapshot;revision:number;read?:Promise<void>;write?:Promise<void>};
export class TableSortPreferences{
 private entries=new Map<string,Entry>();
 private listeners=new Set<()=>void>();
 constructor(private get:(key:string)=>Promise<Preference>,private put:(key:string,value:Preference)=>Promise<Preference>){}
 subscribe=(fn:()=>void)=>{this.listeners.add(fn);return ()=>{this.listeners.delete(fn);};};
 snapshot=(key:string|null)=>key?this.entries.get(key)?.state??initial:initial;
 private entry(key:string){let entry=this.entries.get(key);if(!entry){entry={state:initial,revision:0};this.entries.set(key,entry);}return entry;}
 private publish(entry:Entry,state:Snapshot){entry.state=state;this.listeners.forEach(fn=>fn());}
 load(key:string){
  const entry=this.entry(key);
  if(entry.write||entry.state.status==='writeError')return entry.write;
  if(entry.read)return entry.read;
  const revision=entry.revision;
  if(entry.state.status==='readError')this.publish(entry,{...initial});
  entry.read=this.get(key).then(value=>{
   if(entry.revision===revision)this.publish(entry,{sort:validTableSort(value.sort)?value.sort:null,status:'ready',error:''});
  },(error:Error)=>{if(entry.revision===revision)this.publish(entry,{...entry.state,status:'readError',error:error.message});}).finally(()=>{entry.read=undefined;});
  return entry.read;
 }
 save(key:string,sort:TableSort|null){
  const entry=this.entry(key);entry.revision++;
  this.publish(entry,{sort,status:'saving',error:''});
  if(!entry.write)entry.write=this.drain(key,entry);
  return entry.write;
 }
 private async drain(key:string,entry:Entry){
  try{
   for(;;){
    const revision=entry.revision;
    try{
     const saved=await this.put(key,{sort:entry.state.sort});
     if(revision!==entry.revision)continue;
     this.publish(entry,{sort:saved.sort,status:'ready',error:''});
    }catch(error){
     if(revision!==entry.revision)continue;
     this.publish(entry,{...entry.state,status:'writeError',error:(error as Error).message});
    }
    break;
   }
  }finally{entry.write=undefined;}
 }
}
const store=new TableSortPreferences(key=>rd1<Preference>(key),(key,value)=>rd1<Preference>(key,value,'PUT'));
export function useTableSort(key:string|null){
 const state=useSyncExternalStore(store.subscribe,()=>store.snapshot(key),()=>initial);
 const [readKey,setReadKey]=useState<string|null>(null);
 useEffect(()=>{
  let current=true;setReadKey(null);
  if(key)void Promise.resolve(store.load(key)).then(()=>{if(current)setReadKey(key);});
  return ()=>{current=false;};
 },[key]);
 return {...state,hydrated:!!key&&readKey===key,save:(sort:TableSort|null)=>key&&store.save(key,sort),
  retry:()=>key&&(state.status==='writeError'?store.save(key,state.sort):store.load(key))};
}
