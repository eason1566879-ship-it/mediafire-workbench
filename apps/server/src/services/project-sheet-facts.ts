import type {Db} from '../db/connection.js';
import {err} from '../domain/errors.js';
import {normalizeProfile} from '../domain/profile-identity.js';
import {newId} from '../domain/ids.js';
import {saveResource} from './rd1-identity.js';
import {resolveResourceRedirect} from './rd1-merge.js';
import {projectSheetCellUnavailable, projectSheetFieldLabels, type ProjectSheetField, type ProjectSheetMapping} from '../domain/project-sheet-contracts.js';
import {fullUrl} from './feishu-business.js';
import {projectDecisions} from '../domain/project-sheet-progress.js';

const aliases: Record<ProjectSheetField, string[]> = {
  name:['达人名称','博主昵称','昵称','博主名称','账号昵称','达人'],
  profile:['主页链接','达人主页','达人主页链接','主页','博主主页','博主主页链接','小红书主页','蒲公英链接','后台链接','蒲公英主页'],
  accountId:['小红书用户ID','抖音sec_uid','蒲公英ID','达人ID','账号ID'],
  recordId:['记录ID','提号记录ID','提报记录ID','业务记录编号','记录编号','record_id'],
  submitted:['提报日期','提号日期','提交时间'], brand:['客户反馈','品牌意见','客户意见','客户是否认可','客户认可','品牌是否认可','客户审核结果'], brandNote:['客户备注'],
  accept:['达人意向','达人可接','是否可接','达人是否接单','博主是否接单','达人能否接单','达人接单意向'], confirmed:['最终确认合作','是否确认合作','合作确认','二次确认合作','最终合作确认'],
  review:['稿件状态','审稿状态','审核进度','审核进展','稿件进度','审稿结果'], schedule:['计划发布日期','预计发布日期','预计档期','档期','首发排期'],
  publishedAt:['发布日期','实际发布日期','实际发布时间','上线日期','实际上线日期'],publishedUrl:['笔记发布链接','发布笔记链接','上线链接'],
  quote:['平台刊例价','刊例价','刊例报价'], fee:['平台服务费用'], settlement:['结算价格','实际结算价','最终结算金额','结算金额'], format:['内容形式','合作形式']
};
const normalized = (s:string) => s.normalize('NFKC').replace(/[\s_]+/gu,'').toLowerCase();
export function suggestedMapping(headers:string[]):ProjectSheetMapping {
  const fields:ProjectSheetMapping['fields'] = {};
  for(const field of Object.keys(aliases) as ProjectSheetField[]){
    const variants = [projectSheetFieldLabels[field], ...aliases[field]].map(normalized);
    const matches = headers.filter(h => {
      const path=h.split(' / ');
      return [path.at(-1)!,path.join('')].some(label=>{
        let key=normalized(label);
        if(field==='quote'||field==='fee'||field==='settlement')key=key.replace(/\((?:人民币|人民币元|元|cny|rmb)\)$/,'');
        return variants.includes(key);
      });
    });
    if(matches.length===1)fields[field]=matches[0];
  }
  return {fields};
}

/** A confirmed setting belongs to a particular source column, including the meaning of numeric flags. */
export function refreshMapping(previous:ProjectSheetMapping,oldHeaders:string[],headers:string[],requireName:boolean):ProjectSheetMapping {
  const fields={...previous.fields};
  const flags={...previous.oneMeansYes};
  const suggestions=suggestedMapping(headers).fields;
  for(const key of Object.keys(aliases) as ProjectSheetField[]){
    const old=fields[key];
    if(old && headers.includes(old))continue;
    if(key==='brand'||key==='confirmed')delete flags[key];
    const next=suggestions[key];
    // An original column left unmapped during setup is an explicit choice. Only adopt a new column.
    if(next && !oldHeaders.includes(next) && !Object.values(fields).includes(next))fields[key]=next;
  }
  if(requireName && previous.fields.name && !headers.includes(fields.name??''))
    throw err.state('达人昵称原列已改名，无法确定新列。请重新对应达人昵称，上次成功的项目名单已保留。');
  return {fields,...(Object.keys(flags).length?{oneMeansYes:flags}:{})};
}

