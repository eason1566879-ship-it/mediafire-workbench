import {renderToStaticMarkup} from 'react-dom/server';
import {afterEach,describe,expect,it,vi} from 'vitest';
import type {TagVersion,TagActivitySummary} from '../../../../server/src/domain/tagging-contracts';
import {TagActivityRemarks,TagVersionEvidence,tagCellText,accountHistory,currentStyleVersion} from './tag-history';

const note={id:'one',url:'https://www.xiaohongshu.com/explore/one',title:'样本标题',text:'示例正文',publishedAt:'2026-09-01',mediaType:'text_image' as const,tags:['风格'],reason:'示例依据',quote:'示例'};
const version:TagVersion={id:'v',creatorId:'c',accountId:'a',runId:'r',tags:['风格'],createdAt:'2026-11-27T09:00:00Z',windowStart:'2026-10-29',windowEnd:'2026-11-27',scope:'sample',activity:'unknown',coverage:'主页抽样',notes:[note,{...note,id:'two',url:'https://www.xiaohongshu.com/explore/two',publishedAt:''}]};
afterEach(()=>vi.useRealTimers());
describe('打标历史的活跃备注和风格依据',()=>{
 it('仅给已保存本期字典版本的记录标注蒲公英字典，旧标签保留原样',()=>{
  for(const taxonomyVersion of [undefined,'other-version','pgy-2026-11']){
   const html=renderToStaticMarkup(<TagVersionEvidence version={{...version,taxonomyVersion,tags:['探店']}} latest/>);
   expect(html).toContain('探店');
   expect(html.includes('蒲公英标签字典（2026-11）')).toBe(taxonomyVersion==='pgy-2026-11');
  }
 });
 it('distinguishes unknown dates and old samples from recent evidence',()=>{
  const html=renderToStaticMarkup(<TagVersionEvidence version={version} latest/>);
  expect(html).toContain('依据为主页样本');
  expect(html).toContain('2026-09-01 · 本次日期范围外');
  expect(html).toContain('发布日期待核实');
  expect(html).not.toContain('依据为近期笔记');
  expect(html.match(/打开原笔记/g)).toHaveLength(2);
 });
 it('keeps legacy date-window versions readable without fabricating an activity outcome',()=>{
  const html=renderToStaticMarkup(<TagVersionEvidence version={{...version,scope:undefined,activity:undefined,notes:[{...note,publishedAt:'2026-11-13'}]}} latest={false}/>);
  expect(html).toContain('依据为近期笔记');
  expect(html).toContain('2026-11-13');
  expect(html).not.toContain('有公开发布');
 });
 it('keeps account-scoped style versions and publication checks separate, while the creator history still includes all accounts',()=>{
  const versions=[version,{...version,id:'v2',accountId:'b'}];
  const remarks=[{accountId:'a',activity:'recent'},{accountId:'b',activity:'unknown'}];
  expect(accountHistory(versions,'b')).toEqual([versions[1]]);
  expect(accountHistory(remarks,'b')).toEqual([remarks[1]]);
  expect(accountHistory(versions,'other')).toEqual([]);
  expect(accountHistory(versions)).toBe(versions);
 });
 it('marks only the first historical version matching the active account, current styles and update time',()=>{
  const changed={...version,id:'inactive',createdAt:'2026-11-28T10:00:00Z'};
  const other={...version,id:'other',accountId:'b'};
  const duplicate={...version,id:'second'};
  const versions=[changed,other,version,duplicate];
  expect(currentStyleVersion(versions,version.tags,version.createdAt,'a')).toBe(version.id);
  expect(currentStyleVersion(versions,['新标签'],version.createdAt,'a')).toBeUndefined();
  expect(currentStyleVersion(versions,[],version.createdAt,'a')).toBeUndefined();
  expect(currentStyleVersion(versions,version.tags,null,'a')).toBeUndefined();
  expect(currentStyleVersion(versions,version.tags,changed.createdAt,'b')).toBeUndefined();
  expect(currentStyleVersion(versions,version.tags,version.createdAt)).toBeUndefined();
  expect(currentStyleVersion([changed,version],version.tags,version.createdAt)).toBe(version.id);
 });
 it('shows each account separately and omits the section when there have been no remarks',()=>{
  vi.useFakeTimers();vi.setSystemTime(new Date(version.createdAt));
  const base:TagActivitySummary={accountId:'a',accountName:'示例甲',activity:'no_recent',scope:'recent',windowStart:version.windowStart,windowEnd:version.windowEnd,checkedAt:version.createdAt};
  const rows:TagActivitySummary[]=[base,{...base,accountId:'b',accountName:'示例乙',activity:'sample_no_recent',scope:'sample'},{...base,accountId:'c',accountName:'示例丙',activity:'recent'}];
  const html=renderToStaticMarkup(<TagActivityRemarks rows={rows}/>);
  expect(html).toContain('近30天无发布');
  expect(html).toContain('本次抽样未见近30天发布');
  expect(html).toContain('近30天有公开发布');
  expect(html).toContain('2026-10-29 至 2026-11-27');
  expect(renderToStaticMarkup(<TagActivityRemarks rows={[]}/>)).toBe('');
 });
 it('combines the verified publication check with existing style tags and labels the actual historical cutoff after Beijing midnight',()=>{
  vi.useFakeTimers();vi.setSystemTime(new Date('2026-11-27T15:59:59Z'));
  const check:TagActivitySummary={accountId:'a',accountName:'示例',activity:'no_recent',scope:'recent',windowStart:version.windowStart,windowEnd:version.windowEnd,checkedAt:version.createdAt};
  expect(tagCellText(['探店'],check)).toEqual({label:'近30天无发布',detail:'风格 · 探店'});
  expect(tagCellText([],check)).toEqual({label:'近30天无发布',detail:'近期可用 0 篇'});
  vi.setSystemTime(new Date('2026-11-27T16:00:01Z'));
  expect(tagCellText(['探店'],check).label).toBe('截至 2026-11-27 的30天无发布');
  expect(tagCellText(['探店'],{...check,activity:'unknown'})).toEqual({label:'探店',detail:'发布日期待核实'});
  expect(tagCellText([],{...check,activity:'unknown'}).label).toBe('发布日期待核实');
  expect(tagCellText([],{...check,activity:'unknown',checkedPublishedAt:'2026-10-20'}).label).toBe('近期发布情况待核实');
  expect(tagCellText(['探店'],{...check,activity:'unknown',checkedPublishedAt:'2026-10-20'})).toEqual({label:'探店',detail:'近期发布情况待核实'});
  expect(tagCellText([],{...check,activity:'sample_no_recent',scope:'sample'}).label).toContain('本次抽样');
  expect(tagCellText([],{...check,scope:'sample'}).label).not.toContain('无发布');
  expect(tagCellText([],null).label).toBe('未打标');
 });
});
