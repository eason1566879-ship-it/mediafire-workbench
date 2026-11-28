import {createHash, randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync} from 'node:fs';
import {homedir} from 'node:os';
import path from 'node:path';
import {err} from '../domain/errors.js';

export interface FeishuCredentials {appId:string; appSecret:string}

function environment():FeishuCredentials|undefined {
  const appId=process.env.CREATORDESK_FEISHU_APP_ID?.trim();
  const appSecret=process.env.CREATORDESK_FEISHU_APP_SECRET?.trim();
  return appId && appSecret ? {appId,appSecret} : undefined;
}
function folder(workspace:string) {
  const id=createHash('sha256').update(path.resolve(workspace)).digest('hex');
  return path.join(process.env.LOCALAPPDATA || path.join(homedir(),'.local','share'),'CreatorDesk','feishu',id);
}
function file(workspace:string,ref:string) {
  if (!/^[a-f0-9-]{36}$/.test(ref)) throw err.state('请重新配置本机飞书凭据');
  return path.join(folder(workspace),ref+'.bin');
}
function protect(bytes:Buffer,decode:boolean):Buffer {
  if(process.platform!=='win32') throw err.state('请通过 CREATORDESK_FEISHU_APP_ID 和 CREATORDESK_FEISHU_APP_SECRET 配置应用凭据');
  const operation=decode?'Unprotect':'Protect';
  const command="$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; "+
    '$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); '+
    '[Console]::Write([Convert]::ToBase64String([System.Security.Cryptography.ProtectedData]::'+operation+
    '($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)))';
  const res=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],
    {windowsHide:true,input:bytes.toString('base64'),encoding:'utf8',timeout:15000,maxBuffer:65536});
  if(res.status!==0 || !res.stdout?.trim()) throw err.state('本机凭据保护不可用，请重新配置飞书应用或使用环境变量');
  return Buffer.from(res.stdout.trim(),'base64');
}
export function feishuCredentialSource(workspace:string,ref:string|null):'environment'|'local'|'none' {
  if(environment())return 'environment';
  return ref && existsSync(file(workspace,ref)) ? 'local':'none';
}
export function storeFeishuCredentials(workspace:string,credentials:FeishuCredentials):string {
  if(environment())throw err.state('当前使用环境变量中的飞书凭据，请在启动环境中更换');
  if(!/^cli_[A-Za-z0-9_-]{3,100}$/.test(credentials.appId) || !credentials.appSecret.trim() || credentials.appSecret.length>512)
    throw err.validation('请同时填写有效的 App ID 与 App Secret');
  const sealed=protect(Buffer.from(JSON.stringify(credentials),'utf8'),false);
  const ref=randomUUID();
  mkdirSync(folder(workspace),{recursive:true,mode:0o700});
  writeFileSync(file(workspace,ref),sealed,{flag:'wx',mode:0o600});
  return ref;
}
export function discardUnusedFeishuCredentials(workspace:string,ref:string) {
  const location=file(workspace,ref);
  if(existsSync(location))unlinkSync(location);
}
export function loadFeishuCredentials(workspace:string,ref:string|null):FeishuCredentials {
  const env=environment();
  if(env)return env;
  if(!ref || !existsSync(file(workspace,ref)))throw err.state('请先配置飞书应用凭据，并授予目标工作表读取权限');
  try {
    const result=JSON.parse(protect(readFileSync(file(workspace,ref)),true).toString('utf8')) as FeishuCredentials;
    if(typeof result.appId==='string' && typeof result.appSecret==='string' && result.appSecret)return result;
  } catch {/* Never return provider or operating system details containing credentials. */}
  throw err.state('本机无法读取飞书应用凭据，请重新配置');
}
