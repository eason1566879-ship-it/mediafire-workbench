import {describe,expect,it,vi} from 'vitest';
import {runInNewContext} from 'node:vm';
import {browserProtocolFailure,closeTagBrowser,collectVisibleRecentNotes,createBrowserReadQueue,getTrustedReadDiagnostics,parsePublishedDate,parseVisibleNote,readStableDocument,validatedNoteId,validateXhsLink,visibleXhsSnapshotExpression,waitForVisibleVisit,type VisiblePageReader,type VisibleXhsPage} from '../src/services/xhs-browser.js';

const readWithSampleConsent=(url:string,start:string,end:string,reader:VisiblePageReader,now:Date)=>
 collectVisibleRecentNotes(url,start,end,reader,now,{signal:new AbortController().signal,beforeDetail:async()=>{},allowSample:true});

const profile='https://www.xiaohongshu.com/user/profile/person1';
const start='2026-10-01',end='2026-10-30';
const clock=new Date('2026-10-30T03:00:00Z');
function detail(id='note1',changes:Partial<NonNullable<VisibleXhsPage['note']>>={}):VisibleXhsPage{return {
 url:`https://www.xiaohongshu.com/explore/${id}?xsec_token=synthetic`,blocked:null,noteLinks:[],
 note:{title:'训练记录',text:'今天分享我的力量训练计划和运动后的饮食安排。',dateText:'2026-10-20 上海',authorUrl:profile,mediaType:'text_image',...changes},
};}
describe('XHS visible evidence boundary',()=>{
 it('accepts only exact HTTPS profile/note URLs and preserves note access query',()=>{
  expect(validateXhsLink('/explore/note1?xsec_token=test&xsec_source=pc_user','note',profile)).toBe('https://www.xiaohongshu.com/explore/note1?xsec_token=test&xsec_source=pc_user');
  for(const url of ['http://www.xiaohongshu.com/explore/x','https://www.xiaohongshu.com.evil.test/explore/x','https://evil@www.xiaohongshu.com/explore/x','https://www.xiaohongshu.com:444/explore/x','https://www.xiaohongshu.com/user/profile/p','javascript:alert(1)'])expect(()=>validateXhsLink(url,'note')).toThrow();
 });
 it('resolves dates in Shanghai and refuses unknown/invalid/edited dates',()=>{
  expect(parsePublishedDate('昨天 广东',clock)).toBe('2026-10-29');
  expect(parsePublishedDate('2026年10月2日',clock)).toBe('2026-10-02');
  expect(parsePublishedDate('发布于 2026-10-20 上海',clock)).toBe('2026-10-20');
  expect(parsePublishedDate('12-31 北京',new Date('2026-01-02T00:00:00Z'))).toBe('2025-12-31');
  expect(parsePublishedDate('1小时前',new Date('2026-10-29T16:30:00Z'))).toBe('2026-10-29');
  expect(parsePublishedDate('发布日期：2026-10-30',clock)).toBe('2026-10-30');
  expect(parsePublishedDate('发布时间：2026-10-29T16:20:00Z',clock)).toBe('2026-10-30');
  expect(parsePublishedDate('2026-10-30T00:20:00+08:00',clock)).toBe('2026-10-30');
  for(const value of ['2026-10-30T00:20:00','2026-02-30T00:20:00Z','2026-10-29T24:30:00Z','2026-10-29T23:10:00+08:65',
   '编辑于 2026-10-30T00:20:00+08:00'])expect(parsePublishedDate(value,clock)).toBeNull();
  for(const text of ['2026-02-30','编辑于 10-20','置顶','刚刚编辑','2027-01-01'])expect(parsePublishedDate(text,clock)).toBeNull();
 });
 it('requires matching exact author, visible body, and in-window publication date',()=>{
  const valid=parseVisibleNote(detail(),profile,start,end,clock);expect(valid?.id).toBe('note1');expect(valid?.text).toContain('力量训练');
  for(const change of [{authorUrl:'https://www.xiaohongshu.com/user/profile/person2'},{authorUrl:''},{dateText:'2026-09-30'},{dateText:'未知日期'},{text:''},{text:'训练记录'}])expect(parseVisibleNote(detail('note1',change),profile,start,end,clock)).toBeNull();
  expect(parseVisibleNote(detail('v',{mediaType:'video'}),profile,start,end,clock)?.mediaType).toBe('video');
 });
 it('collects only verified individual posts, deduplicates link variants, and never claims full video coverage',async()=>{
  const home:VisibleXhsPage={url:profile,blocked:null,note:null,noteLinks:['/explore/one?xsec_token=a','/discovery/item/one?xsec_token=b','/explore/two','/explore/wrong','/explore/old']};
  const visited:string[]=[];
  const result=await readWithSampleConsent(profile,start,end,{
   async visit(url){visited.push(url);if(url===profile)return home;const id=new URL(url).pathname.split('/').pop();return detail(id,id==='wrong'?{authorUrl:profile+'other'}:id==='old'?{dateText:'2026-09-01'}:id==='two'?{mediaType:'video'}:{});},
   async scroll(){return home;},
  },clock);
  expect(result.notes.map(n=>n.id)).toEqual(['one','two','old']);expect(result.scope).toBe('sample');expect(visited.filter(x=>x.includes('/one'))).toHaveLength(1);
  expect(result.complete).toBe(false);expect(result.coverage).toContain('未观看视频');expect(result.coverage).toContain('3 篇非置顶笔记样本');
 });
 it('stops immediately at login or verification instead of continuing to scrape or returning partial success',async()=>{
  let visits=0;await expect(readWithSampleConsent(profile,start,end,{async visit(){visits++;return {...detail(),blocked:'verification'};},async scroll(){throw new Error('must not scroll');}},clock)).rejects.toThrow(/验证/);expect(visits).toBe(1);
 });
 it('does not turn earlier good notes into success when a later note requires verification',async()=>{
  const home:VisibleXhsPage={url:profile,blocked:null,note:null,noteLinks:['/explore/one','/explore/two']};let visits=0;
  const error=await readWithSampleConsent(profile,start,end,{async visit(url){visits++;return url===profile?home:url.endsWith('/one')?detail('one'):{...detail('two'),blocked:'login'};},async scroll(){return home;}},clock).catch(e=>e);
  expect(getTrustedReadDiagnostics(error)).toMatchObject({message:expect.stringContaining('登录'),verifiedCount:1});
  expect(visits).toBe(3);
 });
 it('limits account work and rejects navigation to a different profile',async()=>{
  const home:VisibleXhsPage={url:profile,blocked:null,note:null,noteLinks:Array.from({length:100},(_,i)=>`/explore/n${i}`)};let visits=0;
  home.postedFeed={newest:true,end:false,cards:home.noteLinks.map(url=>({url,pinned:false,dateText:''}))};
  const result=await readWithSampleConsent(profile,start,end,{async visit(url){visits++;return url===profile?home:detail(new URL(url).pathname.split('/').pop());},async scroll(){throw new Error('cap already reached');}},clock);
  expect(result.notes).toHaveLength(80);expect(visits).toBe(81);expect(result.complete).toBe(false);
  await expect(readWithSampleConsent(profile,start,end,{async visit(){return {...home,url:profile+'other'};},async scroll(){return home;}},clock)).rejects.toThrow(/主页未正常打开/);
 });
 it('does not call a browser for invalid profile/window and fails clearly for zero usable notes',async()=>{
  const empty:VisibleXhsPage={url:profile,blocked:null,note:null,noteLinks:[]};let calls=0;const driver={async visit(){calls++;return empty;},async scroll(){return empty;}};
  await expect(readWithSampleConsent('http://localhost',start,end,driver,clock)).rejects.toThrow();
  await expect(readWithSampleConsent(profile,'2026-02-30',end,driver,clock)).rejects.toThrow();expect(calls).toBe(0);
  await expect(readWithSampleConsent(profile,'2026-09-30',end,driver,clock)).rejects.toThrow();expect(calls).toBe(0);
  await expect(readWithSampleConsent(profile,start,end,driver,clock)).rejects.toThrow(/没有读到/);
 });

 it('waits for hydrated detail text, date and byline rather than accepting the visible shell or background list',async()=>{
  const ready=detail(),empty={...ready,note:null,noteLinks:['/explore/other']};
  const frames=[empty,detail('note1',{text:'',dateText:'',authorUrl:''}),detail('note1',{dateText:''}),ready];
  const poll=vi.fn(async()=>frames.shift()!);
  expect(await waitForVisibleVisit(ready.url,poll)).toBe(ready);
  expect(poll).toHaveBeenCalledTimes(4);
  const blocked={...empty,blocked:'login' as const};
  expect(await waitForVisibleVisit(ready.url,async()=>blocked)).toBe(blocked);
 });

 it('observes late publication fields on the same profile and stops immediately on a platform gate',async()=>{
  const url=profile+'/only';
  const home=(dateText:string):VisibleXhsPage=>({url:profile,note:null,blocked:null,noteLinks:[url],
   postedFeed:{newest:false,end:false,cards:[{url,pinned:false,dateText}]}});
  const pending=home('发布时间'),ready=home('2020-10-30'),frames=[pending,ready];
  const read=vi.fn(async()=>frames.shift()!);expect(await waitForVisibleVisit(profile,read)).toBe(ready);expect(read).toHaveBeenCalledTimes(2);
  const absent=vi.fn(async()=>pending);expect(await waitForVisibleVisit(profile,absent)).toBe(pending);expect(absent).toHaveBeenCalledTimes(3);
  const blocked={...pending,blocked:'verification' as const},withGate=[pending,blocked];
  expect(await waitForVisibleVisit(profile,async()=>withGate.shift()!)).toBe(blocked);
 });

 it('requires a consistent rendered feed before trusting an empty or ended profile',async()=>{
  const empty:VisibleXhsPage={url:profile,blocked:null,note:null,noteLinks:[],postedFeed:{cards:[],empty:true,end:true,newest:false}};
  const ready:VisibleXhsPage={...empty,noteLinks:[profile+'/p'],postedFeed:{cards:[{url:profile+'/p',pinned:false,dateText:'2020-10-30'}],end:true,newest:false}};
  const frames=[empty,ready,ready];const read=vi.fn(async()=>frames.shift()!);
  expect(await waitForVisibleVisit(profile,read)).toBe(ready);expect(read).toHaveBeenCalledTimes(3);
  let seq=0;const unstable=await waitForVisibleVisit(profile,async()=>++seq%2?empty:ready);
  expect(unstable.postedFeed).toMatchObject({incomplete:true,empty:false});expect(seq).toBe(10);
 });

 it('admits profile-scoped details only for the selected profile and preserves the actual card URL',async()=>{
  const card=profile+'/postA?ref=fixture',other=profile+'other/postB';
  expect(validatedNoteId(card,profile)).toBe('postA');
  expect(validatedNoteId(other,profile)).toBeNull();
  expect(validatedNoteId('https://example.com/user/profile/person1/postA',profile)).toBeNull();
  expect(validatedNoteId(profile+'/postA/extra',profile)).toBeNull();
  const home={url:profile,blocked:null,note:null,noteLinks:[other,card,profile+'/postA',profile+'/postC',profile+'/postD','/explore/postE']};
  const visited:string[]=[];
  const response=await readWithSampleConsent(profile,start,end,{
   async visit(url){visited.push(url);if(url===profile)return home;
    const id=new URL(url).pathname.split('/').pop()!;
    const visible=detail(id,{authorUrl:id==='postC'?profile+'other':''});
    return {...visible,url:id==='postD'?visible.url:url};
   },async scroll(){return home;},
  },clock);
  expect(response.notes.map(note=>[note.id,note.url])).toEqual([['postA',card]]);
  expect(visited).not.toContain(other);
  expect(response.coverage).toContain('作者不是所选账号 1 篇');
  expect(response.coverage).toContain('作者无法核实 2 篇');
  expect(getTrustedReadDiagnostics(response)?.coverage).toBe(response.coverage);
  expect(getTrustedReadDiagnostics({...response})).toBeUndefined();
  expect(parseVisibleNote({...detail('postA',{authorUrl:''}),url:card},profile,start,end,clock)).toBeNull();
 });

 it('does not trust a mismatched scoped destination, another detail ID or an unrelated author link',async()=>{
  const cards=['n1','n2','n3'].map(id=>profile+'/'+id);
  const home={url:profile,blocked:null,note:null,noteLinks:cards};
  const read=readWithSampleConsent(profile,start,end,{
   async visit(url){if(url===profile)return home;
    const i=cards.indexOf(url),p=detail('n'+(i+1),{authorUrl:i===2?'https://invalid.example/u':''});
    return {...p,url:i===0?profile+'other/n1':i===1?profile+'/n99':url};
   },async scroll(){return home;},
  },clock);
  await expect(read).rejects.toThrow(/作者不是所选账号 1 篇/);
  await expect(read).rejects.toThrow(/未打开对应的笔记详情 1 篇/);
  await expect(read).rejects.toThrow(/作者无法核实 1 篇/);
 });

 it('follows a scoped card to the same canonical note; only the visible detail byline can corroborate the author',async()=>{
  const incoming=profile+'/note1?ref=ordinary-card',landing=detail();
  function element(innerText='',href='',hidden=false,comment=false){
   return {innerText,href,getClientRects:()=>hidden?[]:[{}],closest:(selector:string)=>comment&&selector.includes('.comment-item')?{}:null};
  }
  const bylineSelector='.author-container a[href*="/user/profile/"]';
  const controls:Record<string,unknown[]>={
   '#detail-title':[element(landing.note!.title)],'#detail-desc':[element(landing.note!.text)],
   '.note-content .date':[element(landing.note!.dateText)],
   [bylineSelector]:[element('',profile+'hidden',true),element('',profile+'commenter',false,true),element('',profile),element('',profile)],
  };
  const main={...element(),querySelectorAll:(selector:string)=>controls[selector]??[],querySelector:()=>null};
  const document={body:{innerText:''},querySelectorAll:(selector:string)=>selector==='#noteContainer'?[main]:[]};
  const snapshot=()=>runInNewContext(visibleXhsSnapshotExpression,{document,location:new URL(landing.url),
   getComputedStyle:()=>({visibility:'visible',display:'block'}),URL}) as VisibleXhsPage;
  expect(snapshot().note?.authorUrl).toBe(profile);
  const home={url:profile,blocked:null,note:null,noteLinks:[incoming]};
  const read=()=>readWithSampleConsent(profile,start,end,{async visit(url){return url===profile?home:waitForVisibleVisit(url,async()=>snapshot());},async scroll(){return home;}},clock);
  expect((await read()).notes.map(n=>[n.id,n.url])).toEqual([['note1',incoming]]);
  controls[bylineSelector]=[element('',profile,false,true)];
  await expect(read()).rejects.toThrow(/作者无法核实/);
 });

 it('requires two consistent scoped renders before accepting a missing byline, and observes a later explicit byline',async()=>{
  const url=profile+'/note1',without={...detail('note1',{authorUrl:''}),url},updated={...detail('note1',{authorUrl:profile+'other'}),url};
  const frames=[without,updated];
  const poll=vi.fn(async()=>frames.shift()!);
  expect(await waitForVisibleVisit(url,poll)).toBe(updated);
  expect(poll).toHaveBeenCalledTimes(2);
  const stable=vi.fn(async()=>without);
  expect(await waitForVisibleVisit(url,stable)).toBe(without);
  expect(stable).toHaveBeenCalledTimes(2);
 });

 it('reports distinct missing stages with counts and keeps untrusted page contents out of errors',async()=>{
  const home={url:profile,blocked:null,note:null,noteLinks:['/explore/a','/explore/b','/explore/c','/explore/d']};
  const failures:Record<string,Partial<NonNullable<VisibleXhsPage['note']>>>={a:{dateText:'编辑于 10-10'},
   b:{dateText:'2026-09-30'},c:{text:'仅数个字'},d:{authorUrl:''}};
  const e=await readWithSampleConsent(profile,start,end,{
   async visit(url){if(url===profile)return home;const id=new URL(url).pathname.split('/').pop()!;return detail(id,failures[id]);},
   async scroll(){return home;},
  },clock).catch(e=>e);
  const diagnostics=getTrustedReadDiagnostics(e)!;
  for(const text of ['主页发现 4 个','发布日期无法核实 1 篇','超出所选日期范围 1 篇','正文未显示、过短或仅有标题 1 篇','作者无法核实 1 篇'])
   expect(diagnostics.coverage).toContain(text);
  expect(diagnostics.coverage).not.toMatch(/编辑于|仅数个字|https/);
  expect(getTrustedReadDiagnostics(new Error(e.message))).toBeUndefined();
 });

 it('stops discovery if scrolling leaves the selected profile',async()=>{
  const home:VisibleXhsPage={url:profile,blocked:null,note:null,noteLinks:['/explore/one'],postedFeed:{newest:true,end:false,cards:[{url:'/explore/one',pinned:false,dateText:''}]}};
  const visit=vi.fn(async(url:string)=>url===profile?home:detail('one'));
  await expect(readWithSampleConsent(profile,start,end,{visit,async scroll(){return {...home,url:profile+'other'};}},clock)).rejects.toThrow(/所选账号/);
  expect(visit).toHaveBeenCalledTimes(2);
 });
});

