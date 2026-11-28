import {afterEach,expect,it} from 'vitest';
import ExcelJS from 'exceljs';
import AdmZip from 'adm-zip';
import {randomBytes} from 'node:crypto';
import {freshTestDb} from './helpers.js';
import {createImportJob} from '../src/services/rd1-import.js';
const opened:ReturnType<typeof freshTestDb>[]=[];
function setup(){const f=freshTestDb();opened.push(f);return f.db;}
afterEach(()=>opened.splice(0).forEach(f=>f.cleanup()));
async function workbook(){const w=new ExcelJS.Workbook();w.addWorksheet('资料').addRows([['昵称','主页链接'],['合成大文件','https://www.xiaohongshu.com/user/profile/fixture']]);return new AdmZip(Buffer.from(await w.xlsx.writeBuffer()));}
it('accepts a valid workbook larger than 20MB with embedded media and preserves cells without importing images',async()=>{
 const zip=await workbook();zip.addFile('xl/media/image1.png',randomBytes(21*1024*1024));const bytes=zip.toBuffer(),db=setup();expect(bytes.length).toBeGreaterThan(20*1024*1024);
 const j=await createImportJob(db,{fileName:'合成含图片资源库.xlsx',buffer:bytes});expect(j.sheets[0].rowCount).toBe(1);expect(j.sheets[0].sample[1][1]).toContain('/profile/fixture');expect(j.warnings.join('')).toContain('图片');expect(db.prepare('SELECT count(*) n FROM creators').get()).toEqual({n:0});
},30000);
it('still rejects uploads beyond 50MB before persisting any job',async()=>{
 const db=setup();await expect(createImportJob(db,{fileName:'超大.xlsx',buffer:Buffer.alloc(50*1024*1024+1)})).rejects.toThrow('50MB');expect(db.prepare('SELECT count(*) n FROM rd1_import_jobs').get()).toEqual({n:0});
});
it('retains expanded archive limits even if the uploaded archive is small',async()=>{
 const zip=await workbook();zip.addFile('xl/media/large.bin',Buffer.alloc(61*1024*1024));await expect(createImportJob(setup(),{fileName:'异常.xlsx',buffer:zip.toBuffer()})).rejects.toThrow(/解压体积|压缩比/);
},30000);
