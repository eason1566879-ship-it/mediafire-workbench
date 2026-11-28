import Database from 'better-sqlite3';
import {expect, it} from 'vitest';
import {creatorBusinessSource} from '../src/services/creator-business-source.js';

it('keeps raw business values attached to their own row and includes merged identities only', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE feishu_sheets(sheet_id TEXT, title TEXT, position INTEGER, headers_json TEXT);
      CREATE TABLE feishu_rows(row_key TEXT, sheet_id TEXT, row_no INTEGER, values_json TEXT, creator_id TEXT);
      CREATE TABLE merge_redirects(entity_type TEXT, old_id TEXT, new_id TEXT);
      INSERT INTO merge_redirects VALUES('creator','previous','current');
    `);
    const headers = ['合作项目\n（同钉钉立项名）','合作价格（裸价）','达人微信号/供应商','合作年月'];
    db.prepare('INSERT INTO feishu_sheets VALUES(?,?,0,?)').run('a','合作达人库', JSON.stringify(headers));
    const insert = db.prepare("INSERT INTO feishu_rows VALUES(?,'a',?,?,?)");
    insert.run('pending',1,JSON.stringify(['未核实','900','待核实','']),null);
    insert.run('other',2,JSON.stringify(['同名达人项目','900','其他来源','']),'other');
    for (let i=0; i<5; i++) {
      insert.run('row'+i,i+3,JSON.stringify(['项目'+i,String(i*100),'来源'+i,'2026-03']), i===0?'previous':'current');
    }
    const preview = creatorBusinessSource(db,'current');
    expect(preview.map(row=>row.project)).toEqual(['项目0','项目1','项目2']);
    expect(preview[0]).toMatchObject({sheetTitle:'合作达人库',period:'2026-03',rowNo:3,fields:[
      {name:'合作价格（裸价）',value:'0'},{name:'达人微信号/供应商',value:'来源0'},
    ]});
    expect(creatorBusinessSource(db,'missing')).toEqual([]);
  } finally {
    db.close();
  }
});
