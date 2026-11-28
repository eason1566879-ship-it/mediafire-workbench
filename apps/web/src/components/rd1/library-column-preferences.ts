import {useEffect,useSyncExternalStore} from 'react';
import {rd1} from '@/lib/rd1-api';
import type {LibraryColumnPreferences,LibraryDataset,LibraryViewConfig} from '../../../../server/src/domain/library-contracts';

export type ColumnView=LibraryViewConfig&{allColumns?:boolean};
export function resolveColumnView(view:ColumnView,preference:LibraryColumnPreferences|null,named:boolean):ColumnView{
 if(!preference||named||view.columns.length||Object.keys(view.widths??{}).length||view.allColumns!==undefined)return view;
 return {...view,...preference};
}
export function orderedAllColumns(order:string[],current:string[]){
 const schema=new Set(current);
 return [...new Set([...order.filter(key=>schema.has(key)),...current])];
}
// A sheet or source filter can expose only part of a dataset's schema.
export function keepAbsentColumns(previous:string[],known:Set<string>,next:string[]){
 const merged:string[]=[];let position=0;
 for(const key of previous){
  if(!known.has(key))merged.push(key);
  else if(position<next.length)merged.push(next[position++]);
 }
 return [...new Set([...merged,...next.slice(position)])];
}

type Snapshot={value:LibraryColumnPreferences|null;ready:boolean;status:'loading'|'ready'|'saving'|'readError'|'writeError';error:string};
const initial:Snapshot={value:null,ready:false,status:'loading',error:''};
type Entry={snapshot:Snapshot;revision:number;reading?:Promise<void>;writing?:Promise<void>};
export class LibraryColumnPreferencesStore{
 private entries=new Map<LibraryDataset,Entry>();
 private listeners=new Set<()=>void>();
 constructor(private read:(dataset:LibraryDataset)=>Promise<LibraryColumnPreferences|null>,private write:(dataset:LibraryDataset,value:LibraryColumnPreferences)=>Promise<LibraryColumnPreferences>){}
 subscribe=(cb:()=>void)=>{this.listeners.add(cb);return ()=>{this.listeners.delete(cb);};};
 private entry(dataset:LibraryDataset){
  let current=this.entries.get(dataset);
  if(!current){current={snapshot:initial,revision:0};this.entries.set(dataset,current);}
  return current;
 }
 snapshot=(dataset:LibraryDataset)=>this.entries.get(dataset)?.snapshot??initial;
 private publish(entry:Entry,snapshot:Snapshot){entry.snapshot=snapshot;this.listeners.forEach(listener=>listener());}
 load(dataset:LibraryDataset){
  const entry=this.entry(dataset);
  if(entry.writing||entry.snapshot.status==='writeError')return entry.writing;
  if(entry.reading)return entry.reading;
  const revision=entry.revision;
  this.publish(entry,{...entry.snapshot,ready:false,status:'loading',error:''});
  entry.reading=this.read(dataset).then(value=>{
   if(entry.revision===revision)this.publish(entry,{value,ready:true,status:'ready',error:''});
  },(error:Error)=>{
   if(entry.revision===revision)this.publish(entry,{...entry.snapshot,ready:false,status:'readError',error:error.message});
  }).finally(()=>{entry.reading=undefined;});
  return entry.reading;
 }
 save(dataset:LibraryDataset,value:LibraryColumnPreferences){
  const entry=this.entry(dataset);
  if(!entry.snapshot.ready)return;
  entry.revision++;
  this.publish(entry,{value,ready:true,status:'saving',error:''});
  if(!entry.writing)entry.writing=this.drain(dataset,entry);
  return entry.writing;
 }
 private async drain(dataset:LibraryDataset,entry:Entry){
  try{
   while(entry.snapshot.value){
    const revision=entry.revision;
    try{
     const saved=await this.write(dataset,entry.snapshot.value);
     if(revision!==entry.revision)continue;
     this.publish(entry,{value:saved,ready:true,status:'ready',error:''});break;
    }catch(e){
     if(revision!==entry.revision)continue;
     this.publish(entry,{...entry.snapshot,status:'writeError',error:(e as Error).message});break;
    }
   }
  }finally{entry.writing=undefined;}
 }
}
const path=(dataset:LibraryDataset)=>'/library/column-preferences/'+dataset;
const store=new LibraryColumnPreferencesStore(dataset=>rd1<LibraryColumnPreferences|null>(path(dataset)),(dataset,value)=>rd1<LibraryColumnPreferences>(path(dataset),value,'PUT'));
export function useLibraryColumnPreferences(dataset:LibraryDataset,enabled:boolean){
 const snapshot=useSyncExternalStore(store.subscribe,()=>store.snapshot(dataset),()=>initial);
 useEffect(()=>{if(enabled)void store.load(dataset);},[dataset,enabled]);
 return {...snapshot,save:(value:LibraryColumnPreferences)=>store.save(dataset,value),retry:()=>snapshot.status==='writeError'&&snapshot.value?store.save(dataset,snapshot.value):store.load(dataset)};
}
