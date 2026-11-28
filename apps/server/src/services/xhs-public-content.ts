import type {ContentReadResult} from '../domain/ai-workspace-contracts.js';

const MAX_BYTES=2*1024*1024;
const MAX_NOTES=20;
const MAX_TEXT_CHARS=12000;
type PublicContentFailure='invalid_link'|'redirect'|'login_required'|'unavailable'|'http'|'timeout'|'too_large'|'network';
const failureMessages:Record<PublicContentFailure,string>={
  invalid_link:'仅支持有效的小红书 HTTPS 主页或笔记链接；请核对链接，不支持短链、凭据或其他地址，也可手动补充笔记。',
  redirect:'小红书链接跳转异常或到了其他主页或笔记，无法确认作者归属；请核对链接或手动补充本人笔记。',
  login_required:'小红书页面需要登录或安全验证，未读取到可分析内容。请手动补充本人笔记文字及来源链接后分析。',
  unavailable:'未读取到可归属该主页或笔记的公开内容，页面可能不可用或仅提供应用入口。请核对链接或手动补充本人笔记文字及来源。',
  http:'小红书公开页面暂时无法读取，请稍后重试或手动补充本人笔记。',
  timeout:'读取小红书公开页面超时，请稍后重试或手动补充本人笔记。',
  too_large:'小红书公开页面响应过大（最多 2 MB），未读取内容；请手动补充本人笔记。',
  network:'小红书公开页面网络读取失败，请检查网络后重试或手动补充本人笔记。',
};
/** Only fixed local messages cross the content-reader boundary, never provider text. */
export class PublicContentError extends Error {
  constructor(readonly kind:PublicContentFailure,readonly status?:number){
    super(failureMessages[kind]+(kind==='http'&&typeof status==='number'&&Number.isInteger(status)&&status>=100&&status<=599?`（HTTP ${status}）`:''));
    this.name='PublicContentError';
  }
}
type RecordValue=Record<string,unknown>;
const record=(value:unknown):RecordValue=>value&&typeof value==='object'&&!Array.isArray(value)?value as RecordValue:{};
const str=(value:unknown,max=MAX_TEXT_CHARS)=>typeof value==='string'?value.trim().slice(0,max):'';

function checkedUrl(value:string):URL {
  let url:URL;
  try {url=new URL(value);}catch{throw new PublicContentError('invalid_link');}
  if(url.protocol!=='https:'||!['www.xiaohongshu.com','xiaohongshu.com'].includes(url.hostname)||url.username||url.password||url.port||!/^\/(?:user\/profile|explore|discovery\/item)\/[a-zA-Z0-9_-]{1,128}\/?$/.test(url.pathname)) {
    throw new PublicContentError('invalid_link');
  }
  url.hash='';
  return url;
}

function identity(url:URL):string {return url.pathname.replace(/\/$/,'').split('/').at(-1)!;}
function samePage(value:unknown,url:URL):boolean {
  if(typeof value!=='string')return false;
  try {const candidate=checkedUrl(value);return identity(candidate)===identity(url)&&candidate.pathname.startsWith('/user/profile/')===url.pathname.startsWith('/user/profile/');}catch{return false;}
}

function decode(value:string):string {
  const named:Record<string,string>={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,(all,entity:string)=>{
    if(!entity.startsWith('#'))return named[entity.toLowerCase()]??all;
    const n=entity[1].toLowerCase()==='x'?parseInt(entity.slice(2),16):parseInt(entity.slice(1),10);
    return n>0&&n<=0x10ffff&&!(n>=0xd800&&n<=0xdfff)?String.fromCodePoint(n):all;
  });
}

function attributes(tag:string):Record<string,string> {
  const result:Record<string,string>=Object.create(null);
  for(const match of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g))result[match[1].toLowerCase()]=decode(match[2]??match[3]??match[4]);
  return result;
}

// The page state is data, never executable JavaScript. Only a balanced JSON
// object and literal undefined values (outside strings) are accepted.
function initialState(script:string):unknown {
  const assignment=/^\s*(?:window\.)?__INITIAL_STATE__\s*=\s*/.exec(script);
  if(!assignment)return null;
  const input=script.slice(assignment[0].length);
  if(input[0]!=='{')return null;
  let depth=0,quoted=false,escaped=false,end=-1;
  for(let i=0;i<input.length;i++){
    const c=input[i];
    if(quoted){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c==='"')quoted=false;continue;}
    if(c==='"'){quoted=true;continue;}
    if(c==='{'||c==='[')depth++;
    else if(c==='}'||c===']'){depth--;if(depth===0){end=i+1;break;}}
  }
  if(end<0)return null;
  const raw=input.slice(0,end);
  const normalized=raw.replace(/"(?:\\.|[^"\\])*"|\bundefined\b/g,token=>token==='undefined'?'null':token);
  try{return JSON.parse(normalized);}catch{return null;}
}

