import type {Db} from '../db/connection.js';
import {parseFeishuSource,feishuSortSourceKey} from '../domain/feishu-source.js';
import {err} from '../domain/errors.js';
import {feishuCredentialSource,loadFeishuCredentials,storeFeishuCredentials,discardUnusedFeishuCredentials} from './feishu-credentials.js';
import {readFeishuWorkbook,type readFeishuSheet} from './feishu-client.js';
import {getFeishuCliStatus,readFeishuWorkbookWithCli} from './feishu-cli.js';
import {applyFeishuSnapshot,applyFeishuWorkbook} from './feishu-sync.js';

interface SourceState {
  url:string;header_row:number;name_column:string;profile_column:string;generation:number;credential_ref:string|null;
  synced_url:string|null;synced_at:string|null;title:string|null;headers_json:string;receipt_json:string|null;default_sheet_id:string|null;workbook_key:string|null;
}
function source(db:Db) {
  return db.prepare('SELECT * FROM feishu_source WHERE id=1').get() as SourceState;
}
export function feishuStatus(db:Db) {
  const s=source(db),credentialSource=feishuCredentialSource(db.name,s.credential_ref);
  const manifest=db.prepare(`SELECT s.sheet_id AS sheetId,s.title,s.kind,s.hidden,s.headers_json,
    (SELECT count(*) FROM feishu_rows r WHERE r.sheet_id=s.sheet_id) AS total FROM feishu_sheets s ORDER BY position`).all() as
    {sheetId:string;title:string;kind:string;hidden:number;headers_json:string;total:number}[];
  return {url:s.url,headerRow:s.header_row,nameColumn:s.name_column,profileColumn:s.profile_column,generation:s.generation,
    syncedUrl:s.synced_url,syncedAt:s.synced_at,title:s.title,headers:JSON.parse(s.headers_json) as string[],defaultSheetId:s.default_sheet_id,
    sortSourceKey:feishuSortSourceKey(s.workbook_key,s.synced_url),
    sheets:manifest.map(({headers_json,hidden,...info})=>({...info,headers:JSON.parse(headers_json) as string[],hidden:!!hidden})),
    receipt:s.receipt_json?JSON.parse(s.receipt_json):null,configured:credentialSource!=='none',credentialSource};
}
export async function withFeishuConnector(value:ReturnType<typeof feishuStatus>){
  const cli=await getFeishuCliStatus();
  return {...value,connector:{available:cli.installed,connected:cli.authorized,status:cli.message}};
}
interface SourceInput {generation?:unknown;url?:unknown;headerRow?:unknown;nameColumn?:unknown;profileColumn?:unknown;appId?:unknown;appSecret?:unknown}
function mappedColumn(value:unknown) {
  if(value===undefined)return '';
  if(typeof value!=='string' || value.length>512)throw err.validation('请填写工作表的列标题');
  return value.trim();
}
export function configureFeishuSource(db:Db,input:SourceInput) {
  const previous=source(db);
  if(input.generation!==previous.generation)throw err.state('来源设置已更新，请刷新后重新核对');
  const {url}=parseFeishuSource(input.url);
  const row=input.headerRow;
  if(typeof row!=='number'||!Number.isSafeInteger(row)||row<1||row>1000)throw err.validation('标题行必须是 1 至 1000 的整数');
  const name=mappedColumn(input.nameColumn),profile=mappedColumn(input.profileColumn);
  if(name && name===profile)throw err.validation('昵称和主页应使用不同的列');
  let staged:string|undefined;
  if(input.appId||input.appSecret) {
    if(typeof input.appId!=='string'||typeof input.appSecret!=='string')throw err.validation('更换凭据时请同时填写 App ID 和 App Secret');
    staged=storeFeishuCredentials(db.name,{appId:input.appId.trim(),appSecret:input.appSecret.trim()});
  }
  try {
    const result=db.prepare('UPDATE feishu_source SET url=?,header_row=?,name_column=?,profile_column=?,credential_ref=?,generation=generation+1 WHERE id=1 AND generation=?')
      .run(url,row,name,profile,staged??previous.credential_ref,previous.generation);
    if(!result.changes)throw err.state('来源设置已变化，请重新读取');
  } catch(error) {if(staged)discardUnusedFeishuCredentials(db.name,staged);throw error;}
  return feishuStatus(db);
}
const inFlight=new Set<Db>();
export const isFeishuSyncing=(db:Db)=>inFlight.has(db);
async function readSource(db:Db,s:SourceState,target:ReturnType<typeof parseFeishuSource>){
  const cli=await getFeishuCliStatus();
  // A saved tab may have been removed since the previous successful workbook read.
  const workbook=s.synced_url===s.url?{...target,sheetId:undefined}:target;
  if(cli.authorized)return readFeishuWorkbookWithCli(workbook);
  if(feishuCredentialSource(db.name,s.credential_ref)==='none')throw err.state(cli.message);
  return readFeishuWorkbook(workbook,loadFeishuCredentials(db.name,s.credential_ref));
}
export async function syncFeishuSource(db:Db,input:{generation?:unknown;allowEmpty?:unknown},reader?:typeof readFeishuSheet) {
  const s=source(db);
  if(input.generation!==s.generation)throw err.state('来源或同步结果已更新，请刷新后重试');
  if(!s.url)throw err.state('请先设置飞书工作表链接');
  if(inFlight.has(db))throw err.state('飞书数据正在更新，请稍后查看结果');
  const target=parseFeishuSource(s.url);
  inFlight.add(db);
  try {
    const snapshot=reader?await reader(target,loadFeishuCredentials(db.name,s.credential_ref)):await readSource(db,s,target);
    if(!db.open)throw err.state('工作空间已切换，请重新更新');
    if('sheets' in snapshot)applyFeishuWorkbook(db,s.generation,snapshot,{allowEmpty:input.allowEmpty===true});
    else applyFeishuSnapshot(db,s.generation,snapshot,{allowEmpty:input.allowEmpty===true});
    return feishuStatus(db);
  } finally {inFlight.delete(db);}
}
