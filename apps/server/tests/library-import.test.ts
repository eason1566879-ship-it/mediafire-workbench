import {it,expect} from 'vitest';
import ExcelJS from 'exceljs';
import {freshTestDb} from './helpers.js';
import {createImportJob,configureImportJob,previewImportJob,commitImportJob} from '../src/services/rd1-import.js';
it('keeps homepage and backend links distinct and maps the actual submission header vocabulary',async()=>{
 const f=freshTestDb();try{
  const book=new ExcelJS.Workbook(),sheet=book.addWorksheet('提报达人库');
  sheet.addRow(['达人昵称','达人id','达人类型','提报平台','粉丝数(w)','后台链接','主页链接','提报笔记形式','提报项目','提报价格（裸价）','提报年月','新增常驻城市']);
  sheet.addRow(['字段验收达人','000023','美食','小红书',7.9,'https://pgy.xiaohongshu.com/creator/000023','https://www.xiaohongshu.com/user/profile/abcdef123456789012345678','报备视频','示例提报',3500,'2026年5月','杭州']);
  const job=await createImportJob(f.db,{fileName:'字段验收.xlsx',buffer:Buffer.from(await book.xlsx.writeBuffer())});
  const mapping=job.sheets[0].suggestedMapping;
  expect(mapping['后台链接']).toBeUndefined();
  expect(mapping['主页链接']).toBe('profileUrl');
  expect(mapping['提报笔记形式']).toBe('contentType');
  expect(mapping['提报年月']).toBe('dateValue');
  configureImportJob(f.db,{id:job.id,configVersion:1,configs:[{sheet:sheet.name,purpose:'submission',headerRow:1,mapping,namespace:'pgy_id',units:{followers:'wan'},defaults:{taxBasis:'exclusive'},unknownColumns:'preserve'}]});
  const p=previewImportJob(f.db,{id:job.id});expect(p.rows[0].issues).toEqual([]);expect(p.rows[0].state).toBe('ready');
  commitImportJob(f.db,{id:job.id,configVersion:p.configVersion,previewVersion:p.previewVersion,selectedRowKeys:p.rows.map(r=>r.rowKey),idempotencyKey:'import-headers'});
  const fact=f.db.prepare('SELECT price_cents,date_value,payload FROM resource_facts').get() as any;
  expect(fact.price_cents).toBe(350000);expect(fact.date_value).toBe('2026-05');
  expect(JSON.parse(fact.payload)).toMatchObject({contentType:'video',unknownColumns:{后台链接:'https://pgy.xiaohongshu.com/creator/000023',新增常驻城市:'杭州'}});
  const raw=JSON.parse((f.db.prepare('SELECT raw_values FROM rd1_source_rows').get() as any).raw_values);
  expect(raw['粉丝数(w)']).toBe(7.9);expect(raw['达人id']).toBe('000023');expect(raw['新增常驻城市']).toBe('杭州');
  expect(f.db.prepare('SELECT followers FROM platform_accounts').get()).toEqual({followers:79000});
 }finally{f.cleanup();}
});
