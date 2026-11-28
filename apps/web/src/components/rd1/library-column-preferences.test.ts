import {describe,expect,it,vi} from 'vitest';
import type {LibraryColumnPreferences,LibraryDataset} from '../../../../server/src/domain/library-contracts';
import {keepAbsentColumns,orderedAllColumns,resolveColumnView,LibraryColumnPreferencesStore,type ColumnView} from './library-column-preferences';

const saved:LibraryColumnPreferences={columns:['original:昵称','sourceRow'],widths:{sourceRow:216},allColumns:false};
const all:LibraryColumnPreferences={...saved,allColumns:true};
const view:ColumnView={query:{dataset:'source'},columns:[]};
function deferred<T>(){
 let resolve!:(value:T)=>void;
 const promise=new Promise<T>(done=>{resolve=done;});
 return {promise,resolve};
}

describe('资源表的列偏好',()=>{
 it('restores ordinary queries and preserves the layout of named views and explicit old links',()=>{
  expect(resolveColumnView(view,saved,false)).toEqual({...view,...saved});
  expect(resolveColumnView(view,saved,true)).toBe(view);
  for(const link of [{...view,columns:['sourceFile']},{...view,widths:{sourceRow:317}},{...view,allColumns:false}]){
   expect(resolveColumnView(link,saved,false)).toBe(link);
  }
  expect(resolveColumnView(view,null,false)).toBe(view);
 });
 it('appends new dynamic and system columns in all mode, with stable order and no duplicates',()=>{
  expect(orderedAllColumns(['original:昵称','sourceRow','old','original:昵称'],['sourceRow','sourceFile','original:新增','original:昵称'])).toEqual(['original:昵称','sourceRow','sourceFile','original:新增']);
  expect(keepAbsentColumns(['original:昵称','unknown','sourceRow'],new Set(['original:昵称','sourceRow','sourceFile']),['sourceRow','original:昵称','sourceFile'])).toEqual(['sourceRow','unknown','original:昵称','sourceFile']);
 });
 it('never writes a default during first load, even on an immediate remount',async()=>{
  const incoming=deferred<LibraryColumnPreferences|null>(),read=vi.fn(()=>incoming.promise),write=vi.fn(async(_dataset:LibraryDataset,value:LibraryColumnPreferences)=>value);
  const store=new LibraryColumnPreferencesStore(read,write);
  const pending=store.load('source');void store.load('source');store.save('source',all);
  expect(read).toHaveBeenCalledTimes(1);
  expect(write).not.toHaveBeenCalled();
  incoming.resolve(saved);await pending;
  expect(store.snapshot('source')).toMatchObject({value:saved,ready:true});
  expect(write).not.toHaveBeenCalled();
 });
 it('reopens each dataset from its own saved full preference across page lifetimes',async()=>{
  const db=new Map<LibraryDataset,LibraryColumnPreferences>();
  const read=async(d:LibraryDataset)=>db.get(d)??null;
  const write=async(d:LibraryDataset,v:LibraryColumnPreferences)=>{db.set(d,v);return v;};
  const first=new LibraryColumnPreferencesStore(read,write);
  await first.load('source');await first.load('feishu');
  await first.save('source',saved);await first.save('feishu',all);
  const next=new LibraryColumnPreferencesStore(read,write);
  await next.load('feishu');await next.load('source');
  expect(next.snapshot('source').value).toEqual(saved);
  expect(next.snapshot('feishu').value).toEqual(all);
 });
 it('serializes rapid changes, preserving the latest save after leaving and returning during a write',async()=>{
  const ack=deferred<LibraryColumnPreferences>();
  const read=vi.fn(async()=>saved);
  const write=vi.fn(async(_d:LibraryDataset,v:LibraryColumnPreferences)=>v).mockReturnValueOnce(ack.promise);
  const store=new LibraryColumnPreferencesStore(read,write);
  await store.load('source');
  const send=store.save('source',all);
  const moved={...all,columns:['sourceRow','original:昵称']};
  const resized={...moved,widths:{sourceRow:321}};
  store.save('source',moved);store.save('source',resized);void store.load('source');
  expect(write).toHaveBeenCalledTimes(1);expect(read).toHaveBeenCalledTimes(1);
  ack.resolve(all);await send;
  expect(write.mock.calls.map(([,value])=>value)).toEqual([all,resized]);
  expect(store.snapshot('source')).toMatchObject({status:'ready',value:resized});
 });
 it('blocks edits after a read failure and retries only the user’s unsaved preference after a write failure',async()=>{
  const read=vi.fn(async()=>saved).mockRejectedValueOnce(new Error('暂不可用'));
  const write=vi.fn(async(_d:LibraryDataset,v:LibraryColumnPreferences)=>v).mockRejectedValueOnce(new Error('保存失败'));
  const store=new LibraryColumnPreferencesStore(read,write);
  await store.load('source');store.save('source',all);
  expect(store.snapshot('source')).toMatchObject({status:'readError',ready:false});expect(write).not.toHaveBeenCalled();
  await store.load('source');await store.save('source',all);
  expect(store.snapshot('source')).toMatchObject({status:'writeError',value:all});
  await store.load('source');expect(read).toHaveBeenCalledTimes(2);
  await store.save('source',all);
  expect(store.snapshot('source')).toMatchObject({status:'ready',value:all});
 });
});