function published(value:unknown):string|null {
  if(typeof value==='number'&&Number.isFinite(value)&&value>0){
    const date=new Date(value<100000000000?value*1000:value);
    return Number.isFinite(date.getTime())?date.toISOString():null;
  }
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value))return null;
  const day=new Date(value.slice(0,10)+'T00:00:00.000Z');
  if(!Number.isFinite(day.getTime())||day.toISOString().slice(0,10)!==value.slice(0,10))return null;
  const date=new Date(value.length===10?value+'T00:00:00.000Z':value);
  return Number.isFinite(date.getTime())?date.toISOString():null;
}

function parseContent(html:string,url:URL):ContentReadResult {
  html=html.replace(/<!--[\s\S]*?-->/g,'');
  const items:ContentReadResult['items']=[];
  const ids=new Set<string>();
  const isProfile=url.pathname.startsWith('/user/profile/');
  const targetId=identity(url);
  let noteCount=0,titleOnlyCount=0,truncatedTextCount=0,metadataOnly=false;
  const add=(evidenceUrl:string,title:unknown,text:unknown,time:unknown,isNote:boolean)=>{
    const cleanTitle=str(title,500),cleanText=str(text);
    if((!cleanTitle&&!cleanText)||ids.has(evidenceUrl)||(isNote&&noteCount>=MAX_NOTES))return;
    ids.add(evidenceUrl);
    const titleOnly=isNote&&!cleanText;
    items.push({url:evidenceUrl,title:cleanTitle||(isNote?'公开笔记':'主页简介'),text:titleOnly?`笔记标题（无正文）：${cleanTitle}`:cleanText,publishedAt:isNote?published(time):null,source:'public_page'});
    if(isNote)noteCount++;
    if(titleOnly)titleOnlyCount++;
    if(typeof text==='string'&&text.trim().length>MAX_TEXT_CHARS)truncatedTextCount++;
  };
  const parseState=(raw:unknown)=>{
    const root=record(raw);
    if(isProfile){
      const user=record(root.user),basic=record(record(user.userPageData).basicInfo);
      const basicId=str(basic.userId)||str(basic.user_id);
      if((!basicId||basicId===targetId)&&str(basic.desc))add(url.href,(str(basic.nickname)||'作者')+' · 主页简介',basic.desc,null,false);
      // Only the profile's note collection and explicitly matching authors are
      // attributable. Recommendations and saved posts from others are omitted.
      const groups=Array.isArray(user.notes)?user.notes:[];
      const notes=groups.flatMap(group=>Array.isArray(group)?group:[group]);
      for(const rawNote of notes){
        const wrapper=record(rawNote),note=record(wrapper.noteCard),author=record(note.user);
        if((str(author.userId)||str(author.user_id))!==targetId)continue;
        const id=str(wrapper.id)||str(note.noteId)||str(note.note_id);
        if(!/^[a-zA-Z0-9_-]{1,128}$/.test(id))continue;
        add(`https://www.xiaohongshu.com/explore/${id}`,note.title||note.displayTitle,note.desc,note.time,true);
      }
    }else{
      const details=record(record(root.note).noteDetailMap);
      const note=record(record(details[targetId]).note);
      const noteId=str(note.noteId)||str(note.note_id);
      if(!noteId||noteId===targetId)add(url.href,note.title,note.desc,note.time,true);
    }
  };
  const parseLd=(raw:unknown,depth=0)=>{
    if(depth>5)return;
    if(Array.isArray(raw)){for(const item of raw)parseLd(item,depth+1);return;}
    const value=record(raw);
    if(Array.isArray(value['@graph']))parseLd(value['@graph'],depth+1);
    const types=Array.isArray(value['@type'])?value['@type']:[value['@type']];
    if(isProfile&&types.includes('Person')&&samePage(value.url,url)&&str(value.description))add(url.href,(str(value.name)||'作者')+' · 主页简介',value.description,null,false);
    if(!isProfile&&types.some(type=>['Article','BlogPosting','SocialMediaPosting'].includes(String(type)))){
      const articleUrl=value.url??record(value.mainEntityOfPage)['@id']??value['@id'];
      if(samePage(articleUrl,url))add(url.href,value.headline||value.name,value.articleBody||value.description,value.datePublished,true);
    }
  };
  for(const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)){
    const attrs=attributes(match[1]);
    if(attrs.type?.toLowerCase()==='application/ld+json'){
      try{parseLd(JSON.parse(match[2]));}catch{/* malformed data is not evidence */}
    }else parseState(initialState(match[2]));
  }
  const markup=html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi,'').replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi,'');
  const meta:Record<string,string>=Object.create(null);
  for(const match of markup.matchAll(/<meta\b[^>]*>/gi)){
    const attrs=attributes(match[0]);
    const name=attrs.property||attrs.name;
    if(name&&attrs.content)meta[name.toLowerCase()]=attrs.content;
  }
  // Generic application SEO descriptions are not a creator's biography.
  if(!items.length&&samePage(meta['og:url'],url)&&meta['og:title']&&meta['og:description']&&!/你的生活指南|小红书是|标记我的生活/.test(meta['og:description'])){
    add(url.href,meta['og:title'],meta['og:description'],null,!isProfile);
    metadataOnly=true;
  }
  if(!items.length){
    const visible=markup.replace(/<[^>]*>/g,' ');
    if(/安全验证|验证码|验证后|请.{0,12}登录|登录后|登录.{0,8}查看|captcha|verify you are human/i.test(decode(visible)))throw new PublicContentError('login_required');
    throw new PublicContentError('unavailable');
  }
  return {items,coverage:`本次读取 1 个公开页面，提取 ${noteCount} 篇笔记${items.length>noteCount?'及主页简介':''}；${titleOnlyCount?`其中 ${titleOnlyCount} 篇仅标题，未读取正文；`:''}${metadataOnly?'仅页面元信息，覆盖有限；':''}正文每条最多 ${MAX_TEXT_CHARS} 字，采集阶段截断 ${truncatedTextCount} 条，超出文字未纳入证据；非全历史，未翻页，不保证近期内容完整；无视频转录、无图片内容识别。未发现某项经历不代表没有该经历。`};
}

