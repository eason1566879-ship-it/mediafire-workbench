import { spawn } from 'node:child_process';
import { getFeishuCliStatus, resolveFeishuCli } from './feishu-cli.js';

type Connection = { authorizationUrl?: string; setupUrl?: string; message: string };
const missingCli:Connection={message:'请先安装飞书官方 CLI，再连接飞书账号。'};
const setup:Connection={
  setupUrl:'https://open.feishu.cn/app',
  message:'飞书 CLI 的应用配置需要检查。打开飞书应用设置，创建或选择要使用的应用。将该应用绑定到本机官方 CLI 后，回来点「连接飞书」授权账号。',
};
const failed:Connection={message:'未能取得飞书授权链接。请检查网络和本机官方 CLI 的应用配置，再次连接。'};
const expired:Connection={message:'飞书授权请求已超时，请再次连接。'};
const outputLimit=32*1024;

function launchLogin(executable:string){
  return spawn(executable,['auth','login','--scope','wiki:node:read sheets:spreadsheet:read','--json'],{
    stdio:['ignore','pipe','pipe'],shell:false,windowsHide:true,
    env:{...process.env,NO_COLOR:'1',LARKSUITE_CLI_NO_UPDATE_NOTIFIER:'1',LARKSUITE_CLI_NO_SKILLS_NOTIFIER:'1'},
  });
}

function verificationUrl(value:unknown):string|undefined {
  if(typeof value!=='string'||value.length>4096||/[\s\\]/.test(value))return;
  try{
    const url=new URL(value);
    if(url.protocol!=='https:'||url.username||url.password||url.port||url.hash||
      !/(^|\.)(feishu\.cn|larksuite\.com)$/.test(url.hostname))return;
    for(const key of url.searchParams.keys())if(/^(?:device_code|(?:access|refresh|tenant_access|app_access|id)_token|app_secret|client_secret)$/i.test(key))return;
    return url.href;
  }catch{return;}
}

function configurationError(text:string){
  try{
    const error=JSON.parse(text)?.error;
    return ['configuration','config'].includes(error?.type)||['config_missing','not_configured','missing_config','app_not_configured'].includes(error?.subtype);
  }catch{return false;}
}

/** The official process owns the device code, token polling and local credential store. */
export function createFeishuConnection(deps={resolve:resolveFeishuCli,status:getFeishuCliStatus,launch:launchLogin}){
  let active:{response:Promise<Connection>}|undefined;
  return function start():Promise<Connection>{
    if(active)return active.response;
    const finish=()=>{if(active===session)active=undefined;};
    const session={response:Promise.resolve().then(async ():Promise<Connection>=>{
      const executable=deps.resolve();
      if(!executable){finish();return missingCli;}
      const status=await deps.status({executable});
      if(status.authorized){finish();return {message:status.message};}
      if(!status.installed){finish();return missingCli;}
      return new Promise<Connection>(resolve=>{
        const child=deps.launch(executable);
        let out='',stderr='',shown=false,closed=false;
        let timer=setTimeout(()=>stop(expired),20_000);
        timer.unref();
        const onExit=()=>{child.kill();};
        process.once('exit',onExit);
        function close(reply:Connection){
          if(closed)return;
          closed=true;clearTimeout(timer);process.off('exit',onExit);out='';stderr='';finish();resolve(reply);
        }
        function stop(reply:Connection){
          if(!closed){child.kill();close(reply);}
        }
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stderr.on('data',(chunk:string)=>{
          if(closed||shown)return;
          if(stderr.length+chunk.length>outputLimit){stop(failed);return;}
          stderr+=chunk;
        });
        child.stdout.on('data',(chunk:string)=>{
          if(closed||shown)return;
          if(out.length+chunk.length>outputLimit){stop(failed);return;}
          out+=chunk;
          const end=out.indexOf('\n');
          if(end<0)return;
          // The CLI encodes one compact event before starting its blocking token poll.
          let event;
          try{event=JSON.parse(out.slice(0,end));}catch{return;}
          if(event?.event!=='device_authorization')return;
          const authorizationUrl=verificationUrl(event.verification_uri_complete);
          if(!authorizationUrl){stop(failed);return;}
          const seconds=Number.isInteger(event.expires_in)&&event.expires_in>0?Math.min(event.expires_in,900):600;
          shown=true;out='';stderr='';clearTimeout(timer);
          timer=setTimeout(()=>stop(expired),seconds*1000);timer.unref();
          resolve({authorizationUrl,message:'请在飞书官方页面确认授权，完成后返回工作台刷新连接状态。'});
        });
        child.once('error',()=>close(failed));
        child.once('close',()=>close(configurationError(stderr)||configurationError(out)?setup:failed));
      });
    }).catch(()=>{finish();return failed;})};
    active=session;
    return session.response;
  };
}

export const startFeishuConnection=createFeishuConnection();
