import type {Db} from '../db/connection.js';
import type {Resource,Account,Platform} from '../domain/rd1-contracts.js';
import {err} from '../domain/errors.js';
import {newId,nowIso} from '../domain/ids.js';
import {command,readJson,requireText} from './rd1-core.js';
import {normalizeProfile} from '../domain/profile-identity.js';
export {normalizeProfile} from '../domain/profile-identity.js';

export interface IdentityInput {platform?:Platform;namespace?:string;platformUserId?:string|null;profileUrl?:string|null;displayName?:string;excludeCreatorId?:string}
const platforms=['xiaohongshu','douyin','weibo','bilibili','wechat'];
const namespaces=['user_id','pgy_id','profile_id','sec_uid','legacy_unknown'];
export function searchReusableContacts(db:Db,q=''){return db.prepare('SELECT c.*,c.organization_id organizationId,o.name organizationName FROM contacts c LEFT JOIN organizations o ON o.id=c.organization_id WHERE c.name LIKE ? OR c.wechat LIKE ? OR c.phone LIKE ? ORDER BY c.name,c.id LIMIT 100').all(...Array(3).fill(`%${q.trim()}%`));}
export function resolveIdentity(db:Db,input:IdentityInput):{matches:string[];candidates:string[];conflict:boolean;reasons:string[]} {
 const matches=new Set<string>(),reasons:string[]=[];
 const profile=normalizeProfile(input.profileUrl);
 const id=input.platformUserId?.trim();
 const addMatches=(platform:string,namespace:string,value:string)=>{
   const rows=db.prepare('SELECT creator_id FROM platform_accounts WHERE platform=? AND namespace=? AND platform_user_id=? UNION SELECT creator_id FROM platform_accounts WHERE platform=? AND profile_namespace=? AND profile_user_id=?').all(platform,namespace,value,platform,namespace,value) as {creator_id:string}[];
   for(const row of rows)matches.add(row.creator_id);
 };
 if(id){
   if(!input.platform||!input.namespace)throw err.validation('账号ID需要明确平台和ID类型');
   if(input.namespace!=='legacy_unknown')addMatches(input.platform,input.namespace,id);
 }
 if(profile.id){
   if(input.platform&&input.platform!==profile.platform)reasons.push('主页平台与所选平台不同');
   if(id&&input.namespace===profile.namespace&&id!==profile.id)reasons.push('账号ID与主页标识不同');
   addMatches(profile.platform!,profile.namespace!,profile.id);
 }
 if(matches.size>1)reasons.push('账号与主页指向不同达人');
 const candidates=input.displayName?(db.prepare('SELECT id FROM creators WHERE display_name=? AND archived=0').all(input.displayName.trim()) as {id:string}[]).map(r=>r.id).filter(id=>id!==input.excludeCreatorId):[];
 return {matches:[...matches],candidates,conflict:reasons.length>0,reasons};
}
export interface ResourceAccountInput {id?:string;platform:Platform;namespace?:string;platformUserId?:string|null;profileUrl?:string|null;nickname?:string;followers?:number|null;followersObservedAt?:string|null}
export interface ResourceInput {id?:string;displayName:string;tags?:string[];note?:string|null;assetStatus?:'library'|'temporary';archived?:boolean;accounts?:ResourceAccountInput[];version?:number;confirmDistinct?:boolean;idempotencyKey:string}
export function identityResource(db:Db,id:string):Resource {
 const row=db.prepare('SELECT * FROM creators WHERE id=?').get(id) as {id:string;display_name:string;tags:string;note:string|null;asset_status:'library'|'temporary';archived:number;version:number}|undefined;
 if(!row)throw err.notFound('达人不存在');
 const accounts=(db.prepare('SELECT * FROM platform_accounts WHERE creator_id=? ORDER BY rowid').all(id) as Record<string,any>[]).map(a=>({id:a.id,creatorId:a.creator_id,platform:a.platform,namespace:a.namespace,platformUserId:a.platform_user_id,profileUrl:a.profile_url,nickname:a.nickname,followers:a.followers,followersObservedAt:a.followers_observed_at})) as Account[];
 return {id,displayName:row.display_name,tags:readJson(row.tags,[]),note:row.note,assetStatus:row.asset_status,archived:!!row.archived,version:row.version,accounts};
}
export function saveResource(db:Db,input:ResourceInput):Resource {
 return command(db,input.idempotencyKey,input,()=>{
  const name=requireText(input.displayName,'达人名称'),old=input.id?identityResource(db,input.id):undefined;
  if(input.id&&db.prepare("SELECT 1 FROM merge_redirects WHERE old_id=? AND entity_type='creator'").get(input.id))throw err.state('该档案已合并，请打开主档案编辑');
  if(old&&input.version!==old.version)throw err.state('资料已更新，请刷新后重新核对');
  if(input.assetStatus&&!['library','temporary'].includes(input.assetStatus))throw err.validation('资源状态无效');
  if(input.tags&&(!Array.isArray(input.tags)||input.tags.some(t=>typeof t!=='string')))throw err.validation('标签应为文本列表');
  if(!old&&!input.confirmDistinct&&db.prepare('SELECT id FROM creators WHERE display_name=?').get(name))throw err.conflict('存在同名达人，请核对或明确确认是不同的人');
  const id=old?.id??newId('cr'),stamp=nowIso();
  if(old)db.prepare('UPDATE creators SET display_name=?,tags=?,note=?,asset_status=?,archived=?,version=version+1,updated_at=? WHERE id=?').run(name,JSON.stringify(input.tags??old.tags),input.note===undefined?old.note:input.note,input.assetStatus??old.assetStatus,input.archived===undefined?Number(old.archived):Number(input.archived),stamp,id);
  else db.prepare('INSERT INTO creators(id,display_name,tags,note,asset_status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run(id,name,JSON.stringify(input.tags??[]),input.note??null,input.assetStatus??'library',stamp,stamp);
  for(const account of input.accounts??[]){
   if(!platforms.includes(account.platform))throw err.validation('请选择有效平台');
   if(account.platformUserId!=null&&typeof account.platformUserId!=='string')throw err.validation('账号ID必须是文本，不能恢复已损坏的数字精度');
   const accountId=account.id??newId('ac');
   const previous=account.id?db.prepare('SELECT * FROM platform_accounts WHERE id=? AND creator_id=?').get(account.id,id) as Record<string,any>|undefined:undefined;
   if(account.id&&!previous)throw err.validation('账号不属于当前达人');
   const ns=account.namespace??previous?.namespace;
   if(account.platformUserId&&!ns)throw err.validation('请明确账号ID类型');
   if(ns&&!namespaces.includes(ns))throw err.validation('账号ID类型无效');
   if(ns==='legacy_unknown'&&!previous&&account.platformUserId)throw err.validation('新账号不能使用未核对的旧ID类型');
   if(account.followers!=null&&(!Number.isSafeInteger(account.followers)||account.followers<0))throw err.validation('粉丝数须为非负整数');
   const observed=account.followersObservedAt??null;
   if(observed&&(!/^\d{4}-\d{2}-\d{2}$/.test(observed)||Number.isNaN(Date.parse(observed))||new Date(observed).toISOString().slice(0,10)!==observed))throw err.validation('粉丝观察日期无效');
   const identity=resolveIdentity(db,{...account,namespace:ns,excludeCreatorId:id});
   if(identity.conflict)throw err.conflict(identity.reasons.join('；'));
   if(identity.matches.some(match=>match!==id))throw err.conflict('该账号已属于已有达人，请查看原档案',{creatorId:identity.matches[0]});
   const profile=normalizeProfile(account.profileUrl);
   const aliases=[...(account.platformUserId&&ns&&ns!=='legacy_unknown'?[{namespace:ns,id:account.platformUserId.trim()}]:[]),...(profile.id?[{namespace:profile.namespace!,id:profile.id}]:[])];
   for(const alias of aliases)if(db.prepare('SELECT id FROM platform_accounts WHERE platform=? AND namespace=? AND platform_user_id=? AND id<>? UNION ALL SELECT id FROM platform_accounts WHERE platform=? AND profile_namespace=? AND profile_user_id=? AND id<>? LIMIT 1').get(account.platform,alias.namespace,alias.id,accountId,account.platform,alias.namespace,alias.id,accountId))throw err.conflict('该身份已属于已有账号，请编辑原账号，不能重复添加');
   const stableId=account.platformUserId?.trim()||profile.id||null;
   const namespace=account.platformUserId?ns:profile.namespace??ns??'profile_id';
   const duplicate=stableId?db.prepare('SELECT id FROM platform_accounts WHERE platform=? AND namespace=? AND platform_user_id=? AND id<>?').get(account.platform,namespace,stableId,accountId):null;
   if(duplicate)throw err.conflict('该账号已存在，不能重复添加');
   if(previous&&previous.followers_observed_at&&(!observed||observed<previous.followers_observed_at)&&account.followers!=null&&account.followers!==previous.followers)throw err.conflict('不能用较旧或日期未知的指标覆盖较新的粉丝数据');
   const values=[account.platform,namespace,stableId,profile.url,account.nickname?.trim()||name,account.followers??previous?.followers??null,observed??previous?.followers_observed_at??null];
   if(previous)db.prepare('UPDATE platform_accounts SET platform=?,namespace=?,platform_user_id=?,profile_url=?,nickname=?,followers=?,followers_observed_at=?,updated_at=? WHERE id=?').run(...values,stamp,accountId);
   else db.prepare('INSERT INTO platform_accounts(id,creator_id,platform,namespace,platform_user_id,profile_url,nickname,followers,followers_observed_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(accountId,id,...values,stamp,stamp);
   db.prepare('UPDATE platform_accounts SET profile_namespace=?,profile_user_id=? WHERE id=?').run(profile.namespace??null,profile.id??null,accountId);
  }
  return identityResource(db,id);
 });
}