export function checkMapping(input:ProjectSheetMapping,headers:string[],allowMissing:boolean):ProjectSheetMapping {
  if(!input || !input.fields || Array.isArray(input.fields) || typeof input.fields!=='object')throw err.validation('请核对项目表的字段对应关系。');
  const fields:ProjectSheetMapping['fields']={};
  for(const [key,header] of Object.entries(input.fields)){
    if(!Object.hasOwn(aliases,key)||typeof header!=='string'||!header.trim()||(!allowMissing&&!headers.includes(header)))throw err.validation('字段对应关系包含不存在的列，请重新预览。');
    fields[key as ProjectSheetField]=header;
  }
  if(new Set(Object.values(fields)).size!==Object.keys(fields).length)throw err.validation('请为不同业务含义选择各自的原列。');
  const flags=input.oneMeansYes;
  if(flags && (typeof flags!=='object'||Array.isArray(flags)||Object.entries(flags).some(([k,v])=>!['confirmed','brand'].includes(k)||typeof v!=='boolean')))throw err.validation('数字 1 的含义需要明确设置。');
  return {fields,...(flags?{oneMeansYes:flags}:{})};
}

function profileKey(raw:string) {
  const link=fullUrl(raw.trim());
  if(!link)return null;
  const normal=normalizeProfile(link);
  if(normal.id)return [normal.platform,normal.namespace,normal.id].join(':');
  const u=new URL(link);
  if(u.hostname!=='pgy.xiaohongshu.com')return null;
  const pgy=/^\/(?:creator|microblogger\/detail|solar\/pre-trade\/(?:blogger-detail|blogger-detail-new))\/([\w-]+)\/?$/i.exec(u.pathname);
  if(pgy)return 'xiaohongshu:pgy_id:'+pgy[1];
  // Unknown paths can be ordinary home pages or sign-in links, unsuitable for establishing identity.
  return null;
}

export function rowProfileKey(values:Record<string,string>,mapping:ProjectSheetMapping) {
  return profileKey(values[mapping.fields.profile??'']??'');
}
export function creatorLookup(db:Db,createVerified=false) {
  const keys=new Map<string,Set<string>>();
  const redirects=new Map((db.prepare("SELECT old_id FROM merge_redirects WHERE entity_type='creator'").all() as {old_id:string}[])
    .map(({old_id})=>[old_id,resolveResourceRedirect(db,old_id)]));
  function add(key:string|null,id:string) {
    if(!key)return;
    const entries=keys.get(key)??new Set<string>();
    entries.add(redirects.get(id)??id);keys.set(key,entries);
  }
  type Account={creator_id:string;platform:string;namespace:string;platform_user_id:string|null;profile_namespace:string|null;profile_user_id:string|null;profile_url:string|null};
  for(const a of db.prepare('SELECT creator_id,platform,namespace,platform_user_id,profile_namespace,profile_user_id,profile_url FROM platform_accounts').iterate() as Iterable<Account>){
    if(a.platform_user_id && a.namespace!=='legacy_unknown')add([a.platform,a.namespace,a.platform_user_id].join(':'),a.creator_id);
    if(a.profile_namespace && a.profile_user_id)add([a.platform,a.profile_namespace,a.profile_user_id].join(':'),a.creator_id);
    if(a.profile_url)add(profileKey(a.profile_url),a.creator_id);
  }
  // A verified resource row can link its public profile to the broker profile in another column.
  for(const s of db.prepare('SELECT sheet_id,headers_json FROM feishu_sheets').all() as {sheet_id:string;headers_json:string}[]){
    const indices=(JSON.parse(s.headers_json) as string[]).flatMap((h,i)=>/^(?:蒲公英(?:链接|主页)|后台链接)$/.test(h.trim())?[i]:[]);
    if(!indices.length)continue;
    const linked=db.prepare('SELECT values_json,creator_id FROM feishu_rows WHERE sheet_id=? AND creator_id IS NOT NULL').iterate(s.sheet_id) as Iterable<{values_json:string;creator_id:string}>;
    for(const row of linked){
      const values=JSON.parse(row.values_json) as string[];
      for(const i of indices)add(profileKey(values[i]??''),row.creator_id);
    }
  }
  return (values:Record<string,string>,mapping:ProjectSheetMapping)=>{
    const profile=rowProfileKey(values,mapping);
    const idColumn=mapping.fields.accountId??'';
    const rawId=values[idColumn]?.trim();
    const id=rawId && /^[\w-]+$/.test(rawId)?rawId:null;
    const namespace=/蒲公英/i.test(idColumn)?'xiaohongshu:pgy_id':/sec[_ ]?uid/i.test(idColumn)?'douyin:sec_uid':/小红书用户/i.test(idColumn)?'xiaohongshu:user_id':null;
    const account=id&&namespace?namespace+':'+id:null;
    if(profile && account && namespace && profile.startsWith(namespace+':') && profile!==account)return null;
    const ids=new Set([...(keys.get(profile??'')??[]),...(keys.get(account??'')??[])]);
    if(ids.size)return ids.size===1?[...ids][0]:null;
    const stable=profile??account;
    const name=values[mapping.fields.name??'']?.trim();
    if(!createVerified||!stable||!name||projectSheetCellUnavailable(name)||name.startsWith('#'))return null;
    // A different name can be linked by stable ID. An existing namesake alone cannot justify a merge or a new duplicate.
    if(db.prepare('SELECT 1 FROM creators WHERE display_name=?').get(name))return null;
    const [platform,ns,identifier]=stable.split(':');
    if((platform!=='xiaohongshu'&&platform!=='douyin')||!identifier||!/^[-\w]+$/.test(identifier))return null;
    const profileUrl=fullUrl(values[mapping.fields.profile??'']??'');
    const creator=saveResource(db,{displayName:name,idempotencyKey:newId('psidentity'),accounts:[{
      platform,namespace:ns,platformUserId:identifier,profileUrl:profileUrl||null,nickname:name
    }]});
    add(stable,creator.id);
    return creator.id;
  };
}

