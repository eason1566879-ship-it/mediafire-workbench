import { createHash } from 'node:crypto';
import type { Db } from '../db/connection.js';
import type { FeishuMerge } from './feishu-client.js';
import type { FactInput } from './rd1-resources.js';
import { saveFact, retractFact, saveSupplier, saveContact } from './rd1-resources.js';
import { normalizeProfile, identityResource, saveResource } from './rd1-identity.js';
import { normalizePlatform, parseSmartNumber, parseSmartDate } from './import-parser.js';
import { newId } from '../domain/ids.js';
import { feishuSheetKind } from '../domain/feishu-source.js';
import type { LibraryValue } from '../domain/library-contracts.js';
import type { FactKind } from '../domain/rd1-contracts.js';

export type FeishuBusinessRow={rowKey:string;rowNo:number;values:string[];creatorId:string|null;accountId?:string|null};
export type FeishuBusinessSheet={sheetId:string;title:string;headers:string[];rows:FeishuBusinessRow[];merges?:FeishuMerge[]};
type Input={workbookKey:string;sheets:FeishuBusinessSheet[]};
type Link={workbook_key:string;sheet_id:string;row_key:string;slot:string;entity_id:string;entity_version:number;content_hash:string};
type FactDraft=Omit<FactInput,'sources'|'idempotencyKey'|'id'|'version'>;
type Coordinate={sheet:string;row:string;slot:string};
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const cmd=()=>newId('fsbiz');
const normalize=(label:string)=>label.normalize('NFKC').replace(/\s+/gu,'').toLowerCase();
const clean=(text?:string)=>{const v=text?.trim()??'';return /^(?:[-—/]+|暂无|无|待补充|未填写)$/.test(v)?'':v;};
const factSlots=/^(?:cooperation|submission|review|case:\d+)$/;

function ledger(db:Db,workbook:string){
  const old=db.prepare('SELECT * FROM feishu_business_links').all() as Link[];
  const key=(book:string,sheet:string,row:string,slot:string)=>JSON.stringify([book,sheet,row,slot]);
  const byKey=new Map(old.map(l=>[key(l.workbook_key,l.sheet_id,l.row_key,l.slot),l]));
  const retained=new Set<string>();
  const write=db.prepare(`INSERT INTO feishu_business_links(workbook_key,sheet_id,row_key,slot,entity_id,entity_version,content_hash)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(workbook_key,sheet_id,row_key,slot) DO UPDATE SET entity_id=excluded.entity_id,entity_version=excluded.entity_version,content_hash=excluded.content_hash`);
  const remove=db.prepare('DELETE FROM feishu_business_links WHERE workbook_key=? AND sheet_id=? AND row_key=? AND slot=?');
  const get=(c:Coordinate)=>byKey.get(key(workbook,c.sheet,c.row,c.slot));
  function keep(c:Coordinate){retained.add(key(workbook,c.sheet,c.row,c.slot));}
  function set(c:Coordinate,id:string,version:number,digest:string){
    const prior=get(c);keep(c);
    if(prior?.entity_id===id&&prior.entity_version===version&&prior.content_hash===digest)return;
    write.run(workbook,c.sheet,c.row,c.slot,id,version,digest);
    byKey.set(key(workbook,c.sheet,c.row,c.slot),{workbook_key:workbook,sheet_id:c.sheet,row_key:c.row,slot:c.slot,entity_id:id,entity_version:version,content_hash:digest});
  }
  function stale(){return old.filter(l=>factSlots.test(l.slot)&&!retained.has(key(l.workbook_key,l.sheet_id,l.row_key,l.slot)));}
  function drop(l:Link){remove.run(l.workbook_key,l.sheet_id,l.row_key,l.slot);}
  return {old,get,keep,set,stale,drop};
}
type Ledger=ReturnType<typeof ledger>;

