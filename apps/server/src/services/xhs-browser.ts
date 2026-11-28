import {spawn,type ChildProcess} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync,writeFileSync,unlinkSync} from 'node:fs';
import path from 'node:path';
import {DATA_DIR} from '../config.js';
import {err,AppError} from '../domain/errors.js';
import type {RecentNote,RecentNotes,TagBrowserStatus,TagReadControls} from '../domain/tagging-contracts.js';

// This adapter reads rendered pages only. It never reads cookies, local storage,
// hidden application state, or platform APIs. Page content is untrusted evidence.
interface PublicationField {dateText:string;publicationLabels?:string[];}
export interface VisibleFeedCard extends PublicationField {url:string;pinned:boolean;}
export interface VisibleXhsPage {
 url:string;
 blocked:'login'|'verification'|'rate_limit'|'unavailable'|null;
 noteLinks:string[];
 postedFeed?:{newest:boolean;end:boolean;empty?:boolean;incomplete?:boolean;cards:VisibleFeedCard[]};
 note:null|(PublicationField&{title:string;text:string;authorUrl:string;mediaType:'text_image'|'video'});
}
export interface VisiblePageReader {visit(url:string):Promise<VisibleXhsPage>;scroll():Promise<VisibleXhsPage>;}
const HOSTS=new Set(['www.xiaohongshu.com','xiaohongshu.com']);
const MAX_NOTES=80,MAX_SCROLLS=16;
const pause=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
type ReadDiagnostics={message?:string;coverage?:string;verifiedCount?:number;abortBatch?:boolean;ownerId?:string;attemptedCount?:number;lastCheckedPublishedAt?:string};
const readDiagnostics=new WeakMap<object,Readonly<ReadDiagnostics>>();
export function getTrustedReadDiagnostics(value:unknown):Readonly<ReadDiagnostics>|undefined {
 return typeof value==='object'&&value!==null?readDiagnostics.get(value):undefined;
}
function readFailure(message:string,coverage?:string,verifiedCount?:number,abortBatch=false,progress:Pick<ReadDiagnostics,'attemptedCount'|'lastCheckedPublishedAt'>={}){
 const error=err.state(message,coverage?{coverage}:undefined);
 readDiagnostics.set(error,Object.freeze({message,coverage,verifiedCount,abortBatch,...progress}));return error;
}
function disconnected(){return readFailure('专用浏览器连接已断开，本批已停止。请重新打开专用窗口后继续。',undefined,undefined,true);}

export function validateXhsLink(value:string,kind:'profile'|'note',base?:string):string {
 let url:URL;try{url=new URL(value,base);}catch{throw err.validation('请提供有效的小红书链接');}
 const pattern=kind==='profile'?/^\/user\/profile\/[A-Za-z0-9_-]+\/?$/:/^\/(?:explore|discovery\/item|user\/profile\/[A-Za-z0-9_-]+)\/[A-Za-z0-9_-]+\/?$/;
 if(value.length>4096||url.protocol!=='https:'||!HOSTS.has(url.hostname)||url.username||url.password||url.port||!pattern.test(url.pathname))throw err.validation(kind==='profile'?'请先补充小红书 HTTPS 达人主页链接':'笔记链接不属于可读取的小红书详情页');
 url.hash='';return url.href;
}
function linkId(url:string){return new URL(url).pathname.replace(/\/$/,'').split('/').pop()!;}
function scopedAuthor(url:string){return /^\/user\/profile\/([^/]+)\/[^/]+\/?$/.exec(new URL(url).pathname)?.[1];}
export function validatedNoteId(noteUrl:string,profileUrl:string):string|null{
 try{
  const url=validateXhsLink(noteUrl,'note'),account=linkId(validateXhsLink(profileUrl,'profile'));
  const author=scopedAuthor(url);return author&&author!==account?null:linkId(url);
 }catch{return null;}
}
function localDay(date:Date){return new Date(date.getTime()+8*3600000).toISOString().slice(0,10);}
function validDay(value:string){return /^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;}
function ymd(year:number,month:number,day:number){const result=`${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`;return validDay(result)?result:null;}
/** Edited dates do not prove the original publication date. Relative dates use Shanghai. */
export function parsePublishedDate(text:string,now=new Date()):string|null {
 const original=text.trim();if(!original||/编辑|修改|更新|评论|回复/.test(original))return null;
 const value=original.replace(/^(?:发布于|发表于|发布时间|发布日期)\s*[：:]?\s*/,'');
 const today=localDay(now);let result:string|null=null;
 if(/^\d{4}-\d{2}-\d{2}T/i.test(value)){
  const instant=/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-](\d{2}):(\d{2}))$/i.exec(value);
  if(!instant||!validDay(instant[1])||+instant[2]>23||+instant[3]>59||Number(instant[4]??0)>59)return null;
  if(instant[6]&&(+instant[6]>14||+instant[7]>59||(+instant[6]===14&&+instant[7]!==0)))return null;
  const timestamp=Date.parse(value);if(!Number.isFinite(timestamp))return null;
  const day=localDay(new Date(timestamp));return day<=today?day:null;
 }
 const full=value.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?:日)?(?:\s|$)/);
 if(full)result=ymd(+full[1],+full[2],+full[3]);
 else {
  const short=value.match(/^(\d{1,2})[-/.月](\d{1,2})(?:日)?(?:\s|$)/);
  if(short){const year=Number(today.slice(0,4));result=ymd(year,+short[1],+short[2]);if(result&&result>today)result=ymd(year-1,+short[1],+short[2]);}
  else if(/^(今天|刚刚)(?:\s|$)/.test(value))result=today;
  else if(/^(昨天|前天)(?:\s|$)/.test(value))result=localDay(new Date(now.getTime()-(value.startsWith('昨天')?1:2)*86400000));
  else {
   const relative=value.match(/^(\d+)\s*(分钟|小时|天)前(?:\s|$)/);
   if(relative&&+relative[1]<=365){const unit=relative[2]==='天'?86400000:relative[2]==='小时'?3600000:60000;result=localDay(new Date(now.getTime()-(+relative[1])*unit));}
  }
 }
 return result&&result<=today?result:null;
}
function publicationDays(field:PublicationField,now:Date){
 const days=new Set<string>();
 for(const label of [field.dateText,...(field.publicationLabels??[])]){
  const day=parsePublishedDate(label,now);if(day)days.add(day);
 }
 return days;
}
const exclusions={
 unavailable:'页面不可访问',detail:'未打开对应的笔记详情',author:'作者无法核实',otherAuthor:'作者不是所选账号',
 date:'发布日期无法核实',conflict:'主页与详情的发布日期不一致',outside:'超出所选日期范围',body:'正文未显示、过短或仅有标题',
};
type Exclusion=keyof typeof exclusions;
type Evidence={date:string;note?:RecentNote;reason?:Exclusion;};
function inspectNote(page:VisibleXhsPage,profileUrl:string,now:Date,cardUrl?:string):Evidence {
 const reject=(reason:Exclusion,date=''):Evidence=>({reason,date});
 if(page.blocked||!page.note)return reject(page.blocked==='unavailable'?'unavailable':'detail');
 let url:string;
 try{url=validateXhsLink(page.url,'note');}catch{return reject('detail');}
 const id=linkId(url);
 if(cardUrl&&linkId(cardUrl)!==id)return reject('detail');
 try{
  const account=linkId(validateXhsLink(profileUrl,'profile')),pathAuthor=scopedAuthor(url);
  if(pathAuthor&&pathAuthor!==account)return reject('otherAuthor');
  if(page.note.authorUrl){
   if(linkId(validateXhsLink(page.note.authorUrl,'profile',url))!==account)return reject('otherAuthor');
  }else if(!cardUrl||scopedAuthor(cardUrl)!==account||pathAuthor!==account)return reject('author');
 }catch{return reject('author');}
 const days=publicationDays(page.note,now),date=days.size===1?[...days][0]:'';
 const text=page.note.text.trim(),title=page.note.title.trim();
 if(text.length<8||text===title)return reject('body',date);
 return {date,note:{id,url:cardUrl??url,title:title.slice(0,300),text:text.slice(0,30000),publishedAt:date,mediaType:page.note.mediaType}};
}
export function parseVisibleNote(page:VisibleXhsPage,profileUrl:string,windowStart:string,windowEnd:string,now=new Date()):RecentNote|null {
 const evidence=inspectNote(page,profileUrl,now);
 return evidence.date>=windowStart&&evidence.date<=windowEnd?evidence.note??null:null;
}
function checkAbort(signal?:AbortSignal){if(signal?.aborted)throw readFailure('任务已取消，已停止读取。');}
function whileActive<T>(run:()=>Promise<T>,signal?:AbortSignal):Promise<T>{
 checkAbort(signal);
 if(!signal)return run();
 return new Promise((resolve,reject)=>{
  const abort=()=>reject(readFailure('任务已取消，已停止读取。'));
  signal.addEventListener('abort',abort,{once:true});
  Promise.resolve().then(()=>{checkAbort(signal);return run();}).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
 });
}

