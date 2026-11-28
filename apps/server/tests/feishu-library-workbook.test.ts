import {afterEach,beforeEach,expect,it} from 'vitest';
import {freshTestDb} from './helpers.js';
import {applyFeishuSnapshot,applyFeishuWorkbook} from '../src/services/feishu-sync.js';
import {queryLibrary} from '../src/services/rd1-library.js';
import {lookupReply} from '../src/services/ai-chat-lookup.js';
import {feishuStatus} from '../src/services/feishu-source.js';
import {creatorFeishuOrigins} from '../src/services/feishu-library.js';
import {MIGRATION_014_SQL} from '../src/db/migrations/014_feishu_workbook.js';
import Database from 'better-sqlite3';

let f:ReturnType<typeof freshTestDb>;
const url='https://team.feishu.cn/sheets/document?sheet=chosen';
const profile='https://www.xiaohongshu.com/user/profile/synthetic';
const tab=(id:string,title:string,rows:string[][],index:number)=>({sheetId:id,title,rows,index,hidden:false,revision:'2',rowCount:rows.length,columnCount:rows[0].length});
const header=['达人昵称','主页链接','合作平台','达人id'];
const chosen=tab('chosen','全部达人',[header,['合成达人',profile,'小红书','external-id']],0);
const reviews=tab('reviews','达人红黑榜',[[...header,'红黑榜','上榜理由'],['已知别名','','小红书','external-id','红榜','明确推荐'],['待核实','','小红书','unknown-id','黑榜','明确提醒']],1);
const book={spreadsheetToken:'document',title:'合成文档',revision:'2',sheets:[chosen,reviews]};
beforeEach(()=>{f=freshTestDb();f.db.prepare('UPDATE feishu_source SET url=?').run(url);});
afterEach(()=>f.cleanup());

it('shows one coherent Feishu row per account, preserves historical filters and numeric ordering',()=>{
  const headers=[...header,'达人类型','粉丝数(w)','合作项目','合作价格（裸价）'];
  const second=profile+'-second';
  const deals=tab('chosen','历史合作',[headers,
    ['合成一',profile,'小红书','001','生活','9.5','甲项目','800'],
    ['合成一',profile,'小红书','001','运动','9','乙项目','900'],
    ['合成二',second,'小红书','002','数码','20','丙项目','1600']],0);
  applyFeishuWorkbook(f.db,0,{...book,sheets:[deals,tab('vendors','供应商',[['供应商名称','供应商专属资料']],1)]});
  const separate=queryLibrary(f.db,{dataset:'creators'});
  const owner=separate.items.find(r=>r.values['original:达人昵称']==='合成一')!.creatorId!;
  // A merged multi-account creator must never inherit another account's commercial row.
  const sibling=separate.items.find(r=>r.values['original:达人昵称']==='合成二')!;
  f.db.prepare('UPDATE platform_accounts SET creator_id=? WHERE id=?').run(owner,sibling.id);
  f.db.prepare('UPDATE feishu_rows SET creator_id=? WHERE creator_id=?').run(owner,sibling.creatorId);
  const list=queryLibrary(f.db,{dataset:'creators',creatorId:owner,sort:{field:'original:粉丝数(w)',direction:'asc'}});
  expect(list.feishuHeaders).toEqual(headers);
  expect(list.items.map(r=>r.values['original:粉丝数(w)'])).toEqual(['9.5','20']);
  expect(list.items.map(r=>r.feishuRowNo)).toEqual([2,4]);
  expect(list.items[0].values).toMatchObject({'accountOriginal:达人类型':'生活','original:合作价格（裸价）':'800','original:合作项目':'甲项目'});
  expect(list.items[1].values).toMatchObject({'accountOriginal:达人类型':'数码','original:合作价格（裸价）':'1600','original:合作项目':'丙项目'});
  const filtered=(field:string)=>queryLibrary(f.db,{dataset:'creators',creatorId:owner,filters:[{field,op:'contains',value:'数码'}]}).total;
  expect(filtered('accountOriginal:达人类型')).toBe(1);
  expect(filtered('original:达人类型')).toBe(2);
  const query={dataset:'creators' as const,creatorId:owner,filters:[{field:'original:达人类型',op:'contains' as const,value:'数码'}]};
  const plan={query,explanation:'查询分类',unresolved:[]};
  const answer=lookupReply(f.db,'有哪些达人类型是数码的账号？',{},plan,list.columns);
  expect(answer.result?.total).toBe(1);
  expect(answer.plan?.query.filters?.[0]?.field).toBe('accountOriginal:达人类型');
  const historical=lookupReply(f.db,'按达人历次来源看，达人类型有数码的有哪些？',{},plan,list.columns);
  expect(historical.result?.total).toBe(2);
  expect(historical.text).toContain('达人历次来源');
});

