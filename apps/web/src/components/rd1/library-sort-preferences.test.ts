import {describe,expect,it,vi} from 'vitest';
import {effectiveTableSort,tableSortPath,TableSortPreferences,type TableSort} from './library-sort-preferences';

type Preference={sort:TableSort|null};
const byName:TableSort={field:'displayName',direction:'asc'};
const byFans:TableSort={field:'followers',direction:'desc'};
function deferred<T>(){
 let resolve!:(value:T)=>void;
 const promise=new Promise<T>(done=>{resolve=done;});
 return {promise,resolve};
}
describe('table sort preferences',()=>{
 it('keys a Feishu tab by the complete document and sheet identities, and each business table by its dataset',()=>{
  const a=tableSortPath('feishu','shared','book & one')!;
  expect(new URL(a,'http://test').searchParams.get('sourceKey')).toBe('book & one');
  expect(new URL(a,'http://test').searchParams.get('sheetId')).toBe('shared');
  expect(new Set([a,tableSortPath('feishu','shared','two'),tableSortPath('feishu','other','book & one'),tableSortPath('creators'),tableSortPath('suppliers')]).size).toBe(5);
  expect(tableSortPath('creators','unexpected','ignored')).toBe('/library/sort-preferences/creators');
  expect(tableSortPath('feishu','shared')).toBeNull();expect(tableSortPath('feishu',undefined,'book')).toBeNull();expect(tableSortPath('source')).toBeNull();
 });
 it('uses a link or named view before preferences, allowing named or explicitly cleared default order',()=>{
  expect(effectiveTableSort(undefined,false,byName)).toEqual(byName);
  expect(effectiveTableSort(byFans,false,byName)).toEqual(byFans);
  expect(effectiveTableSort(undefined,true,byName)).toBeUndefined();
  expect(effectiveTableSort({field:'removed',direction:'asc'},false,byName,new Set(['displayName']))).toBeUndefined();
  expect(effectiveTableSort({field:'displayName',direction:'other'},false,byName)).toBeUndefined();
  expect(effectiveTableSort(undefined,false,byName,new Set(['displayName']))).toEqual(byName);
  expect(effectiveTableSort(undefined,false,byName,new Set(['different']))).toBeUndefined();
 });
 it('restores sort for the correct sheet when returning and after a fresh session, including an explicitly cleared sort',async()=>{
  const records=new Map<string,Preference>();
  const read=async(key:string)=>records.get(key)??{sort:null};
  const write=async(key:string,data:Preference)=>{records.set(key,data);return data;};
  const a=tableSortPath('feishu','main','book')!,b=tableSortPath('feishu','other','book')!,otherDoc=tableSortPath('feishu','main','other')!;
  const first=new TableSortPreferences(read,write);
  await first.save(a,byName);await first.save(b,byFans);await first.load(a);
  expect(first.snapshot(a).sort).toEqual(byName);
  const second=new TableSortPreferences(read,write);
  await Promise.all([second.load(a),second.load(b),second.load(otherDoc)]);
  expect(second.snapshot(a).sort).toEqual(byName);expect(second.snapshot(b).sort).toEqual(byFans);expect(second.snapshot(otherDoc).sort).toBeNull();
  await second.save(a,null);
  const afterClear=new TableSortPreferences(read,write);await afterClear.load(a);await afterClear.load(b);
  expect(afterClear.snapshot(a)).toMatchObject({status:'ready',sort:null});expect(afterClear.snapshot(b).sort).toEqual(byFans);
 });
 it('ignores an outdated GET and serializes a delayed save before the final clear',async()=>{
  const start=deferred<Preference>(),firstPut=deferred<Preference>();
  const writes=vi.fn(async(_key:string,value:Preference)=>value);
  writes.mockImplementationOnce(()=>firstPut.promise);
  const prefs=new TableSortPreferences(()=>start.promise,writes);
  const load=prefs.load('a'),write=prefs.save('a',byName);
  const clear=prefs.save('a',null);
  expect(writes).toHaveBeenCalledTimes(1);
  start.resolve({sort:byFans});await load;
  expect(prefs.snapshot('a')).toMatchObject({sort:null,status:'saving'});
  firstPut.resolve({sort:byName});await Promise.all([write,clear]);
  expect(writes.mock.calls).toEqual([['a',{sort:byName}],['a',{sort:null}]]);
  expect(prefs.snapshot('a')).toMatchObject({sort:null,status:'ready'});
 });
 it('does not overwrite an unsaved edit on re-entry, and retries the exact clear without changing another sheet',async()=>{
  const read=vi.fn(async()=>({sort:byName}));
  const write=vi.fn(async(_key:string,v:Preference)=>v);
  write.mockRejectedValueOnce(new Error('保存失败'));
  const prefs=new TableSortPreferences(read,write);
  await prefs.save('a',null);await prefs.load('b');await prefs.load('a');
  expect(read.mock.calls).toHaveLength(1);expect(prefs.snapshot('a')).toMatchObject({sort:null,status:'writeError'});
  await prefs.save('a',prefs.snapshot('a').sort);
  expect(write.mock.calls).toEqual([['a',{sort:null}],['a',{sort:null}]]);
  expect(prefs.snapshot('b').sort).toEqual(byName);
 });
 it('recovers from read failure without generating a default-order write',async()=>{
  const read=vi.fn(async()=>({sort:byName}));read.mockRejectedValueOnce(new Error('暂不可用'));
  const write=vi.fn(async(_key:string,value:Preference)=>value);
  const prefs=new TableSortPreferences(read,write);
  await prefs.load('a');expect(prefs.snapshot('a').status).toBe('readError');
  await prefs.load('a');expect(prefs.snapshot('a')).toMatchObject({status:'ready',sort:byName});
  expect(write).not.toHaveBeenCalled();
 });
});