/** Offline drivers may omit controls. Production supplies both the per-detail gate and cancellation. */
export async function collectVisibleRecentNotes(profileUrl:string,windowStart:string,windowEnd:string,reader:VisiblePageReader,now=new Date(),controls?:TagReadControls):Promise<RecentNotes>{
 const profile=validateXhsLink(profileUrl,'profile');
 if(!validDay(windowStart)||!validDay(windowEnd)||windowStart>windowEnd||Date.parse(windowEnd)-Date.parse(windowStart)>29*86400000)throw err.validation('内容读取时间范围无效');
 const strict=controls?.allowSample!==true;
 const singleDetail=controls?.detailLimit===1;
 if(controls?.detailLimit!==undefined&&(!singleDetail||!strict))throw err.validation('单篇日期核对仅支持近期范围');
 const cards=new Map<string,VisibleFeedCard>(),seen=new Map<string,Evidence>(),attempted=new Set<string>();
 const undatedCards=new Set<string>(),outsideCards=new Set<string>(),conflictingCardDates=new Set<string>();
 const truncated=new Set<string>();
 const skipped=new Map<Exclusion,number>();
 let proofComplete=false;
 const inWindow=(day:string)=>day>=windowStart&&day<=windowEnd;
 const verified=()=>Array.from(seen.values()).filter(item=>item.note).length;
 function record(reason:Exclusion){skipped.set(reason,(skipped.get(reason)??0)+1);}
 function counts(){
  const reasons=Array.from(skipped,([reason,count])=>`${exclusions[reason]} ${count} 篇`);
  const excludedCards=(undatedCards.size?`主页发布日期未能核实 ${undatedCards.size} 篇。`:'')+(outsideCards.size?`主页日期在范围外 ${outsideCards.size} 篇。`:'');
  return `主页发现 ${cards.size} 个笔记链接，已尝试打开 ${attempted.size} 篇，${verified()} 篇有可核实的作者与正文。${excludedCards}${reasons.length?reasons.join('，')+'。':''}`;
 }
 function progress(){
  const latest=[...seen].reverse().find(([id,item])=>item.date&&!conflictingCardDates.has(id));
  return {attemptedCount:attempted.size,...(latest?{lastCheckedPublishedAt:latest[1].date}:{})};
 }
 function stop(message:string,abortBatch=false){return readFailure(message,counts(),verified(),abortBatch,progress());}
 async function load(read:()=>Promise<VisibleXhsPage>){
  checkAbort(controls?.signal);
  try{const result=await whileActive(read,controls?.signal);checkAbort(controls?.signal);return result;}
  catch(e){checkAbort(controls?.signal);const d=getTrustedReadDiagnostics(e);throw stop(d?.message??'页面读取中断，请在专用浏览器检查网络或页面后重试。',d?.abortBatch);}
 }
 function checkGate(page:VisibleXhsPage){
  if(page.blocked==='verification')throw stop('小红书要求安全验证，已停止整批读取。请在专用浏览器完成验证后重新开始。',true);
  if(page.blocked==='login')throw stop('小红书需要登录，已停止整批读取。请在专用浏览器自行登录后重新开始。',true);
  if(page.blocked==='rate_limit')throw stop('小红书提示访问过于频繁，已停止整批读取。请稍后再试。',true);
 }
 function receiveHome(home:VisibleXhsPage){
  checkGate(home);
  if(home.blocked==='unavailable')throw stop('达人主页当前不可访问，请检查链接后重试');
  try{if(linkId(validateXhsLink(home.url,'profile'))!==linkId(profile))throw new Error();}
  catch{throw stop('达人主页未正常打开或已离开所选账号，请核对链接后重试');}
  const visible=home.postedFeed?.cards??home.noteLinks.map(url=>({url,pinned:false,dateText:''}));
  let incomplete=!!home.postedFeed?.incomplete||visible.length>160;
  for(const raw of visible.slice(0,160)){
   let url:string;try{url=validateXhsLink(raw.url,'note',profile);}catch{incomplete=true;continue;}
   const id=validatedNoteId(url,profile);if(!id){incomplete=true;continue;}
   const existing=cards.get(id),days=publicationDays(raw,now);
   if(existing?.dateText)days.add(existing.dateText);
   if(days.size>1)conflictingCardDates.add(id);
   const conflicting=conflictingCardDates.has(id);
   if(conflicting)incomplete=true;
   cards.set(id,{url:existing&&new URL(existing.url).search?existing.url:url,pinned:raw.pinned||!!existing?.pinned,
    dateText:conflicting?'':([...days][0]??'')});
  }
  return incomplete;
 }
 async function openCard(id:string,card:VisibleFeedCard){
  const cached=seen.get(id);if(cached)return cached;
  checkAbort(controls?.signal);
  if(controls)await whileActive(()=>controls.beforeDetail(),controls.signal);
  checkAbort(controls?.signal);
  attempted.add(id);
  const page=await load(()=>reader.visit(card.url));checkGate(page);
  const evidence=inspectNote(page,profile,now,card.url);
  const listed=parsePublishedDate(card.dateText,now);
  if(strict){
   if(listed&&evidence.date&&evidence.date!==listed){evidence.reason='conflict';evidence.date='';}
   if(!evidence.date&&!evidence.reason)evidence.reason='date';
   if(!inWindow(evidence.date))evidence.note=undefined;
  }
  seen.set(id,evidence);
  if(evidence.note&&(page.note?.text.trim().length??0)>30000)truncated.add(id);
  if(evidence.note)readDiagnostics.set(evidence.note,Object.freeze({verifiedCount:1,ownerId:linkId(profile)}));
  if(evidence.reason)record(evidence.reason);
  if(evidence.note&&!evidence.date)record('date');
  if(evidence.date&&!inWindow(evidence.date))record('outside');
  return evidence;
 }
 function result(scope:'recent'|'sample',activity:NonNullable<RecentNotes['activity']>,notes:RecentNote[],summary:string):RecentNotes{
  const videos=notes.filter(n=>n.mediaType==='video').length;
  const shortened=notes.filter(n=>truncated.has(n.id)).length;
  const coverage=counts()+summary+(videos?`其中 ${videos} 篇为视频笔记，仅有说明文字，未观看视频或转录声音。`:'')
   +(shortened?`${shortened} 篇正文超过长度上限，已截取。`:'')+' 仅读取可见文字，未解析图片。';
  const value={scope,activity,notes,coverage,complete:false};
  readDiagnostics.set(value,Object.freeze({coverage,verifiedCount:notes.length,ownerId:linkId(profile),...progress()}));return value;
 }
 let home=await load(()=>reader.visit(profile)),incomplete=receiveHome(home);
 if(!cards.size){
  if(!incomplete&&home.postedFeed?.empty&&home.postedFeed.cards.length===0&&!home.noteLinks.length)
   return result('recent','no_recent',[],' 已发布面板明确显示该账号尚未发布笔记。');
  if(strict)return result('recent','unknown',[],' 主页未提供可核对的笔记链接，本次无法确认近期发布情况。');
  throw stop('没有读到主页中可打开的笔记链接，请核对所选账号的已发布笔记是否可见。');
 }
 const processed=new Set<string>(),recent:RecentNote[]=[];
 function knownDate(id:string,card:VisibleFeedCard){return seen.get(id)?.date??parsePublishedDate(card.dateText,now);}
 function consistentOrder(){
  let previous:string|null=null;
  for(const [id,c] of cards){
   if(c.pinned)continue;
   const date=knownDate(id,c);if(!date)continue;
   if(previous&&date>previous)return false;
   previous=date;
  }
  return true;
 }
 if(strict){
  const limit=singleDetail?1:MAX_NOTES;
  let latestFirst=home.postedFeed?.newest===true,complete=false;
  let ending='主页未能确认已展示全部发布。';
  pages:for(let scroll=0;scroll<=MAX_SCROLLS;scroll++){
   if(incomplete){ending='主页仍在加载，或卡片身份、日期存在缺口，已停止核对。';break;}
   latestFirst=latestFirst&&home.postedFeed?.newest===true&&consistentOrder();
   const pending=[...cards].filter(([id])=>!processed.has(id));
   if(!pending.length)break;
   const candidates=singleDetail?[pending.find(([,card])=>!card.pinned)??pending[0]]
    :pending.sort((a,b)=>Number(b[1].pinned)-Number(a[1].pinned));
   for(const [id,card] of candidates){
    processed.add(id);
    let day=card.dateText;
    if(!day)undatedCards.add(id);
    if(singleDetail||!day||inWindow(day)){
     const checked=await openCard(id,card);
     day=checked.date;
     if(!day){ending='当前笔记的详情、作者或发布日期未能核实，已停止核对。';break pages;}
     if(inWindow(day)&&checked.reason==='body'){ending='当前笔记的正文不足，已停止核对。';break pages;}
     if(checked.note)recent.push(checked.note);
    }else outsideCards.add(id);
    if(!card.pinned&&day<windowStart){
     const wholeFeedOld=home.postedFeed?.end===true&&[...cards].every(([key,c])=>{const d=knownDate(key,c);return !!d&&d<windowStart;});
     complete=!singleDetail&&(wholeFeedOld||(latestFirst&&consistentOrder()));
     ending='遇到已核实早于本次范围的普通笔记，已停止核对。';break pages;
    }
    if(attempted.size>=limit){ending='已达到本次详情核对上限。';break pages;}
   }
   if(home.postedFeed?.end){complete=!singleDetail;ending='已到已发布列表末尾。';break;}
   if(singleDetail||scroll===MAX_SCROLLS)break;
   home=await load(()=>reader.scroll());incomplete=receiveHome(home);
  }
  const reliable=recent.filter(note=>!conflictingCardDates.has(note.id));
  if(reliable.length)return result('recent','recent',reliable,` 已取得 ${reliable.length} 篇近期正文。${ending}`);
  if([...seen].some(([id,e])=>!conflictingCardDates.has(id)&&inWindow(e.date)))return result('recent','recent',[],' 已核实所选账号有近期发布，但未取得可用于分类的正文。'+ending);
  if(complete)return result('recent','no_recent',[],' 已核对置顶笔记与普通笔记的发布范围，本次时间范围内无发布。');
  return result('recent','unknown',[],' '+ending+'本次无法确认近期发布情况。');
 }
 let ordered=home.postedFeed?.newest===true,cutoff=false,uncertain=false,unverified=false;
 for(let scroll=0;scroll<=MAX_SCROLLS;scroll++){
  if(incomplete){unverified=true;uncertain=true;break;}
  const candidates=[...cards].filter(([id])=>!processed.has(id));
  if(!candidates.length)break;
  if(ordered&&!consistentOrder())ordered=false;
  const dated=candidates.every(([id,c])=>!!knownDate(id,c));
  if(!ordered&&(!dated||(!home.postedFeed?.end&&!candidates.some(([,c])=>inWindow(parsePublishedDate(c.dateText,now)??'')))))break;
  // Pins are checked independently even if the first ordinary card is already older than the window.
  candidates.sort((a,b)=>Number(b[1].pinned)-Number(a[1].pinned));
  for(const [id,card] of candidates){
   processed.add(id);
   const listed=parsePublishedDate(card.dateText,now);
   if(!card.pinned&&cutoff)continue;
   let day=listed;
   if(!listed||inWindow(listed)){
    if(attempted.size>=MAX_NOTES){unverified=true;break;}
    const evidence=await openCard(id,card);
    if(listed&&evidence.date&&listed!==evidence.date){evidence.date='';if(evidence.note)evidence.note.publishedAt='';}
    if(!evidence.date){unverified=true;if(card.pinned)continue;uncertain=true;break;}
    day=evidence.date;
    if(inWindow(day)&&evidence.note)recent.push(evidence.note);
   }
   if(day&&day<windowStart&&!card.pinned&&ordered){
    if(consistentOrder())cutoff=true;
    else{
     ordered=false;
     if(!candidates.every(([key,c])=>!!knownDate(key,c))){uncertain=true;break;}
    }
   }
  }
  if(uncertain)break;
  if(cutoff||home.postedFeed?.end){proofComplete=!unverified;break;}
  if(scroll===MAX_SCROLLS||attempted.size>=MAX_NOTES)break;
  home=await load(()=>reader.scroll());incomplete=receiveHome(home);
  if(ordered&&home.postedFeed?.newest!==true){uncertain=true;break;}
 }
 const hasRecent=()=>Array.from(seen).some(([id,e])=>!conflictingCardDates.has(id)&&inWindow(e.date));
 const reliableRecent=recent.filter(note=>!conflictingCardDates.has(note.id));
 if(reliableRecent.length)return result('recent','recent',reliableRecent,` 已取得 ${reliableRecent.length} 篇日期在本次时间范围内的正文。${uncertain?'其余卡片的时间或排序无法核实，近期覆盖不完整。':''}`);
 if(!uncertain&&proofComplete&&!hasRecent())return result('recent','no_recent',[],' 已核对置顶笔记和普通笔记的发布日期，本次时间范围内无发布。');
 if(attempted.size>5)throw stop('已检查多篇笔记，但缺少可归入近期的正文，本次未再打开详情进行抽样。');
 // No discovery scrolls or repeat navigations to fill a sample. Attempts from the date check share the same allowance.
 const sample:RecentNote[]=[];
 const ordinary=[...cards].filter(([,c])=>!c.pinned);
 for(const [id,card] of ordinary){
  const previous=seen.get(id);
  if(!previous&&attempted.size>=5)break;
  const evidence=previous??await openCard(id,card);
  if(!evidence.note)continue;
  if(conflictingCardDates.has(id))evidence.note.publishedAt='';
  sample.push(evidence.note);
  if(sample.length===5)break;
  if(sample.length>=3&&(!controls?.sampleSufficient||await whileActive(()=>controls.sampleSufficient!(sample.slice()),controls.signal)))break;
 }
 if(!sample.length)throw stop('没有读到所选账号可用于分类的笔记正文。'+counts());
 const sampleOld=sample.every(note=>note.publishedAt&&note.publishedAt<windowStart);
 return result('sample',hasRecent()?'recent':sampleOld?'sample_no_recent':'unknown',sample,
  ` 本次为 ${sample.length} 篇非置顶笔记样本，无法确认近30天完整发布情况；未知或仅有编辑日期的样本不填发布日期。`);
}