export async function readXhsPublicContent(url:string,options:{fetchImpl?:typeof fetch;timeoutMs?:number}={}):Promise<ContentReadResult> {
  const original=checkedUrl(url);
  const fetchImpl=options.fetchImpl??fetch;
  const timeoutMs=options.timeoutMs??15000;
  if(!Number.isFinite(timeoutMs)||timeoutMs<=0)throw new PublicContentError('timeout');
  const controller=new AbortController();
  let reader:ReadableStreamDefaultReader<Uint8Array>|undefined;
  let timer:ReturnType<typeof setTimeout>|undefined;
  const timedOut=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller.abort();void reader?.cancel().catch(()=>{});reject(new PublicContentError('timeout'));},timeoutMs);});
  const work=async()=>{
    let current=original;
    for(let hop=0;hop<=3;hop++){
      const response=await fetchImpl(current.href,{signal:controller.signal,redirect:'manual',credentials:'omit',headers:{Accept:'text/html,application/xhtml+xml'}});
      if(controller.signal.aborted){void response.body?.cancel().catch(()=>{});throw new PublicContentError('timeout');}
      if(response.url)checkedUrl(response.url);
      if([301,302,303,307,308].includes(response.status)){
        void response.body?.cancel().catch(()=>{});
        if(hop===3)throw new PublicContentError('redirect');
        const location=response.headers.get('location');
        if(!location)throw new PublicContentError('redirect');
        current=checkedUrl(new URL(location,current).href);
        if(!samePage(current.href,original))throw new PublicContentError('redirect');
        continue;
      }
      if(!response.ok){void response.body?.cancel().catch(()=>{});throw new PublicContentError([401,403].includes(response.status)?'login_required':[404,410].includes(response.status)?'unavailable':'http',response.status);}
      const contentType=response.headers.get('content-type');
      if(contentType&&!/^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(contentType)){void response.body?.cancel().catch(()=>{});throw new PublicContentError('unavailable');}
      if(Number(response.headers.get('content-length'))>MAX_BYTES){void response.body?.cancel().catch(()=>{});throw new PublicContentError('too_large');}
      if(!response.body)throw new PublicContentError('unavailable');
      reader=response.body.getReader();
      const chunks:Uint8Array[]=[];
      let size=0;
      while(true){
        const {done,value}=await reader.read();
        if(done)break;
        size+=value.byteLength;
        if(size>MAX_BYTES){void reader.cancel().catch(()=>{});throw new PublicContentError('too_large');}
        chunks.push(value);
      }
      if(controller.signal.aborted)throw new PublicContentError('timeout');
      return parseContent(Buffer.concat(chunks).toString('utf8'),current);
    }
    throw new PublicContentError('redirect');
  };
  try{return await Promise.race([work(),timedOut]);}
  catch(error){
    if(error instanceof PublicContentError)throw error;
    throw new PublicContentError(controller.signal.aborted?'timeout':'network');
  }finally{if(timer)clearTimeout(timer);controller.abort();}
}
