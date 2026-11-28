import {afterEach,beforeEach,describe,expect,it} from 'vitest';
import {freshTestDb} from './helpers.js';
import {applyFeishuSnapshot} from '../src/services/feishu-sync.js';
import {identityResource,saveResource} from '../src/services/rd1-identity.js';
import {ErrorCode} from '../src/domain/errors.js';
import {createProject} from '../src/services/project-service.js';
import {addToProject} from '../src/services/opportunity-service.js';

describe('飞书工作表镜像',()=>{
 let fixture:ReturnType<typeof freshTestDb>;
 const source='https://example.feishu.cn/sheets/test?sheet=one';
 const profile=(id:string)=>`https://www.xiaohongshu.com/user/profile/${id}`;
 beforeEach(()=>{
  fixture=freshTestDb();
  fixture.db.prepare('UPDATE feishu_source SET url=? WHERE id=1').run(source);
 });
 afterEach(()=>fixture.cleanup());
 const generation=()=>fixture.db.prepare('SELECT generation FROM feishu_source WHERE id=1').pluck().get() as number;
 const sync=(rows:string[][],gen=generation(),allowEmpty=false)=>applyFeishuSnapshot(fixture.db,gen,{title:'合成表',revision:'r',rows},{allowEmpty});
 const mirror=()=>fixture.db.prepare('SELECT row_no,row_key,values_json,creator_id FROM feishu_rows ORDER BY row_no').all() as {row_no:number;row_key:string;values_json:string;creator_id:string|null}[];
 const creatorCount=()=>fixture.db.prepare('SELECT count(*) FROM creators').pluck().get() as number;

 it('mirrors all named columns and raw text, using sheet row numbers and an explicit non-first header',()=>{
  fixture.db.prepare("UPDATE feishu_source SET header_row=2,name_column='代号',profile_column='主站'").run();
  const head=[' 代号 ','主站','金额（元）','自定义列'];
  const cells=[' 样例 ',profile('stableA'),'0003.40',' =1+2 '];
  expect(sync([['表的说明'],head,cells,[],['未关联','','0']])).toMatchObject({added:2,updated:0,removed:0,total:2});
  expect(mirror().map(r=>[r.row_no,JSON.parse(r.values_json)])).toEqual([[3,cells],[5,['未关联','','0','']]]);
  expect(creatorCount()).toBe(1);
  expect(mirror()[1].creator_id).toBeNull();
  expect(JSON.parse(fixture.db.prepare('SELECT headers_json FROM feishu_source').pluck().get() as string)).toEqual(head);
  expect(sync([['换一个说明'],head,cells,[],['未关联','','0']])).toMatchObject({added:0,updated:0,removed:0,unchanged:2});
 });
 it('uses the strong profile match and leaves the existing resource untouched when the external name or fields change',()=>{
  const existing=saveResource(fixture.db,{displayName:'原档案',tags:['人工'],accounts:[{platform:'xiaohongshu',namespace:'user_id',platformUserId:'cr1'}],idempotencyKey:'existing'});
  const head=['达人昵称','主页链接','来源字段'];
  sync([head,['别名',profile('cr1'),'旧']]);
  const original=mirror()[0];
  expect(original.creator_id).toBe(existing.id);
  expect(sync([head,['又一个别名',profile('cr1')+'?xsec_token=example','新']])).toMatchObject({updated:1,added:0,removed:0});
  expect(mirror()[0].row_key).toBe(original.row_key);
  expect(identityResource(fixture.db,existing.id)).toEqual(existing);
 });
 it('uses confirmed two-level headers, disambiguates repeated children by column and retains every source row number',()=>{
  const merges=[
    {startRow:0,endRow:1,startColumn:0,endColumn:0},{startRow:0,endRow:1,startColumn:1,endColumn:1},
    {startRow:0,endRow:0,startColumn:2,endColumn:5}
  ];
  const rows=[['昵称','主页','案例'],['','','第一组','链接','第二组','链接'],['样例',profile('merged'),'案例一','一','',''],
    [],['样例',profile('merged'),'','','案例二','二']];
  const snapshot={title:'合成表',revision:'8',merges,rows};
  expect(applyFeishuSnapshot(fixture.db,generation(),snapshot)).toMatchObject({added:2,total:2});
  const headers=JSON.parse(fixture.db.prepare('SELECT headers_json FROM feishu_source').pluck().get() as string);
  expect(headers).toEqual(['昵称','主页','案例 / 第一组','案例 / 链接（D列）','案例 / 第二组','案例 / 链接（F列）']);
  expect(mirror().map(r=>[r.row_no,JSON.parse(r.values_json)])).toEqual([[3,rows[2]],[5,rows[4]]]);
  expect(creatorCount()).toBe(1);
  expect(applyFeishuSnapshot(fixture.db,generation(),snapshot)).toMatchObject({added:0,updated:0,unchanged:2});
 });
 it('requires matching header ranges, preserves the last mirror on ambiguity, and leaves ordinary first data rows alone',()=>{
  sync([['昵称','主页'],['样例',profile('fixture')]]);
  const before=mirror(),gen=generation();
  const rows=[['昵称','案例'],['','子列一','子列二'],['达人','数值一','数值二']];
  const parent={startRow:0,endRow:0,startColumn:1,endColumn:2};
  const vertical={startRow:0,endRow:1,startColumn:0,endColumn:0};
  const tryMerged=(data:string[][],merges:typeof parent[])=>applyFeishuSnapshot(fixture.db,gen,{title:'测试',revision:'9',rows:data,merges});
  expect(()=>tryMerged(rows,[parent])).toThrow(/合并表头/);
  expect(()=>tryMerged([rows[0],['业务内容','子列一','子列二'],rows[2]],[vertical,parent])).toThrow(/合并表头/);
  expect(()=>tryMerged([rows[0],['','子列一',''],rows[2]],[vertical,parent])).toThrow(/合并表头/);
  expect(()=>tryMerged(rows,[vertical,parent,parent])).toThrow(/合并表头/);
  expect(()=>tryMerged([rows[0],rows[1],[...rows[2],'无表头的数据']],[vertical,parent])).toThrow(/无表头/);
  expect(mirror()).toEqual(before);expect(generation()).toBe(gen);
  fixture.db.prepare('UPDATE feishu_source SET header_row=2').run();
  expect(()=>tryMerged(rows,[vertical,parent])).toThrow(/表头起始行/);
  fixture.db.prepare('UPDATE feishu_source SET header_row=1').run();
  expect(sync([['昵称','主页'],['第一条数据',profile('normal')]])).toMatchObject({total:1});
  expect(mirror()[0].row_no).toBe(2);
 });
 it('preserves titled hyperlinks, matching only a single complete profile URL in the mapped column',()=>{
  fixture.db.prepare("UPDATE feishu_source SET profile_column='档案入口'").run();
  const existing=saveResource(fixture.db,{displayName:'已有资料',accounts:[{platform:'xiaohongshu',namespace:'user_id',platformUserId:'safe'}],idempotencyKey:'titled-link'});
  const h=['昵称','档案入口','主页','备注'],url=profile('safe'),linked='查看小红书（'+url+'）';
  const other=profile('other'),mixed='主页一（'+url+'）主页二（'+other+'）';
  const body=[['别名',linked,'',other],['只在备注','','',linked],['其他列','',linked,''],
    ['多链接',mixed,'',''],['普通文字','参考 '+url+' 后再确认','',''],['不识别的站点','个人主页（https://example.com/safe）','','']];
  sync([h,...body]);
  const previous=mirror();
  expect(previous.map(r=>r.creator_id)).toEqual([existing.id,null,null,null,null,null]);
  expect(previous.map(r=>JSON.parse(r.values_json))).toEqual(body);
  body[0][1]='新的标题（'+url+'）';
  expect(sync([h,...body])).toMatchObject({updated:1,unchanged:5,added:0,removed:0});
  expect(mirror()[0].row_key).toBe(previous[0].row_key);
  expect(creatorCount()).toBe(1);
  expect(identityResource(fixture.db,existing.id)).toEqual(existing);
 });
 it('retains unsupported links, duplicate-name identities and ambiguous headings without guessing',()=>{
  const head=['达人昵称','主页','备注'];
  const input=[head,['同名',profile('a'),'1'],['同名',profile('b'),'2'],['未知','https://xhslink.com/short','3'],['未知2','无链接','4']];
  expect(sync(input)).toMatchObject({total:4});
  expect(creatorCount()).toBe(0);
  expect(mirror().every(r=>r.creator_id===null)).toBe(true);
  sync([['达人昵称','博主昵称','主页'],['人一','人二',profile('one')]]);
  expect(creatorCount()).toBe(0);
 });
 it('preserves duplicate rows, saves new row numbers, and counts position-only changes as unchanged',()=>{
  const h=['条目','说明'],a=['A|B','C'],b=['A','B|C'];
  sync([h,a,a,b]);
  const first=mirror();
  expect(new Set(first.map(r=>r.row_key)).size).toBe(3);
  expect(sync([h,b,a,a])).toMatchObject({added:0,removed:0,updated:0,unchanged:3});
  expect(mirror().map(r=>r.row_key)).toEqual([first[2].row_key,first[1].row_key,first[0].row_key]);
  expect(sync([h,b,a])).toMatchObject({removed:1,updated:0,unchanged:2});
  expect(creatorCount()).toBe(0);
 });
 it('deleting the first item moves every remaining item without reporting content edits',()=>{
  const h=['项目'],body=Array.from({length:200},(_,i)=>[String(i)]);
  sync([h,...body]);const before=mirror();
  expect(sync([h,...body.slice(1)])).toMatchObject({added:0,updated:0,removed:1,unchanged:199});
  expect(mirror()).toEqual(before.slice(1).map(row=>({...row,row_no:row.row_no-1})));
 });
 it('edits and moves an unlinked row with a unique explicit record ID, preserving numeric-looking text',()=>{
  const h=['记录 ID','昵称','备注'];
  const existing=saveResource(fixture.db,{displayName:'已有档案',accounts:[{platform:'xiaohongshu',namespace:'user_id',platformUserId:'001'}],idempotencyKey:'elsewhere'});
  sync([h,['001',existing.displayName,'原值'],['1','另一个名字','不改']]);
  const before=mirror();
  expect(sync([h,['1','另一个名字','不改'],['001','改名','新值']])).toMatchObject({added:0,updated:1,removed:0,unchanged:1});
  expect(mirror().map(r=>r.row_key)).toEqual([before[1].row_key,before[0].row_key]);
  expect(mirror().every(r=>r.creator_id===null)).toBe(true);
  expect(creatorCount()).toBe(1);
 });
 it('keeps exact rows when a record ID becomes duplicated or unique; ambiguous edits are additions and removals',()=>{
  const h=['记录编号','内容'];
  sync([h,['r1','原有']]);
  const original=mirror()[0].row_key;
  expect(sync([h,['r1','新增'],['r1','原有']])).toMatchObject({added:1,updated:0,removed:0,unchanged:1});
  expect(mirror()[1].row_key).toBe(original);
  expect(sync([h,['r1','修改'],['r1','原有']])).toMatchObject({added:1,updated:0,removed:1,unchanged:1});
  expect(sync([h,['r1','原有']])).toMatchObject({added:0,updated:0,removed:1,unchanged:1});
  expect(sync([h,['r1','恢复唯一后修改']])).toMatchObject({added:0,updated:1,removed:0,unchanged:0});
  expect(mirror()[0].row_key).toBe(original);
 });
 it.each([['账号ID','值'],['记录编号','record_id'],['记录号','值']])('ignores account ID, ambiguous record columns and missing record values (%s, %s)',(colA,colB)=>{
  const h=[colA,colB],key=colA==='记录号'?'':'same';
  sync([h,[key,'old']]);
  expect(sync([h,[key,'new']])).toMatchObject({added:1,updated:0,removed:1,unchanged:0});
  expect(mirror()[0].creator_id).toBeNull();
 });
 it('keeps multiple lines for one account and matches unchanged duplicates before changed lines',()=>{
  const h=['达人昵称','个人主页','交付内容'],a=['样例',profile('multi'),'图文'],b=['样例',profile('multi'),'视频'];
  sync([h,a,b]);
  const previous=mirror();
  expect(previous[0].creator_id).toBe(previous[1].creator_id);
  expect(creatorCount()).toBe(1);
  expect(sync([h,b,['样例',profile('multi'),'直播']])).toMatchObject({updated:1,added:0,removed:0,unchanged:1});
  expect(mirror().map(r=>r.row_key)).toEqual([previous[1].row_key,previous[0].row_key]);
 });
 it('requires explicit empty confirmation, and deleting a source row keeps the durable creator',()=>{
  const h=['昵称','主页'];
  sync([h,['样例',profile('empty')]]);
  const gen=generation(),stored=mirror();
  expect(()=>sync([h])).toThrowError(expect.objectContaining({code:ErrorCode.FEISHU_EMPTY_REQUIRES_CONFIRMATION}));
  expect(generation()).toBe(gen);
  expect(mirror()).toEqual(stored);
  const project=createProject(fixture.db,{name:'示例项目'});
  addToProject(fixture.db,{projectId:project.id,creatorIds:[stored[0].creator_id!]});
  const cooperation=fixture.db.prepare('SELECT id,opportunity_id,title,version FROM cooperations').all();
  expect(sync([h],gen,true)).toMatchObject({removed:1,total:0});
  expect(creatorCount()).toBe(1);
  expect(fixture.db.prepare('SELECT id,opportunity_id,title,version FROM cooperations').all()).toEqual(cooperation);
 });
 it('validates duplicates, unmapped live columns, stale configured headers and stale generations atomically',()=>{
  const h=['昵称','主页'],raw=[h,['样例',profile('stale')]];
  sync(raw);const before=mirror(),gen=generation();
  for(const invalid of [[['昵称','昵称']], [h,['名','','无对应表头']], [[]]])expect(()=>sync(invalid)).toThrow();
  expect(()=>sync(raw,gen-1)).toThrow();
  fixture.db.prepare("UPDATE feishu_source SET name_column='缺失'").run();
  expect(()=>sync(raw)).toThrow();
  expect(generation()).toBe(gen);expect(mirror()).toEqual(before);
 });
 it('treats a new source independently, rejecting an empty result before any replacement',()=>{
  const h=['任务'],body=[h,['A']];
  sync(body);const prev=mirror();
  fixture.db.prepare('UPDATE feishu_source SET url=?,generation=generation+1').run(source+'-other');
  expect(()=>sync(body,generation()-1)).toThrow();
  expect(()=>sync([h])).toThrowError(expect.objectContaining({code:ErrorCode.FEISHU_EMPTY_REQUIRES_CONFIRMATION}));
  expect(mirror()).toEqual(prev);
  expect(sync(body)).toMatchObject({added:1,removed:0,unchanged:0});
  expect(mirror()[0].row_key).not.toBe(prev[0].row_key);
 });
 it('rolls back a failed mirror write together with all creator and receipt writes',()=>{
  const h=['昵称','主页'];
  sync([h,['初始',profile('first')]]);
  const count=creatorCount(),before=mirror(),gen=generation();
  const receipts=()=>fixture.db.prepare('SELECT count(*) FROM rd1_receipts').pluck().get();
  const commands=receipts();
  fixture.db.exec("CREATE TEMP TRIGGER fixture_fail BEFORE INSERT ON feishu_rows WHEN new.row_no=3 BEGIN SELECT RAISE(ABORT,'fixture fault'); END;");
  expect(()=>sync([h,['第二',profile('second')],['第三',profile('third')]])).toThrow('fixture fault');
  expect(creatorCount()).toBe(count);expect(receipts()).toBe(commands);
  expect(generation()).toBe(gen);expect(mirror()).toEqual(before);
 });
});