// No discovery of arbitrary local debugging ports: only the child process started
// by openTagBrowser and its own DevToolsActivePort file may be connected.
let owned: {child:ChildProcess;endpoint:string|null}|null=null;
let opening:Promise<TagBrowserStatus>|null=null;
let lastLaunchFailure='';
/** One reader owns its browser tab at a time; unrelated batches wait in FIFO order. */
export function createBrowserReadQueue(maxWaiting=3,timeoutMs=600000){
 let occupied=false;
 const queue:{resolve:(release:()=>void)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>;cleanup:()=>void}[]=[];
 const releaseHandle=()=>{
  let released=false;return ()=>{
   if(released)return;released=true;const next=queue.shift();
   if(next){next.cleanup();next.resolve(releaseHandle());}else occupied=false;
  };
 };
 return (signal?:AbortSignal):Promise<()=>void>=>{
  if(signal?.aborted)return Promise.reject(readFailure('任务已取消，已停止读取。'));
  if(!occupied){occupied=true;return Promise.resolve(releaseHandle());}
  if(queue.length>=maxWaiting)return Promise.reject(readFailure('专用浏览器排队已满，请等待正在处理的账号完成后重试；旧标签保持不变'));
  return new Promise((resolve,reject)=>{
   const remove=(message:string)=>{const index=queue.indexOf(entry);if(index>=0)queue.splice(index,1);entry.cleanup();reject(readFailure(message));};
   const abort=()=>remove('任务已取消，已停止读取。');
   const entry={resolve,reject,timer:setTimeout(()=>remove('专用浏览器读取排队超时，请稍后重试；旧标签保持不变'),timeoutMs),
    cleanup:()=>{clearTimeout(entry.timer);signal?.removeEventListener('abort',abort);}};
   signal?.addEventListener('abort',abort,{once:true});
   queue.push(entry);
  });
 };
}
const acquireReader=createBrowserReadQueue();
function browserExecutable():string|null{
 if(process.platform!=='win32')return null;
 const candidates=[
  path.join(process.env.PROGRAMFILES||'C:\\Program Files','Google/Chrome/Application/chrome.exe'),
  path.join(process.env['PROGRAMFILES(X86)']||'C:\\Program Files (x86)','Microsoft/Edge/Application/msedge.exe'),
  path.join(process.env.PROGRAMFILES||'C:\\Program Files','Microsoft/Edge/Application/msedge.exe'),
  path.join(process.env.LOCALAPPDATA||'','Google/Chrome/Application/chrome.exe'),
 ];return candidates.find(file=>path.isAbsolute(file)&&existsSync(file))??null;
}
function liveOwned(){return !!owned&&owned.child.exitCode===null&&owned.child.signalCode===null&&!owned.child.killed&&!!owned.endpoint;}
/** Graceful server shutdown closes only the browser process this instance launched. */
export async function closeTagBrowser():Promise<void>{
 const instance=owned;
 if(!liveOwned()||!instance?.endpoint)return;
 let connection:Cdp|undefined;
 try{
  connection=await Cdp.connect(instance.endpoint,1000);
  if(owned!==instance||!liveOwned())return;
  await connection.call('Browser.close',{},undefined,1000);
 }catch{/* Closing the browser can close its DevTools socket before acknowledging the command. */}
 finally{connection?.close();}
 if(owned!==instance||!liveOwned())return;
 await new Promise<void>(resolve=>{
  const done=()=>{clearTimeout(timer);instance.child.removeListener('exit',done);resolve();};
  const timer=setTimeout(done,1000);instance.child.once('exit',done);
 });
 if(owned===instance&&liveOwned())throw readFailure('专用小红书窗口仍未关闭，请手动关闭此窗口后再打开。');
}
export async function getTagBrowserStatus():Promise<TagBrowserStatus>{
 const available=!!browserExecutable()&&typeof WebSocket!=='undefined';const running=liveOwned();
 return {available,running,message:running?'登录窗口已连接。请在小红书页面完成登录，再回来开始打标。':lastLaunchFailure||(available?'先打开小红书登录页，扫码登录后回来继续。':'未找到可用的本机 Chrome/Edge，暂不能打开小红书登录页。')};
}
export async function openTagBrowser():Promise<TagBrowserStatus>{
 if(opening)return opening;
 opening=(async()=>{
  if(liveOwned()){
   const connection=await Cdp.connect(owned!.endpoint!);
   try{const target=await connection.call('Target.createTarget',{url:'https://www.xiaohongshu.com/explore',newWindow:true});await connection.call('Target.activateTarget',{targetId:target.targetId});return getTagBrowserStatus();}finally{connection.close();}
  }
  const executable=browserExecutable();if(!executable||typeof WebSocket==='undefined')throw readFailure('未找到可用的本机 Chrome/Edge 浏览器连接环境');
  const directory=path.join(DATA_DIR,'tag-browser-profile');const marker=path.join(directory,'.creatordesk-owned');
  if(existsSync(directory)&&(!existsSync(marker)||readFileSync(marker,'utf8')!=='CreatorDesk tag browser v1'))throw readFailure('专用浏览器目录无法确认归属，请检查配置；不会连接已有日常浏览器');
  mkdirSync(directory,{recursive:true});writeFileSync(marker,'CreatorDesk tag browser v1',{mode:0o600});
  const portFile=path.join(directory,'DevToolsActivePort');if(existsSync(portFile))unlinkSync(portFile);
  // Explicit user action opens a visible login window. Never supply credentials.
  const child=spawn(executable,[`--user-data-dir=${directory}`,'--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--no-first-run','--no-default-browser-check','--new-window','https://www.xiaohongshu.com/explore'],{windowsHide:false,stdio:['ignore','ignore','pipe']});
  // Only classify diagnostics; never persist browser output, URLs or profile data.
  let launchDiagnostic='';
  child.stderr?.on('data',(chunk:Buffer)=>{const text=chunk.toString();if(/Access is denied|Access denied|拒绝访问|error.?5\b/i.test(text))launchDiagnostic='浏览器启动被系统权限阻止';else if(/ProcessSingleton|profile.*in use/i.test(text))launchDiagnostic='登录窗口仍被另一个进程占用';});
  const instance={child,endpoint:null as string|null};owned=instance;let failed=false;
  lastLaunchFailure='';
  child.once('error',()=>{failed=true;if(owned===instance){owned=null;lastLaunchFailure='无法打开小红书登录窗口，请检查 MediaFire 的启动权限后重试。';}});
  child.once('exit',(code)=>{if(owned===instance){owned=null;lastLaunchFailure=launchDiagnostic?`${launchDiagnostic}（退出码 ${code??'未知'}），请检查 MediaFire 的启动权限。`:`小红书登录窗口已关闭（退出码 ${code??'未知'}），请重新打开。`;}});
  for(let attempt=0;attempt<40;attempt++){
   await pause(250);if(failed||child.exitCode!==null||child.signalCode!==null)break;
   if(existsSync(portFile)){
    const [port,route]=readFileSync(portFile,'utf8').trim().split(/\r?\n/);
    if(/^\d{1,5}$/.test(port)&&+port>0&&+port<=65535&&/^\/devtools\/browser\/[A-Za-z0-9-]+$/.test(route??'')){
     instance.endpoint=`ws://127.0.0.1:${port}${route}`;
     try{const connection=await Cdp.connect(instance.endpoint);await connection.call('Browser.getVersion');connection.close();return getTagBrowserStatus();}catch{instance.endpoint=null;}
    }
   }
  }
  throw readFailure(`${launchDiagnostic||'小红书登录窗口未能建立连接'}${child.exitCode!==null?`（浏览器退出码 ${child.exitCode}）`:''}。请重新打开登录窗口；若仍失败，请检查 MediaFire 的启动权限。`);
 })();try{return await opening;}catch(error){if(error instanceof AppError)throw error;throw readFailure('专用浏览器无法启动，请检查本机浏览器和专用目录后重试');}finally{opening=null;}
}