function factDate(raw:string):string|null{
  if(!raw)return null;
  // The Sheets reader requests formatted dates. Missing years remain missing.
  const match=/^(\d{4})[年/.-](\d{1,2})[月/.-](\d{1,2})日?(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?$/.exec(raw);
  if(!match)return null;
  const [year,month,day]=match.slice(1).map(Number);
  const date=new Date(Date.UTC(year,month-1,day));
  if(date.getUTCFullYear()!==year || date.getUTCMonth()!==month-1 || date.getUTCDate()!==day)return null;
  return date.toISOString().slice(0,10);
}

export function projectFacts(values:Record<string,string>,mapping:ProjectSheetMapping) {
  const v=(k:ProjectSheetField)=>{
    const raw=(values[mapping.fields[k]??'']??'').trim();
    return projectSheetCellUnavailable(raw)?'':raw;
  };
  const review=v('review');
  const decision=projectDecisions(values,mapping);
  const publishedAt=factDate(v('publishedAt'));
  const published=!!publishedAt || /^(已发布|已上线|发布完成)$/.test(review) || !!fullUrl(v('publishedUrl'));
  const refused=decision.unavailable, rejected=decision.brandDeclined||decision.cooperationDeclined;
  const isConfirmed=decision.cooperationConfirmed;
  const statuses=[
    published?'已发布':review&&!review.startsWith('#')?review:
    isConfirmed?'已确认合作':decision.available?'达人可接':decision.brandApproved?'品牌已通过':null,
    refused?'达人不可接':null,rejected?'合作未通过':null
  ].filter((s):s is string=>!!s);
  const conflict=(refused||rejected)&&(published||isConfirmed);
  const attention:string[]=[];
  if(conflict)attention.push('表内进度冲突');
  if((published||v('publishedAt'))&&!publishedAt)attention.push('发布日期待同步');
  if(v('schedule').startsWith('#'))attention.push('档期待同步');
  return {status:statuses.join(' · ') || (v('submitted') && !v('submitted').startsWith('#')?'已提交':'进度未填写'),
    schedule:v('schedule')&&!v('schedule').startsWith('#')?v('schedule'):null,publishedAt,attention};
}
