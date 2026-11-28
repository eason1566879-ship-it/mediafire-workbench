import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freshTestDb } from './helpers.js';
import { openDatabase, type Db } from '../src/db/connection.js';
import { queryLibrary } from '../src/services/rd1-library.js';
import { applyFeishuWorkbook } from '../src/services/feishu-sync.js';
import type { LibraryQuery } from '../src/domain/library-contracts.js';

describe('资源库提报分页与正式查询契约', () => {
  let env: ReturnType<typeof freshTestDb>;
  beforeEach(() => { env = freshTestDb(); });
  afterEach(() => env.cleanup());
  function read(query: Omit<LibraryQuery,'dataset'> = {}) {
    return queryLibrary(env.db,{dataset:'submission',...query});
  }
  function addFact(id: string, project: string, cents: number, date = '2026-02', raw: Record<string,unknown> = {}, db: Db = env.db) {
    db.prepare(`INSERT INTO resource_facts(id,kind,title,project_name,date_value,date_precision,price_cents,payload,created_at,updated_at)
      VALUES (?,'submission',?,?,?,'month',?,?,'2026-01-01','2026-01-01')`)
      .run(id,project,project,date,cents,JSON.stringify({unknownColumns:raw}));
  }
  const lowPriceFirst = {sort:{field:'price',direction:'asc'},pageSize:1} as const;

  it('同连接修改排序键及展示字段后刷新；新增、撤回同步改变总数', () => {
    addFact('a','合成一',2000);
    addFact('b','合成二',3000);
    expect(read(lowPriceFirst).items[0].id).toBe('a');
    env.db.prepare('UPDATE resource_facts SET price_cents=0,project_name=? WHERE id=?').run('修正后的项目','b');
    const after=read(lowPriceFirst);
    expect(after.items[0]).toMatchObject({id:'b',values:{price:0,projectName:'修正后的项目'}});
    addFact('c','合成三',100);
    expect(read(lowPriceFirst)).toMatchObject({total:3,totalBeforeFilter:3});
    env.db.prepare("UPDATE resource_facts SET retracted_at='2026-03-01' WHERE id='b'").run();
    expect(read(lowPriceFirst)).toMatchObject({total:2,totalBeforeFilter:2,items:[{id:'c'}]});
  });

  it('能识别另一连接的提交，即使最新行时间和行数都未变', () => {
    addFact('a','甲',100);
    addFact('b','乙',200);
    expect(read(lowPriceFirst).items[0].id).toBe('a');
    const other=openDatabase(env.db.name);
    try { other.transaction(()=>other.prepare("UPDATE resource_facts SET price_cents=50 WHERE id='b'").run())(); }
    finally { other.close(); }
    expect(read(lowPriceFirst)).toMatchObject({total:2,items:[{id:'b',values:{price:0.5}}]});
  });

  it.each([false,true])('事务内读取自己的更改，回滚后不会复用未提交的页面（已有缓存 %s）', warmed => {
    addFact('original','原记录',500);
    if (warmed) expect(read(lowPriceFirst).items[0].id).toBe('original');
    expect(()=>env.db.transaction(()=>{
      addFact('rollback','临时导入行',0);
      const inside=read(lowPriceFirst);
      expect(inside).toMatchObject({total:2,items:[{id:'rollback'}]});
      throw new Error('合成回滚');
    })()).toThrow('合成回滚');
    expect(read(lowPriceFirst)).toMatchObject({total:1,totalBeforeFilter:1,items:[{id:'original'}]});
  });

  it('每页和无匹配都包含整个资料集的列类型与列序，并纳入待核实飞书记录', () => {
    addFact('first','有数字原值',100,'2026-03',{混合:12,数量:'1',初次出现:'本页'});
    addFact('second','有文本原值',200,'2026-02',{其他:'后页独有',混合:'待确认',数量:2});
    const values=[
      ['达人昵称','主页链接','提报平台','达人id','提报项目','提报年月','提报价格（裸价）','仅原表'],
      ['待核实现有行','','小红书','unknown','来源项目','2026-01','3','仅飞书原表'],
    ];
    env.db.prepare('UPDATE feishu_source SET url=?').run('https://team.feishu.cn/sheets/synthetic?sheet=sub');
    applyFeishuWorkbook(env.db,0,{spreadsheetToken:'synthetic',title:'合成测试',revision:'1',
      sheets:[{sheetId:'sub',title:'提报达人库',rows:values,index:0,hidden:false,revision:'1',rowCount:2,columnCount:8}]});
    // These complementary hidden-field conditions intentionally exercise the general query compiler.
    const baseline=read({match:'any',filters:[{field:'sourceNote',op:'empty'},{field:'sourceNote',op:'not_empty'}]});
    expect(baseline.total).toBe(3);
    expect(baseline.items.at(-1)?.values).toMatchObject({identityStatus:'身份待核实',projectName:'来源项目'});
    expect(baseline.columns).toEqual(expect.arrayContaining([
      expect.objectContaining({key:'original:混合',type:'text'}),
      expect.objectContaining({key:'original:数量',type:'number'}),
      expect.objectContaining({key:'original:其他',type:'text'}),
    ]));
    for(const [i,expected] of baseline.items.entries()) {
      const page=read({page:i+1,pageSize:1});
      expect(page.items).toEqual([expected]);
      expect(page.columns).toEqual(baseline.columns);
    }
    const filtered=read({...lowPriceFirst,filters:[{field:'price',op:'gt',value:'999'}]});
    expect(filtered).toMatchObject({items:[],total:0,totalBeforeFilter:3});
    expect(filtered.columns).toEqual(baseline.columns);
    expect(read({page:99,pageSize:1}).columns).toEqual(baseline.columns);
  });
});