const changingDocument=new WeakSet<Error>();
export function browserProtocolFailure(method:string,code:unknown,message:unknown){
 if(method==='Runtime.evaluate'&&(code===-32000||code===-32602)&&typeof message==='string'
  &&/^(?:Execution context was destroyed(?:, most likely because of a navigation)?|Cannot find (?:default execution context|context with specified id))\.?$/i.test(message)){
  const error=readFailure('页面正在切换，暂时无法读取可见内容。');changingDocument.add(error);return error;
 }
 return readFailure('浏览器读取失败，请检查专用窗口后重试');
}
/** Re-evaluate only a read-only DOM snapshot; a failed navigation or scroll is never repeated. */
export async function readStableDocument<T>(evaluate:()=>Promise<T>,delay=pause):Promise<T>{
 for(let attempt=0;;attempt++){
  try{return await evaluate();}catch(e){
   if(attempt>=2||!(e instanceof Error)||!changingDocument.has(e))throw e;
   await delay(150*(attempt+1));
  }
 }
}
class Cdp {
 private sequence=0;
 private pending=new Map<number,{method:string;resolve:(value:any)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
 private constructor(private socket:WebSocket){
  socket.addEventListener('message',event=>{
   if(typeof event.data!=='string'||event.data.length>2000000){this.close();return;}
   let message:any;try{message=JSON.parse(event.data);}catch{return;}
   const pending=this.pending.get(message.id);if(!pending)return;this.pending.delete(message.id);clearTimeout(pending.timer);
   if(message.error)pending.reject(browserProtocolFailure(pending.method,message.error.code,message.error.message));else pending.resolve(message.result);
  });
  socket.addEventListener('close',()=>this.rejectPending());
  socket.addEventListener('error',()=>this.rejectPending(socket.readyState!==WebSocket.OPEN));
 }
 static async connect(endpoint:string,timeoutMs=4000){
  if(!/^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[A-Za-z0-9-]+$/.test(endpoint))throw readFailure('浏览器连接地址无效');
  const socket=new WebSocket(endpoint);await new Promise<void>((resolve,reject)=>{
   const timer=setTimeout(()=>{socket.close();reject(readFailure('专用浏览器连接超时'));},timeoutMs);
   socket.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});socket.addEventListener('error',()=>{clearTimeout(timer);reject(readFailure('专用浏览器连接失败'));},{once:true});
  });return new Cdp(socket);
 }
 call(method:string,params:Record<string,unknown>={},sessionId?:string,timeoutMs=10000):Promise<any>{
  if(this.socket.readyState!==WebSocket.OPEN)return Promise.reject(disconnected());
  const id=++this.sequence;return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{this.pending.delete(id);reject(readFailure('页面读取超时，请稍后重试'));},timeoutMs);this.pending.set(id,{method,resolve,reject,timer});
   this.socket.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));
  });
 }
 private rejectPending(gone=true){for(const pending of this.pending.values()){clearTimeout(pending.timer);pending.reject(gone?disconnected():readFailure('专用浏览器通信失败，请检查连接。'));}this.pending.clear();}
 close(){this.rejectPending();this.socket.close();}
}

