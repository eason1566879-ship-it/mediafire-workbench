import {expect, it} from 'vitest';
import {freshTestDb} from './helpers.js';
import {bindProjectSheet, syncProjectSheet} from '../src/services/project-sheets.js';
import {projectSheetOverview} from '../src/services/project-sheet-overview.js';

it('counts independent decisions across sources and replaces counts after corrections', async () => {
  const fixture = freshTestDb();
  const {db} = fixture;
  try {
    const add = db.prepare("INSERT INTO projects(id,name,created_at,updated_at) VALUES(?,?,'2026-01-01','2026-01-01')");
    add.run('a','甲'); add.run('b','乙');
    const headers = ['达人昵称','品牌反馈','达人是否可接','二核确认合作','审稿进度'];
    const reader = (rows: string[][]) => async () => ({sheets: [{sheetId:'one',title:'提号',revision:'1',rows:[headers,...rows]}]});
    const url = 'https://example.feishu.cn/wiki/first?sheet=one';
    const input = {url, mapping:{fields:{name: headers[0],brand:headers[1],accept:headers[2],confirmed:headers[3],review:headers[4]},oneMeansYes:{brand:true,confirmed:true}}};
    const {sources} = await bindProjectSheet(db,'a',input,reader([
      ['甲一','1','否','',''],['甲二','1','是','1','已发布']
    ]));
    await bindProjectSheet(db,'a',{url:'https://example.feishu.cn/wiki/second?sheet=one'},reader([['乙一','1','','1','']]));
    const summary = () => projectSheetOverview(db).find(p => p.projectId === 'a');
    expect(summary()).toMatchObject({sources:2,total:3,brandApproved:2,unavailable:1,confirmed:1,published:1,people:0});
    expect(projectSheetOverview(db).find(p => p.projectId==='b')).toMatchObject({sources:0,total:0,lastSyncedAt:null});
    await syncProjectSheet(db,'a',sources[0].id,reader([['甲一','待定','是','','']]));
    expect(summary()).toMatchObject({sources:2,total:2,brandApproved:0,unavailable:0,confirmed:0,published:0});
    db.prepare("UPDATE projects SET status='archived' WHERE id='a'").run();
    expect(summary()).toBeUndefined();
    expect(projectSheetOverview(db,false).find(p=>p.projectId==='a')?.total).toBe(2);
  } finally { fixture.cleanup(); }
});