it('migrates the previously selected tab without changing any source keys',()=>{
  const db=new Database(':memory:');
  try{
    db.exec('CREATE TABLE feishu_source(id INTEGER,url TEXT,synced_url TEXT,title TEXT,headers_json TEXT); CREATE TABLE feishu_rows(row_key TEXT,row_no INTEGER,values_json TEXT);');
    db.prepare('INSERT INTO feishu_source VALUES(1,?,?,?,?)').run(url,url,'达人','["列"]');
    db.exec("INSERT INTO feishu_rows VALUES('original-key',2,'[]')");
    db.exec(MIGRATION_014_SQL);
    expect(db.prepare('SELECT row_key,sheet_id FROM feishu_rows').get()).toEqual({row_key:'original-key',sheet_id:'chosen'});
    expect(db.prepare('SELECT sheet_id FROM feishu_sheets').pluck().get()).toBe('chosen');
  }finally{db.close();}
});

it('expands a single-sheet mirror, shows all reviews, resolves verified cross-sheet IDs and preserves source coordinates',()=>{
  applyFeishuSnapshot(f.db,0,chosen);
  const prior=queryLibrary(f.db,{dataset:'feishu'}).items[0];
  expect(applyFeishuWorkbook(f.db,1,book)).toMatchObject({added:2,unchanged:1,removed:0});
  expect(queryLibrary(f.db,{dataset:'feishu'}).items[0].id).toBe(prior.id);
  const list=queryLibrary(f.db,{dataset:'review'});
  expect(list.total).toBe(2);
  const known=list.items.find(r=>r.creatorId)!;
  expect(known.creatorId).toBe(prior.creatorId);
  expect(creatorFeishuOrigins(f.db,prior.creatorId!)).toEqual([
    {sheetId:'chosen',title:'全部达人',count:1},
    {sheetId:'reviews',title:'达人红黑榜',count:1},
  ]);
  const pending=list.items.find(r=>!r.creatorId)!;
  expect(pending.values).toMatchObject({identityStatus:'身份待核实',sentiment:'提醒','original:上榜理由':'明确提醒'});
  const original=queryLibrary(f.db,{dataset:'feishu',feishuSheetId:pending.feishuSheetId,feishuRowKey:pending.feishuRowKey});
  expect(original.items.map(r=>r.feishuRowNo)).toEqual([3]);
  expect(original.items[0].values['original:上榜理由']).toBe('明确提醒');
  expect(applyFeishuWorkbook(f.db,2,book)).toMatchObject({added:0,updated:0,unchanged:3,removed:0});
  expect(queryLibrary(f.db,{dataset:'review'}).total).toBe(2);
  const status=feishuStatus(f.db);
  f.db.exec("CREATE TEMP TRIGGER fail_book BEFORE UPDATE ON feishu_sheets WHEN new.sheet_id='reviews' BEGIN SELECT RAISE(ABORT,'fixture'); END");
  expect(()=>applyFeishuWorkbook(f.db,3,{...book,sheets:[{...chosen,rows:[header]},reviews]})).toThrow();
  expect(feishuStatus(f.db)).toEqual(status);
  f.db.exec('DROP TRIGGER fail_book');
  applyFeishuWorkbook(f.db,3,{...book,sheets:[chosen]});
  expect(queryLibrary(f.db,{dataset:'review'}).total).toBe(0);
  expect(creatorFeishuOrigins(f.db,prior.creatorId!)).toEqual([{sheetId:'chosen',title:'全部达人',count:1}]);
  expect(()=>queryLibrary(f.db,{dataset:'feishu',feishuSheetId:'reviews'})).toThrow(/已移除/);
});