// Fixed expression reads rendered DOM, never executes text from the page as code.
export const visibleXhsSnapshotExpression=String.raw`(() => {
 if(location.protocol !== 'https:' || !['www.xiaohongshu.com','xiaohongshu.com'].includes(location.hostname))
   return {url:location.href,blocked:null,note:null,noteLinks:[]};
 const visible = el => !!el && !!(el.getClientRects().length) && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none';
 const first = (root, selectors, include=visible) => { for (const selector of selectors) { const found = Array.from(root.querySelectorAll(selector)).find(include); if (found) return found; } return null; };
 const text = el => el ? (el.innerText || '').trim() : '';
 const outsideComments = el => visible(el)&&!el.closest?.('#note-comments, .comments, .comment, .comments-container, .comment-container, .comment-list, .comment-item, .parent-comment, .reply, .reply-container, [data-testid^="comment"], .recommend-container, .recommend-list, .related-notes, [data-testid^="recommend"]');
 const publication = (root,extra=[]) => {
  const labels=new Set(),examined=new Set(),attr=(el,name)=>(el.getAttribute?.(name)||'').trim();
  const published=/^(?:发布于|发表于|发布时间|发布日期)/;
  const excluded=/编辑|修改|更新|评论|回复/;
  const fieldSelectors=['.publish-time','.publish-date','.note-date','[itemprop~="datePublished"]',...extra];
  const excludedArea='#detail-title, #detail-desc, .note-title, .title, .desc, .nickname, .author-name, a.author, [itemprop~="description"], [itemprop~="articleBody"], [itemprop~="dateModified"], .edit-time, .update-time';
  const siblingLabel=el=>visible(el.previousElementSibling)?text(el.previousElementSibling):'';
  const values=el=>[text(el),attr(el,'aria-label'),attr(el,'title')];
  const edited=el=>values(el).some(s=>excluded.test(s))||/^(?:最后)?(?:编辑|修改|更新|评论|回复)(?:于|日期|时间)?\s*[：:]?$/.test(siblingLabel(el));
  const add=el=>{
   if(examined.has(el)||!outsideComments(el)||el.closest?.(excludedArea)||el.matches?.('a[href], button, img, input')||edited(el))return;
   examined.add(el);
   for(const value of [...values(el),attr(el,'datetime')])if(value&&value.length<=160)labels.add(value);
  };
  for(const selector of fieldSelectors)for(const el of root.querySelectorAll(selector))add(el);
  // Unlabelled dates in card content can describe the subject or a comment. Only the note's own marked field counts.
  for(const el of root.querySelectorAll('time, [aria-label^="发布"], [aria-label^="发表"], [title^="发布"], [title^="发表"]')){
   const field=el.closest?.(fieldSelectors.join(', '));
   if(field&&edited(field))continue;
   if(field||values(el).some(s=>published.test(s))||/^(?:发布时间|发布日期)\s*[：:]?$/.test(siblingLabel(el)))add(el);
  }
  // Some rendered metadata uses adjacent labelled spans rather than a time element.
  for(const meta of root.querySelectorAll('.note-meta, .card-meta, .publish-info, .note-footer, .footer, .bottom-container')){
   if(!outsideComments(meta))continue;
   for(const el of meta.querySelectorAll('span, small, time')){
    if(el.childElementCount)continue;
    if(published.test(text(el))||/^(?:发布时间|发布日期)\s*[：:]?$/.test(siblingLabel(el)))add(el);
   }
  }
  const [dateText='',...publicationLabels]=labels;
  return publicationLabels.length?{dateText,publicationLabels}:{dateText};
 };
 const cap = first(document, ['[class*="captcha"]', '[id*="captcha"]', '.verify-container']);
 const login = first(document, ['.login-container', '.login-modal', '[class*="login-dialog"]']);
 const main = first(document, ['.note-detail-mask .note-container', '#noteContainer', '.note-container']);
 const bodyStart = (document.body?.innerText || '').slice(0,1200);
 const gateText=text(first(document,['[role="alert"]','.error-container','.risk-control-container','.verify-container']));
 const restrictionText=gateText+(!main?bodyStart:'');
 const blocked = cap ? 'verification' : login ? 'login' : /访问过于频繁|操作过于频繁|访问频率过高/.test(restrictionText) ? 'rate_limit' : /请完成验证|安全验证|异常访问/.test(restrictionText) ? 'verification' : !main && /当前笔记暂时无法浏览|笔记不存在|该用户不存在|用户已注销/.test(bodyStart) ? 'unavailable' : null;
 let note = null;
 if(main) {
  const title = first(main, ['#detail-title', '.note-content .title'], outsideComments);
  const desc = first(main, ['#detail-desc', '.note-content .desc', '.desc'], outsideComments);
  const author = first(main, ['.author-container a[href*="/user/profile/"]', '.author-wrapper a[href*="/user/profile/"]', '.author a[href*="/user/profile/"]'], outsideComments);
  note = {title:text(title).slice(0,300), text:text(desc).slice(0,31000),...publication(main,['.note-content .date','.note-scroller .bottom-container .date','.bottom-container .date']),authorUrl:author?.href || '', mediaType:main.querySelector('video') ? 'video' : 'text_image'};
 }
 const home = /^\/user\/profile\/[A-Za-z0-9_-]+\/?$/.test(location.pathname);
 const posted = home ? first(document,['#userPostedFeeds']) : null;
 const roots = posted ? [posted] : home ? Array.from(document.querySelectorAll('.feeds-container')).filter(visible) : [];
 const noteLinks = [], cards=[], seenCards=new Set();
 const cardSelector='.note-item, .note-card, [data-testid="note-card"], article[data-note-id]';
 let incomplete=false;
 for (const root of roots) for (const card of root.querySelectorAll(cardSelector)) {
  if(!visible(card)||seenCards.has(card))continue;
  seenCards.add(card);
  if(seenCards.size>160){incomplete=true;continue;}
  let link=null,ambiguous=false;
  const bylines=Array.from(card.querySelectorAll('.author a[href], a.author[href], .author-wrapper a[href], .user-info a[href]')).filter(visible);
  for(const a of bylines){
   let owner;try{owner=new URL(a.href);}catch{ambiguous=true;continue;}
   const path=/^\/user\/profile\/([A-Za-z0-9_-]+)\/?$/.exec(owner.pathname);
   if(path&&(!['www.xiaohongshu.com','xiaohongshu.com'].includes(owner.hostname)||path[1]!==location.pathname.split('/')[3]))ambiguous=true;
  }
  for(const a of card.querySelectorAll('a[href]')){
   if(!visible(a))continue;
   let url;try{url=new URL(a.href);}catch{continue;}
   const match=/^\/(?:explore|discovery\/item|user\/profile\/([A-Za-z0-9_-]+))\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname);
   if(!match)continue;
   if(url.protocol!=='https:'||!['www.xiaohongshu.com','xiaohongshu.com'].includes(url.hostname)||url.port||url.username||url.password
    ||(match[1]&&match[1]!==location.pathname.split('/')[3])||(!posted&&!match[1])||(link&&link.id!==match[2])){ambiguous=true;continue;}
   if(!link||(!link.url.search&&url.search))link={id:match[2],url};
  }
  if(!link||ambiguous){incomplete=true;continue;}
  const pinned=Array.from(card.querySelectorAll('.top-tag, .pin-tag, [class*="pinned"], [class*="stick"], [aria-label="置顶"], span')).some(el=>visible(el)&&(text(el)==='置顶'||el.getAttribute('aria-label')==='置顶'));
  noteLinks.push(link.url.href);cards.push({url:link.url.href,pinned,...publication(card)});
 }
 const feedControl=el=>outsideComments(el)&&!el.closest?.(cardSelector);
 const sort=posted&&(first(posted,['[aria-label*="排序"] [aria-checked="true"]','[aria-label*="排序"] [aria-pressed="true"]','.sort-container .active','.sort-selector .selected'],feedControl)
   ||first(document,['[aria-controls="userPostedFeeds"][aria-pressed="true"]','[aria-controls="userPostedFeeds"][aria-checked="true"]','[aria-controls="userPostedFeeds"] .selected'],feedControl));
 const newest=!!sort&&/^(最新|最新发布|按最新发布|发布时间从新到旧)$/.test(text(sort));
 const end=!!posted&&Array.from(posted.querySelectorAll('.feeds-end, .end-container, .end-tip, [role="status"]')).some(el=>feedControl(el)&&/^(没有更多了|没有更多笔记了|已经到底了|到底了)[~～。！!]*$/.test(text(el)));
 const privacy=!!posted&&/仅自己可见|设置.*隐私|无权查看|没有权限|登录后/.test(text(posted)+text(first(document,['.privacy-container','.permission-panel','.private-container','[role="alert"]'])));
 const loading=!!posted&&(posted.getAttribute?.('aria-busy')==='true'||!!first(posted,['[aria-busy="true"]','.loading-container','.loading-spinner','.skeleton','[role="progressbar"]'],feedControl)||
  Array.from(posted.querySelectorAll('[role="status"]')).some(el=>feedControl(el)&&/^(?:正在)?加载中[.…。]*$/.test(text(el))));
 const emptyLabel=/^(还没有发布笔记|尚未发布笔记|该用户还没有发布笔记)[。！!]*$/;
 const empty=!!posted&&!seenCards.size&&!blocked&&!privacy&&!loading&&(emptyLabel.test(text(posted))||Array.from(posted.querySelectorAll('.empty, .empty-state, .empty-text, .empty-container, [role="status"]')).some(el=>visible(el)&&emptyLabel.test(text(el))));
 if(privacy||loading)incomplete=true;
 return {url:location.href,blocked,noteLinks,note,...(home?{postedFeed:{newest,end,empty,incomplete,cards}}:{})};
})()`;