describe('browser read queue',()=>{
 it('re-evaluates a transiently destroyed DOM context at most twice; never retries navigation, closed targets or arbitrary errors',async()=>{
  const context=browserProtocolFailure('Runtime.evaluate',-32000,'Cannot find default execution context');
  const delay=vi.fn(async()=>{}),good=vi.fn().mockRejectedValueOnce(context).mockResolvedValue('visible');
  expect(await readStableDocument(good,delay)).toBe('visible');expect(good).toHaveBeenCalledTimes(2);
  const failing=vi.fn().mockRejectedValue(context);
  await expect(readStableDocument(failing,delay)).rejects.toBe(context);expect(failing).toHaveBeenCalledTimes(3);
  for(const error of [browserProtocolFailure('Page.navigate',-32000,'Execution context was destroyed'),
   browserProtocolFailure('Runtime.evaluate',-32000,'Target closed'),Error('Cannot find default execution context')]){
   const blocked=vi.fn().mockRejectedValue(error);await expect(readStableDocument(blocked,delay)).rejects.toBe(error);expect(blocked).toHaveBeenCalledTimes(1);
  }
 });
 it('does not discover or connect to any browser on shutdown when this server owns none',async()=>{
  const connect=vi.fn(()=>{throw Error('unexpected connection');});
  vi.stubGlobal('WebSocket',connect);
  try{await closeTagBrowser();expect(connect).not.toHaveBeenCalled();}finally{vi.unstubAllGlobals();}
 });
 it('serializes independent batches instead of failing the second account immediately',async()=>{
  const acquire=createBrowserReadQueue(3,1000);const release=await acquire();let secondStarted=false;
  const second=acquire().then(releaseNext=>{secondStarted=true;return releaseNext;});await Promise.resolve();expect(secondStarted).toBe(false);
  release();const releaseNext=await second;expect(secondStarted).toBe(true);releaseNext();
  const releaseThird=await acquire();releaseThird();releaseThird();
 });
 it('bounds waiting requests and removes timeouts without letting readers overlap',async()=>{
  vi.useFakeTimers();try{
   const acquire=createBrowserReadQueue(1,1000);const release=await acquire();const waiting=acquire();const timeout=expect(waiting).rejects.toThrow(/排队超时/);
   await expect(acquire()).rejects.toThrow(/排队/);await vi.advanceTimersByTimeAsync(1000);await timeout;
   let admitted=false;const next=acquire().then(done=>{admitted=true;return done;});await Promise.resolve();expect(admitted).toBe(false);
   release();(await next)();expect(admitted).toBe(true);
  }finally{vi.useRealTimers();}
 });
});