function read(sheet:FeishuBusinessSheet){
  const cols=new Map(sheet.headers.map((s,i)=>[normalize(s),i]));
  return (row:FeishuBusinessRow,...names:string[])=>{
    for(const alias of names){const index=cols.get(normalize(alias));if(index!==undefined){const v=clean(row.values[index]);if(v)return v;}}
    return '';
  };
}
type Cell=ReturnType<typeof read>;
export function fullUrl(text:string){
  if(!text||text.match(/https?:\/\//gi)?.length!==1)return '';
  const plain=/^.+（(https?:\/\/[^\s（）]+)）$/isu.exec(text)?.[1]??text;
  if(!/^https?:\/\/[^\s（）]+$/iu.test(plain))return '';
  try{const u=new URL(plain);return u.username||u.password?'':u.href;}catch{return '';}
}
function number(raw:string,units:boolean){
  const s=raw.normalize('NFKC').trim();
  if(!/^\d+(?:[,，]\d{3})*(?:\.\d+)?(?:[wW万亿])?$/.test(s))return null;
  const explicit=/[wW万亿]$/.test(s);
  const n=parseSmartNumber(s.replace(/[wW]$/,'万')).value;
  return n===null?null:n*(units&&!explicit?10000:1);
}
function observation(raw:string,monthOnly=false):{dateValue:string|null;datePrecision:'date'|'month'|'unknown'}{
  const s=raw.normalize('NFKC').trim(),month=/^(20\d{2}|19\d{2})[年./-](\d{1,2})月?$/.exec(s);
  if(month&&+month[2]>=1&&+month[2]<=12)return {dateValue:month[1]+'-'+month[2].padStart(2,'0'),datePrecision:'month'};
  if(/^(?:\d{5}(?:\.0+)?|\d{4}[年./-]\d{1,2}[月./-]\d{1,2}日?)$/.test(s)){
    const value=parseSmartDate(/^\d{5}(?:\.0+)?$/.test(s)?Number(s):s).value;
    const day=value?new Date(value+'T00:00:00Z'):null;
    if(value&&value>='1900-01-01'&&day&&Number.isFinite(day.getTime())&&day.toISOString().slice(0,10)===value)
      return monthOnly?{dateValue:value.slice(0,7),datePrecision:'month'}:{dateValue:value,datePrecision:'date'};
  }
  return {dateValue:null,datePrecision:'unknown'};
}
function caseGroups(sheet:FeishuBusinessSheet){
  const groups:{project:number;url?:number;reason?:number;image?:number}[]=[];
  for(const [i,h] of sheet.headers.entries()){
    const [parent,leaf]=h.split(/\s+\/\s+/);if(!leaf||!parent.includes('案例'))continue;
    const child=normalize(leaf).replace(/\([a-z]+列\)$/,'');
    if(/^项目\d*(?:\(|$)/.test(child))groups.push({project:i});
    else if(groups.length&&['合作笔记链接','笔记链接','作品链接'].includes(child))groups[groups.length-1].url=i;
    else if(groups.length&&['合作笔记截图','笔记截图','案例截图'].includes(child))groups[groups.length-1].image=i;
    else if(groups.length&&['理由','推荐理由'].includes(child))groups[groups.length-1].reason=i;
  }
  return groups;
}
function followerMetric(sheet:FeishuBusinessSheet,row:FeishuBusinessRow){
  const i=sheet.headers.findIndex(h=>/^粉丝(?:数|量)?(?:\((?:w|万|人)\))?$/.test(normalize(h)));
  if(i<0)return null;
  const value=number(clean(row.values[i]),/\((?:w|万)\)/.test(normalize(sheet.headers[i])));
  if(value===null||!Number.isSafeInteger(Math.round(value))||Math.abs(Math.round(value)-value)>1e-5)return null;
  return Math.round(value);
}
function drafts(sheet:FeishuBusinessSheet,row:FeishuBusinessRow,cell:Cell,kind:string,groups:ReturnType<typeof caseGroups>,accountId:string|null){
  const result:{slot:string;fact:FactDraft}[]=[];
  const base={creatorId:row.creatorId,accountId},name=cell(row,'达人昵称','昵称');
  if(kind==='case'){
    for(const [i,g] of groups.entries()){
      const project=clean(row.values[g.project]),work=g.url===undefined?'':fullUrl(clean(row.values[g.url])),reason=g.reason===undefined?'':clean(row.values[g.reason]);
      const image=g.image===undefined?'':fullUrl(clean(row.values[g.image]));
      if(!work&&!reason&&!image)continue;
      result.push({slot:'case:'+(i+1),fact:{...base,kind:'case',title:project||name+'的优质笔记',projectName:project||null,workUrl:work||null,reason:reason||null,...(image?{payload:{screenshotUrl:image}}:{})}});
    }
  }else if(kind==='review'){
    const raw=cell(row,'红黑榜','榜单'),reason=cell(row,'上榜理由','评价原因','理由');
    const sentiment=/红/.test(raw)&&!/黑/.test(raw)?'recommend':/黑/.test(raw)&&!/红/.test(raw)?'caution':null;
    if(reason&&sentiment){
      const project=cell(row,'合作项目（同钉钉立项名）','合作项目','项目');
      result.push({slot:'review',fact:{...base,kind:'review',title:(name||'达人')+' · '+(sentiment==='recommend'?'红榜':'黑榜'),projectName:project||null,reason,
        workUrl:fullUrl(cell(row,'合作笔记链接'))||null,...observation(cell(row,'合作年月'),true),
        payload:{sentiment,subject:'creator',scope:project||sheet.title.trim()}}});
    }
  }else if(kind==='cooperation'||kind==='submission'){
    const project=cell(row,'合作项目（同钉钉立项名）','合作项目','提报项目','项目'),contentType=cell(row,'合作形式','提报笔记形式','笔记形式');
    const date=cell(row,'合作年月','提报年月'),work=fullUrl(cell(row,'合作笔记链接','作品链接'));
    const rawPrice=cell(row,'合作价格（裸价）','提报价格（裸价）'),price=number(rawPrice.replace(/[￥¥元]/g,''),false);
    if(project||work||date||rawPrice||contentType){
      const cents=price===null?null:Math.round(price*100),rawRebate=cell(row,'合作返点').normalize('NFKC');
      const pct=/^\d+(?:\.\d+)?%$/.test(rawRebate)?Number(rawRebate.slice(0,-1)):null;
      result.push({slot:kind,fact:{...base,kind,title:project||((name||'达人')+(kind==='cooperation'?'的历史合作':'的历史提报')),projectName:project||null,
        workUrl:work||null,...observation(date,true),priceCents:cents!==null&&Number.isSafeInteger(cents)?cents:null,
        rebate:pct!==null&&pct<=100?pct/100:null,
        payload:{contentType:contentType||null,priceBasis:rawPrice?'原表裸价':null,referenceRebate:rawRebate||null,platform:cell(row,'合作平台','提报平台')||null}}});
    }
  }
  return result;
}

/** Spreadsheet evidence without a verified identity is display-only and never becomes a local fact ID. */
export function unlinkedFeishuBusinessRows(sheet:FeishuBusinessSheet):{
  id:string;rowKey:string;rowNo:number;slot:string;kind:FactKind;values:Record<string,LibraryValue>;
}[]{
  const kind=feishuSheetKind(sheet.title);
  if(kind!=='cooperation'&&kind!=='submission'&&kind!=='review'&&kind!=='case')return [];
  const cell=read(sheet),groups=caseGroups(sheet);
  return sheet.rows.filter(row=>!row.creatorId).flatMap(row=>{
    const projected=drafts(sheet,row,cell,kind,groups,null);
    const name=cell(row,'达人昵称','昵称');
    if(!projected.length&&kind!=='case'){
      const title={cooperation:'合作来源记录',submission:'提报来源记录',review:'评价来源记录'}[kind];
      projected.push({slot:kind,fact:{kind,title:name?name+' · '+title:title,reason:cell(row,'上榜理由','理由')||null}});
    }
    return projected.map(({slot,fact})=>{
      const values:Record<string,LibraryValue>={
        displayName:name||null,nickname:name||null,profileUrl:fullUrl(cell(row,'主页链接','达人主页','主页'))||null,
        platform:normalizePlatform(cell(row,'合作平台','提报平台','平台')).value,identityStatus:'身份待核实',
        followers:followerMetric(sheet,row),'original:达人类型':cell(row,'达人类型')||null,'original:后台链接':cell(row,'后台链接')||null,
        title:fact.title,projectName:fact.projectName??null,dateValue:fact.dateValue??null,datePrecision:fact.datePrecision??'unknown',
        price:fact.priceCents==null?null:fact.priceCents/100,rebate:fact.rebate??null,workUrl:fact.workUrl??null,reason:fact.reason??null,
        sourceSheet:[sheet.title.trim()],sourceRow:[String(row.rowNo)],sourceNote:['飞书原表 · 身份待核实'],
      };
      for(const [k,v] of Object.entries(fact.payload??{})){
        if(typeof v==='string'||typeof v==='number'||typeof v==='boolean'||v===null)
          values[['contentType','taxBasis','subject','sentiment','scope','contactName','declaredCount'].includes(k)?k:'payload:'+k]=v;
      }
      return {id:'fs_pending_'+hash([sheet.sheetId,row.rowKey,slot]),rowKey:row.rowKey,rowNo:row.rowNo,slot,kind,values};
    });
  });
}

function factWriter(db:Db,links:Ledger){
  const find=db.prepare('SELECT version,kind,creator_id,retracted_at FROM resource_facts WHERE id=?');
  const asset=db.prepare('SELECT 1 FROM case_assets WHERE fact_id=? LIMIT 1');
  const stored=(id:string)=>find.get(id) as {version:number;kind:string;creator_id:string|null;retracted_at:string|null}|undefined;
  function retire(l:Link){
    const old=stored(l.entity_id);
    if(!old)return true;
    // Keep the original coordinate for a human-maintained record, including a deliberate retraction.
    // If the same source returns, it must not recreate a second active copy.
    if(old.retracted_at!==null||old.version!==l.entity_version||asset.get(l.entity_id))return false;
    retractFact(db,{id:l.entity_id,version:old.version,reason:'飞书来源记录已移除或改变主体',idempotencyKey:cmd()});
    return true;
  }
  function write(sheet:FeishuBusinessSheet,row:FeishuBusinessRow,slot:string,fact:FactDraft){
    const c={sheet:sheet.sheetId,row:row.rowKey,slot},old=links.get(c),fingerprint=hash(fact);
    links.keep(c);
    if(old?.content_hash===fingerprint)return;
    const current=old?stored(old.entity_id):undefined;
    if(old&&(!current||current.version!==old.entity_version||current.retracted_at!==null))return;
    const same=!!current&&current.kind===fact.kind&&current.creator_id===fact.creatorId;
    if(old&&!same){
      if(asset.get(old.entity_id))return;
      retire(old);
    }
    const updated=saveFact(db,{...fact,...(same?{id:old!.entity_id,version:current!.version,correctionReason:'飞书原表更新'}:{}),
      sources:[{note:'飞书原表',sheet:sheet.title.trim(),row:row.rowNo,columnGroup:slot}],idempotencyKey:cmd()});
    links.set(c,updated.id,updated.version,fingerprint);
  }
  return {write,finish(){for(const l of links.stale()){if(retire(l))links.drop(l);}}};
}

function suppliers(db:Db,workbook:string,sheet:FeishuBusinessSheet,links:Ledger,cell:Cell){
  const nameCol=sheet.headers.findIndex(h=>['供应商','供应商名称','机构名称'].includes(normalize(h)));
  if(nameCol<0)return;
  const rowsByNo=new Map(sheet.rows.map(row=>[row.rowNo,row])),owners=new Map<number,FeishuBusinessRow>();
  for(const row of sheet.rows){
    // A blank supplier cell belongs to another row only with explicit vertical merge metadata.
    const span=sheet.merges?.find(m=>m.startColumn===nameCol&&m.endColumn===nameCol&&m.startRow<row.rowNo-1&&row.rowNo-1<=m.endRow);
    const owner=span?rowsByNo.get(span.startRow+1):row;
    if(owner&&clean(owner.values[nameCol]))owners.set(row.rowNo,owner);
  }
  const anchors=[...new Set(owners.values())];
  const counts=new Map<string,number>();
  for(const row of anchors){const name=clean(row.values[nameCol]);counts.set(name,(counts.get(name)??0)+1);}
  const owned=links.old.filter(l=>l.workbook_key===workbook&&l.sheet_id===sheet.sheetId);
  const priorOwner=(id:string,slot:string)=>owned.filter(l=>l.slot===slot&&l.entity_id===id).sort((a,b)=>b.entity_version-a.entity_version)[0];
  const orgForAnchor=new Map<string,string>();
  for(const row of anchors){
    const c={sheet:sheet.sheetId,row:row.rowKey,slot:'supplier'},name=clean(row.values[nameCol]);
    if(counts.get(name)!==1)continue;
    const o=links.get(c);
    const found=(o?db.prepare('SELECT id,version FROM organizations WHERE id=?').all(o.entity_id):db.prepare('SELECT id,version FROM organizations WHERE name=?').all(name)) as {id:string;version:number}[];
    const current=found[0],prior=current?(o??priorOwner(current.id,'supplier')):undefined;
    if(found.length>1||(current&&!prior))continue;
    const profile=Object.fromEntries(Object.entries({
      resourceTypes:cell(row,'资源类型'),creatorTypes:cell(row,'达人类型'),referenceRebate:cell(row,'基础返点'),region:cell(row,'所在地'),
      invoice:cell(row,'开票信息'),recommendation:cell(row,'综合推荐度'),reason:cell(row,'理由'),source:'飞书原表 · '+sheet.title.trim(),
    }).filter(([,v])=>v));
    const fingerprint=hash({name,profile});
    if(current&&prior&&(prior.content_hash===fingerprint||current.version!==prior.entity_version)){
      links.set(c,current.id,prior.entity_version,prior.content_hash);orgForAnchor.set(row.rowKey,current.id);continue;
    }
    const saved=saveSupplier(db,{id:current?.id,version:current?.version,name,profile,idempotencyKey:cmd()});
    links.set(c,saved.id,saved.version,fingerprint);orgForAnchor.set(row.rowKey,saved.id);
  }
  for(const row of sheet.rows){
    const anchor=owners.get(row.rowNo),org=anchor&&orgForAnchor.get(anchor.rowKey),name=cell(row,'对接商务','商务姓名','联系人');
    if(!org||!name)continue;
    const c={sheet:sheet.sheetId,row:row.rowKey,slot:'contact'},wechat=cell(row,'对接商务微信号','微信号')||null;
    const o=links.get(c);
    const lookup='SELECT id,name,wechat,organization_id,role,phone,email,note FROM contacts ';
    type Contact={id:string;name:string;wechat:string|null;organization_id:string;role:string|null;phone:string|null;email:string|null;note:string|null};
    const found=(o?db.prepare(lookup+'WHERE id=?').all(o.entity_id):db.prepare(lookup+'WHERE organization_id=? AND name=?').all(org,name)) as Contact[];
    if(found.length>1)continue;
    const current=found[0],prior=current?(o??priorOwner(current.id,'contact')):undefined;
    if(current&&(!prior||current.organization_id!==org))continue;
    const contactValues=(n:string,w:string|null,orgId:string)=>[n,w,orgId,null,null,null,null];
    const fingerprint=hash(contactValues(name,wechat,org));
    if(current&&prior&&(prior.content_hash===fingerprint||hash([current.name,current.wechat,current.organization_id,current.role,current.phone,current.email,current.note])!==prior.content_hash)){
      links.set(c,current.id,0,prior.content_hash);continue;
    }
    const saved=saveContact(db,{id:current?.id,name,wechat,organizationId:org,source:'飞书原表 · '+sheet.title.trim(),idempotencyKey:cmd()});
    links.set(c,saved.id,0,fingerprint);
  }
}

type StoredAccount={id:string;creator_id:string;platform:string;profile_url:string|null};
type Metric={count:number;day:string|null;priority:number};
function profileProjection(db:Db,links:Ledger){
  const accounts=db.prepare('SELECT id,creator_id,platform,profile_url FROM platform_accounts').all() as StoredAccount[];
  const byCreator=new Map<string,StoredAccount[]>();
  for(const a of accounts){const group=byCreator.get(a.creator_id);if(group)group.push(a);else byCreator.set(a.creator_id,[a]);}
  const data=new Map<string,{tags:Set<string>;counts:Map<string,Metric[]>}>();
  function collect(sheet:FeishuBusinessSheet,row:FeishuBusinessRow,cell:Cell,kind:string):string|null{
    if(!row.creatorId)return null;
    const group=data.get(row.creatorId)??{tags:new Set<string>(),counts:new Map<string,Metric[]>()};data.set(row.creatorId,group);
    for(const tag of cell(row,'达人类型','内容方向','分类').split(/[、，,；;]/).map(s=>s.trim()).filter(Boolean))group.tags.add(tag);
    const owner=byCreator.get(row.creatorId)??[];
    const declared=normalizePlatform(cell(row,'合作平台','提报平台','平台')).value;
    const profile=fullUrl(cell(row,'主页链接','小红书主页链接','达人主页','主页'));
    const identity=profile?normalizeProfile(profile):null;
    const matching=owner.filter(a=>{
      if(row.accountId)return a.id===row.accountId;
      if(identity?.id){try{const p=normalizeProfile(a.profile_url);return p.platform===identity.platform&&p.id===identity.id;}catch{return false;}}
      return !!declared&&a.platform===declared;
    });
    if(matching.length!==1)return null;
    const id=matching[0].id;
    const val=followerMetric(sheet,row);
    if(val===null)return id;
    const observed=observation(cell(row,'粉丝观察日期','粉丝数据日期','粉丝日期'));
    const metrics=group.counts.get(id)??[];
    metrics.push({count:val,day:observed.datePrecision==='date'?observed.dateValue:null,priority:kind==='case'||kind==='creators'?1:0});
    group.counts.set(id,metrics);return id;
  }
  function finish(){
    for(const [creatorId,group] of data){
      const person=identityResource(db,creatorId);if(person.archived)continue;
      const pending:{coordinate:Coordinate;entity:string;digest:string}[]=[];
      const coordinate=(row:string,slot:string)=>({sheet:'@profile',row,slot:'profile:'+slot});
      const canWrite=(c:Coordinate,current:unknown,empty:boolean)=>{const old=links.get(c);return old?hash(current)===old.content_hash:empty;};
      const tc=coordinate(creatorId,'tags'),suggested=[...group.tags].sort();
      let tags=person.tags;
      if(suggested.length&&canWrite(tc,tags,!tags.length)){
        tags=suggested;pending.push({coordinate:tc,entity:creatorId,digest:hash(tags)});
      }
      const changes:NonNullable<Parameters<typeof saveResource>[1]['accounts']>=[];
      for(const [id,metrics] of group.counts){
        const a=person.accounts.find(a=>a.id===id);if(!a)continue;
        const day=metrics.reduce((best,v)=>v.day&&v.day>best?v.day:best,'');
        const visible=metrics.filter(v=>(v.day??'')===day);
        const priority=visible.reduce((best,v)=>Math.max(best,v.priority),0);
        const counts=new Set(visible.filter(v=>v.priority===priority).map(v=>v.count));if(counts.size!==1)continue;
        const count=[...counts][0],date=day||null,c=coordinate(id,'followers');
        if((a.followersObservedAt&&(!date||date<a.followersObservedAt))||!canWrite(c,[a.followers,a.followersObservedAt],a.followers===null))continue;
        if(a.followers!==count||a.followersObservedAt!==date)changes.push({...a,followers:count,followersObservedAt:date});
        pending.push({coordinate:c,entity:id,digest:hash([count,date])});
      }
      if(changes.length||JSON.stringify(tags)!==JSON.stringify(person.tags))
        saveResource(db,{id:creatorId,version:person.version,displayName:person.displayName,tags,accounts:changes,idempotencyKey:cmd()});
      for(const p of pending)links.set(p.coordinate,p.entity,0,p.digest);
    }
  }
  return {collect,finish};
}

/** Called after all sheets and linked identities have been reconciled. No Excel or project workflow is created. */
export function syncFeishuBusiness(db:Db,input:Input){
  return db.transaction(()=>{
    const links=ledger(db,input.workbookKey),facts=factWriter(db,links),profiles=profileProjection(db,links);
    let linkedRows=0,unlinkedRows=0;
    for(const sheet of input.sheets){
      const kind=feishuSheetKind(sheet.title),cell=read(sheet),groups=caseGroups(sheet);
      if(kind==='suppliers'){suppliers(db,input.workbookKey,sheet,links,cell);continue;}
      for(const row of sheet.rows){
        if(!row.creatorId){unlinkedRows++;continue;}
        linkedRows++;
        const account=profiles.collect(sheet,row,cell,kind);
        for(const {slot,fact} of drafts(sheet,row,cell,kind,groups,account))facts.write(sheet,row,slot,fact);
      }
    }
    profiles.finish();facts.finish();
    return {linkedRows,unlinkedRows};
  })();
}