/** A visible detail shell or a list behind a modal may appear before the note's own fields hydrate. */
export async function waitForVisibleVisit(url:string,poll:()=>Promise<VisibleXhsPage>){
 const profile=/^\/user\/profile\/[^/]+\/?$/.test(new URL(url).pathname);
 let last:VisibleXhsPage|undefined,previousPathEvidence='',pendingFeedFrames=0,previousProof='';
 for(let attempt=0;attempt<10;attempt++){
  last=await poll();if(last.blocked)return last;
  try{
   const actual=validateXhsLink(last.url,profile?'profile':'note');
   if(linkId(actual)!==linkId(url))continue;
   if(profile){
    const feed=last.postedFeed;
    if(feed&&(feed.empty||feed.end||feed.newest)){
     const proof=JSON.stringify([feed.empty,feed.end,feed.newest,feed.incomplete,feed.cards]);
     if(proof!==previousProof){
      previousProof=proof;
      if(attempt===9)return {...last,postedFeed:{...feed,empty:false,incomplete:true}};
      continue;
     }
    }else previousProof='';
    if(feed?.empty&&!feed.incomplete)return last;
    if(!last.noteLinks.length)continue;
    const observedAt=new Date();
    if(feed&&(feed.incomplete||feed.cards.some(card=>!publicationDays(card,observedAt).size))&&++pendingFeedFrames<3)continue;
    return last;
   }
   const note=last.note;
   if(!note?.dateText.trim()||note.text.trim().length<8||note.text.trim()===note.title.trim())continue;
   if(note.authorUrl.trim())return last;
   // Scoped cards and detail addresses can corroborate authorship. Allow a second render for the byline.
   if(scopedAuthor(url)&&scopedAuthor(actual)===scopedAuthor(url)){
    const evidence=JSON.stringify([actual,note.dateText,note.title,note.text]);
    if(evidence===previousPathEvidence)return last;
    previousPathEvidence=evidence;
   }
  }catch{/* A navigation can briefly report the preceding page. */}
 }return last!;
}

