import {it,expect} from 'vitest';
import {freshTestDb} from './helpers.js';
import {listLibraryViews,saveLibraryView,deleteLibraryView,getLibraryColumnPreferences,saveLibraryColumnPreferences,getLibrarySortPreference,saveLibrarySortPreference} from '../src/services/library-views.js';
import {feishuSortSourceKey} from '../src/domain/feishu-source.js';
import {runMigrations} from '../src/db/connection.js';
const config={query:{dataset:'submission' as const,filters:[{field:'price',op:'lte' as const,value:'5000'}]},columns:['name','price'],widths:{name:220}};
it('keeps explicitly saved business sort preferences independent of columns, datasets and the default order',()=>{
 const f=freshTestDb();
 try{
  const chosen={sort:{field:'followers',direction:'desc' as const}};
  expect(saveLibrarySortPreference(f.db,'creators',{},chosen)).toEqual(chosen);
  expect(getLibrarySortPreference(f.db,'creators')).toEqual(chosen);
  expect(getLibrarySortPreference(f.db,'cooperation')).toEqual({sort:null});
  expect(getLibraryColumnPreferences(f.db,'creators')).toBeNull();
  expect(()=>saveLibrarySortPreference(f.db,'creators',{}, {sort:{field:'unknown-field',direction:'asc'}})).toThrow();
  expect(getLibrarySortPreference(f.db,'creators')).toEqual(chosen);
  expect(saveLibrarySortPreference(f.db,'creators',{},{sort:null})).toEqual({sort:null});
  expect(getLibrarySortPreference(f.db,'creators')).toEqual({sort:null});
 }finally{f.cleanup();}
});
it('isolates mirrored workbooks and tabs, ignores removed fields and rejects stale writes',()=>{
 const f=freshTestDb();
 try{
  f.db.prepare('UPDATE feishu_source SET workbook_key=?').run('test-book-a');
  const headers=JSON.stringify(['名称','评分']);
  const insert=f.db.prepare("INSERT INTO feishu_sheets(sheet_id,title,position,hidden,kind,headers_json) VALUES(?,?,?,0,'other',?)");
  insert.run('a','第一表',1,headers);insert.run('b','第二表',2,headers);
  const scope={sheetId:'a',sourceKey:feishuSortSourceKey('test-book-a',null)};
  const value={sort:{field:'original:评分',direction:'desc' as const}};
  saveLibrarySortPreference(f.db,'feishu',scope,value);
  expect(getLibrarySortPreference(f.db,'feishu',scope)).toEqual(value);
  expect(getLibrarySortPreference(f.db,'feishu',{...scope,sheetId:'b'})).toEqual({sort:null});
  f.db.prepare('UPDATE feishu_sheets SET headers_json=? WHERE sheet_id=?').run(JSON.stringify(['名称']),'a');
  expect(getLibrarySortPreference(f.db,'feishu',scope)).toEqual({sort:null});
  expect(()=>saveLibrarySortPreference(f.db,'feishu',scope,value)).toThrow(/字段/);
  f.db.prepare('UPDATE feishu_source SET workbook_key=?').run('test-book-b');
  expect(()=>saveLibrarySortPreference(f.db,'feishu',scope,{sort:null})).toThrow(/数据源/);
  expect(getLibrarySortPreference(f.db,'feishu',{...scope,sourceKey:feishuSortSourceKey('test-book-b',null)})).toEqual({sort:null});
 }finally{f.cleanup();}
});
it('remembers all columns and ordering independently of other sheets or saved views',()=>{
 const f=freshTestDb();
 try{
  const pref={columns:['displayName','original:新字段'],widths:{displayName:210},allColumns:true};
  expect(getLibraryColumnPreferences(f.db,'creators')).toBeNull();
  expect(saveLibraryColumnPreferences(f.db,'creators',pref)).toEqual(pref);
  saveLibraryColumnPreferences(f.db,'creators',pref);
  expect(getLibraryColumnPreferences(f.db,'creators')).toEqual(pref);
  expect(getLibraryColumnPreferences(f.db,'source')).toBeNull();
  expect(listLibraryViews(f.db)).toEqual([]);
  expect(()=>saveLibraryColumnPreferences(f.db,'creators',{...pref,widths:{displayName:25}})).toThrow();
  expect(()=>saveLibraryColumnPreferences(f.db,'invalid',pref)).toThrow();
  expect(getLibraryColumnPreferences(f.db,'creators')).toEqual(pref);
 }finally{f.cleanup();}
});
it('persists a named view with columns, rejects stale edits, and retries writes idempotently',()=>{
 const f=freshTestDb();try{
  const input={name:'视频提报候选',config,idempotencyKey:'view-create'};
  const saved=saveLibraryView(f.db,input);
  expect(saved.config).toEqual(config);
  expect(saveLibraryView(f.db,input)).toEqual(saved);
  expect(listLibraryViews(f.db)).toEqual([saved]);
  const changed=saveLibraryView(f.db,{...input,id:saved.id,version:saved.version,name:'改名',idempotencyKey:'view-edit'});
  expect(changed.version).toBe(2);
  expect(()=>saveLibraryView(f.db,{...input,id:saved.id,version:1,idempotencyKey:'stale'})).toThrow(/更新/);
  expect(()=>deleteLibraryView(f.db,saved.id,{version:1,idempotencyKey:'bad-delete'})).toThrow(/更新/);
  const deletion={version:2,idempotencyKey:'delete'};
  expect(deleteLibraryView(f.db,saved.id,deletion)).toEqual({id:saved.id});
  expect(deleteLibraryView(f.db,saved.id,deletion)).toEqual({id:saved.id});
  expect(listLibraryViews(f.db)).toEqual([]);
 }finally{f.cleanup();}
});
it('rejects invalid view configs without partially saving and repeated migration preserves views',()=>{
 const f=freshTestDb();try{
  for(const invalid of [{...config,columns:[]},{...config,query:{dataset:'bogus'}},{...config,widths:{name:-1}},{...config,query:{dataset:'source',filters:[{field:'name',op:'execute'}]}}]){
   expect(()=>saveLibraryView(f.db,{name:'invalid',config:invalid as any,idempotencyKey:JSON.stringify(invalid)})).toThrow();
  }
  expect(listLibraryViews(f.db)).toEqual([]);
  const saved=saveLibraryView(f.db,{name:'保留视图',config,idempotencyKey:'valid'});
  expect(runMigrations(f.db)).toEqual([]);
  expect(listLibraryViews(f.db)).toEqual([saved]);
 }finally{f.cleanup();}
});
