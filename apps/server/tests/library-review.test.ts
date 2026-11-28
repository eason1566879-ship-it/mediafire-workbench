import {afterEach,beforeEach,describe,expect,it} from 'vitest';
import ExcelJS from 'exceljs';
import {randomUUID} from 'node:crypto';
import {freshTestDb} from './helpers.js';
import {queryLibrary,exportLibrary} from '../src/services/rd1-library.js';
import {createImportJob,configureImportJob,previewImportJob,commitImportJob} from '../src/services/rd1-import.js';
import {saveLibraryView,listLibraryViews} from '../src/services/library-views.js';
import {previewResourceMerge,mergeResources} from '../src/services/rd1-merge.js';
import {saveResource} from '../src/services/rd1-identity.js';

describe('independent DATA-4 library edge review',()=>{
 let env:ReturnType<typeof freshTestDb>;
 beforeEach(()=>{env=freshTestDb();});afterEach(()=>env.cleanup());
 async function imported(rows:unknown[][]){
  const w=new ExcelJS.Workbook();w.addWorksheet('审查底表').addRows(rows);
  const job=await createImportJob(env.db,{fileName:'合成审查.xlsx',buffer:Buffer.from(await w.xlsx.writeBuffer())});
  configureImportJob(env.db,{id:job.id,configVersion:1,configs:[{sheet:'审查底表',purpose:'creator',headerRow:1,platform:'xiaohongshu',namespace:'user_id',mapping:{昵称:'displayName',ID:'platformUserId'}}]});
  const p=previewImportJob(env.db,{id:job.id});expect(p.counts.ready).toBe(rows.length-1);
  return commitImportJob(env.db,{id:job.id,configVersion:p.configVersion,previewVersion:p.previewVersion,selectedRowKeys:p.rows.map(r=>r.rowKey),idempotencyKey:randomUUID()});
 }
 it('matches numeric cells by their displayed text when mixed-type original columns fall back to text',async()=>{
  await imported([['昵称','ID','新字段'],['合成甲','review001',12],['合成乙','review002','待确认']]);
  expect(queryLibrary(env.db,{dataset:'source'}).columns.find(c=>c.key==='original:新字段')?.type).toBe('text');
  const eq=queryLibrary(env.db,{dataset:'source',filters:[{field:'original:新字段',op:'eq',value:'12'}]});
  expect(eq.total).toBe(1);expect(eq.items[0].values['original:新字段']).toBe(12);
  const neq=queryLibrary(env.db,{dataset:'source',filters:[{field:'original:新字段',op:'neq',value:'12'}]});
  expect(neq.total).toBe(1);expect(neq.items[0].values['original:新字段']).toBe('待确认');
 });
 it('treats mixed boolean/text raw columns consistently for equality without converting raw data',async()=>{
  await imported([['昵称','ID','新字段'],['合成甲','review003',false],['合成乙','review004','未核实']]);
  const eq=queryLibrary(env.db,{dataset:'source',filters:[{field:'original:新字段',op:'eq',value:'false'}]});
  expect(eq.total).toBe(1);expect(eq.items[0].values['original:新字段']).toBe(false);
 });
 it('keeps source values immutable after current creator edits and retains columns added after a saved view',async()=>{
  await imported([['昵称','ID','首批字段'],['原昵称','review005','原值']]);
  const before=queryLibrary(env.db,{dataset:'source'}),id=before.items[0].creatorId!;
  const saved=saveLibraryView(env.db,{name:'旧视图',config:{query:{dataset:'source'},columns:['original:昵称','original:首批字段']},idempotencyKey:randomUUID()});
  env.db.prepare('UPDATE creators SET display_name=? WHERE id=?').run('当前新昵称',id);
  await imported([['昵称','ID','新增字段'],['第二批','review006','新值']]);
  const restored=listLibraryViews(env.db).find(v=>v.id===saved.id)!;
  const result=queryLibrary(env.db,restored.config.query);
  expect(result.total).toBe(2);expect(result.columns.some(c=>c.key==='original:新增字段')).toBe(true);
  expect(result.items.find(r=>r.creatorId===id)?.values['original:昵称']).toBe('原昵称');
  expect(restored.config.columns).toEqual(['original:昵称','original:首批字段']);
 });
 it('export and query are pure reads and formula-like multiline text remains a string in XLSX',async()=>{
  await imported([['昵称','ID','新字段'],['合成甲','000000000000000001','\n=1+1'],['合成乙','review007','@SUM(1,2)']]);
  const baseline=env.db.prepare('SELECT total_changes() n').get();
  queryLibrary(env.db,{dataset:'source'});
  const bytes=await exportLibrary(env.db,{dataset:'source',columns:['original:ID','original:新字段'],page:99,pageSize:1});
  expect(env.db.prepare('SELECT total_changes() n').get()).toEqual(baseline);
  const back=new ExcelJS.Workbook();await back.xlsx.load(bytes as any);const s=back.worksheets[0];
  expect(s.rowCount).toBe(3);expect(s.getCell('A2').value).toBe('000000000000000001');
  expect(s.getCell('B2').value).toBe('\n=1+1');expect(s.getCell('B2').formula).toBeUndefined();expect(s.getCell('B3').formula).toBeUndefined();
 });
 it('keeps imported provenance visible from the surviving creator after a resource merge',async()=>{
  await imported([['昵称','ID','新字段'],['来源达人','review008','来源证据']]);
  const before=queryLibrary(env.db,{dataset:'source'}),sourceId=before.items[0].creatorId!;
  const rawBefore=env.db.prepare('SELECT id,raw_values,entity_refs FROM rd1_source_rows ORDER BY id').all();
  const target=saveResource(env.db,{displayName:'合并后主档案',idempotencyKey:randomUUID()});
  const preview=previewResourceMerge(env.db,{sourceId,targetId:target.id});
  mergeResources(env.db,{sourceId,targetId:target.id,sourceVersion:preview.sourceVersion,targetVersion:preview.targetVersion,previewHash:preview.previewHash,fieldChoices:Object.fromEntries(preview.fields.map(f=>[f.field,'target' as const])),idempotencyKey:randomUUID()},()=>({id:'isolated-test-backup'}));
  const linked=queryLibrary(env.db,{dataset:'source',creatorId:target.id});
  expect(linked.total).toBe(1);expect(linked.items[0].values['original:新字段']).toBe('来源证据');
  const current=queryLibrary(env.db,{dataset:'creators',sourceId:before.sources[0].id});
  expect(current.items.some(r=>r.creatorId===target.id)).toBe(true);
  expect(current.items.every(r=>r.creatorId===target.id)).toBe(true);
  expect(env.db.prepare('SELECT id,raw_values,entity_refs FROM rd1_source_rows ORDER BY id').all()).toEqual(rawBefore);
 });
});