async function pageReader(cdp:Cdp,sessionId:string):Promise<VisiblePageReader>{
 const snapshot=async()=>{
  const result=await readStableDocument(()=>cdp.call('Runtime.evaluate',{expression:visibleXhsSnapshotExpression,returnByValue:true},sessionId));
  if(result.exceptionDetails||!result.result?.value)throw readFailure('无法读取网页可见内容，请重试');
  const page=result.result.value as VisibleXhsPage;
  let url:URL;try{url=new URL(page.url);}catch{throw readFailure('网页地址无效');}
  if(url.href!=='about:blank'&&(url.protocol!=='https:'||!HOSTS.has(url.hostname)))throw readFailure('网页已离开小红书，读取已停止');
  return page;
 };
 await cdp.call('Page.enable',{},sessionId);
 return {
  async visit(url){
   const result=await cdp.call('Page.navigate',{url},sessionId);if(result.errorText)throw readFailure('网页未能打开，请检查网络或链接后重试');
   return waitForVisibleVisit(url,async()=>{await pause(600);return snapshot();});
  },
  async scroll(){
   const expression=String.raw`(() => {
    if(!['xiaohongshu.com','www.xiaohongshu.com'].includes(location.hostname)||!/^\/user\/profile\/[^/]+\/?$/.test(location.pathname))return;
    const visible=el=>el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden';
    const root=Array.from(document.querySelectorAll('#userPostedFeeds')).find(visible)||Array.from(document.querySelectorAll('.feeds-container')).find(visible);
    const last=root&&Array.from(root.querySelectorAll('.note-item, .note-card, [data-testid="note-card"], article')).filter(visible).at(-1);
    if(last)last.scrollIntoView({block:'end',behavior:'instant'});
   })()`;
   await cdp.call('Runtime.evaluate',{expression,returnByValue:true},sessionId);
   await pause(800);return snapshot();
  },
 };
}
/** Keep the posted feed in place as detail navigations replace the other tab's document. */
export function readerWithProfileTab(profileUrl:string,home:VisiblePageReader,createDetail:()=>Promise<VisiblePageReader>,signal:AbortSignal):VisiblePageReader{
 const profile=validateXhsLink(profileUrl,'profile');
 let detail:VisiblePageReader|undefined;
 return {
  async visit(url){
   checkAbort(signal);if(url===profile)return home.visit(url);
   detail??=await createDetail();checkAbort(signal);return detail.visit(url);
  },
  scroll:()=>home.scroll(),
 };
}
export async function readRecentNotes(profileUrl:string,windowStart:string,windowEnd:string,controls?:TagReadControls):Promise<RecentNotes>{
 if(!controls||typeof controls.beforeDetail!=='function'||!controls.signal)throw readFailure('此任务缺少逐篇读取控制，请重新开始。');
 checkAbort(controls.signal);validateXhsLink(profileUrl,'profile');
 if(!liveOwned())throw readFailure('专用浏览器当前未连接，本批已停止。请先打开专用窗口后继续。',undefined,undefined,true);
 const releaseReader=await acquireReader(controls.signal);
 let cdp:Cdp|null=null;
 const targets=new Set<string>();
 const creating=new Set<Promise<string>>();
 let closing=Promise.resolve();
 function closeTabs(){
  const tasks=Array.from(targets,async id=>{
   targets.delete(id);await cdp?.call('Target.closeTarget',{targetId:id},undefined,1500).catch(()=>undefined);
  });
  closing=Promise.all([closing,...tasks]).then(()=>{});return closing;
 }
 const abort=()=>{void closeTabs();};
 controls.signal.addEventListener('abort',abort,{once:true});
 try{
  checkAbort(controls.signal);
  if(!liveOwned())throw disconnected();
  try{cdp=await Cdp.connect(owned!.endpoint!);}catch(e){if(!liveOwned())throw disconnected();throw e;}
  const connection=cdp;
  async function newTab(){
   checkAbort(controls!.signal);
   const create=connection.call('Target.createTarget',{url:'about:blank'},undefined,3000).then(({targetId})=>{targets.add(targetId);return targetId as string;});
   creating.add(create);let targetId:string;
   try{targetId=await create;}finally{creating.delete(create);}
   checkAbort(controls!.signal);
   const attached=await connection.call('Target.attachToTarget',{targetId,flatten:true});
   return pageReader(connection,attached.sessionId);
  }
  const home=await newTab();
  const reader=readerWithProfileTab(profileUrl,home,newTab,controls.signal);
  return await collectVisibleRecentNotes(profileUrl,windowStart,windowEnd,reader,new Date(),{...controls,allowSample:controls.allowSample===true});
 }finally{controls.signal.removeEventListener('abort',abort);await Promise.allSettled([...creating]);await closeTabs();cdp?.close();releaseReader();}
}
