/* Local launcher. It only controls the instance authenticated by its own random token. */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..'),preview=process.argv.includes('--preview'),stop=process.argv[2]==='stop';
const stateDir=path.join(root,'output','rd1-launcher');fs.mkdirSync(stateDir,{recursive:true});
const stateFile=path.join(stateDir,preview?'preview.json':'formal.json');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function health(port){try{const r=await fetch(`http://127.0.0.1:${port}/api/health`,{signal:AbortSignal.timeout(1500)});return r.ok?await r.json():null;}catch{return null;}}
function open(url){if(process.argv.includes('--no-browser'))return;cp.spawn('powershell.exe',['-NoProfile','-Command',`Start-Process '${url}'`],{windowsHide:true,stdio:'ignore'}).unref();}
async function main(){
 const saved=fs.existsSync(stateFile)?JSON.parse(fs.readFileSync(stateFile,'utf8')):null;
 if(stop){if(!saved){console.log('没有由此入口启动的实例。');return;}const live=await health(saved.port);if(!live||live.instanceId!==saved.instanceId){console.log('此实例已停止；不会停止其他服务。');return;}
  const response=await fetch(`http://127.0.0.1:${saved.port}/api/rd1/control/stop`,{method:'POST',headers:{'X-CreatorDesk-Control':saved.token},signal:AbortSignal.timeout(5000)});if(!response.ok)throw Error('停止校验失败，未停止其他进程。');for(let i=0;i<30;i++){if(!(await health(saved.port))){fs.unlinkSync(stateFile);console.log('MediaFire 已安全停止。');return;}await sleep(200);}throw Error('仍在完成请求，请稍后再次停止。');
 }
 if(saved){const live=await health(saved.port);if(live?.instanceId===saved.instanceId){console.log('MediaFire 已在运行：'+`http://127.0.0.1:${saved.port}`);open(`http://127.0.0.1:${saved.port}`);return;}}
 const port=Number(process.env.CREATORDESK_LAUNCH_PORT||(preview?4311:3100));if(!Number.isInteger(port)||port<1024||port>65535)throw Error('启动端口无效');if(await health(port))throw Error(`端口 ${port} 已有服务，请先确认并停止原服务。`);
 const dataDir=path.resolve(process.env.CREATORDESK_DATA_DIR||path.join(root,preview?'output/rd1-preview':'data'));
 if(!fs.existsSync(path.join(root,'node_modules')))throw Error('缺少本地依赖。请先在项目目录安装依赖后再启动。');
 const temp=path.join(root,'output','rd1-temp');fs.mkdirSync(temp,{recursive:true});
 if(!fs.existsSync(path.join(root,'apps/web/dist/index.html'))||!fs.existsSync(path.join(root,'apps/server/dist/index.js'))){console.log('正在构建本地程序…');const result=cp.spawnSync(process.env.ComSpec||'cmd.exe',['/d','/s','/c','npm.cmd run build'],{cwd:root,stdio:'inherit',windowsHide:true,env:{...process.env,TEMP:temp,TMP:temp}});if(result.status!==0)throw Error('构建失败，请保留上方错误信息。');}
 const instanceId=crypto.randomUUID(),token=crypto.randomBytes(32).toString('hex'),logPath=path.join(stateDir,`${preview?'preview':'formal'}.log`),log=fs.openSync(logPath,'a');
 const child=cp.spawn(process.execPath,[path.join(root,'apps/server/dist/index.js')],{cwd:root,detached:true,windowsHide:true,stdio:['ignore',log,log],env:{...process.env,HOST:'127.0.0.1',PORT:String(port),CREATORDESK_DATA_DIR:dataDir,CREATORDESK_INSTANCE_ID:instanceId,CREATORDESK_CONTROL_TOKEN:token,CREATORDESK_PREVIEW:preview?'1':'0'}});child.unref();fs.closeSync(log);
 for(let i=0;i<60;i++){const live=await health(port);if(live?.instanceId===instanceId){fs.writeFileSync(stateFile,JSON.stringify({pid:child.pid,port,instanceId,token,dataDir}));console.log(`MediaFire ${preview?'隔离体验空间':'本地工作空间'}已启动：http://127.0.0.1:${port}\n数据保存在：${dataDir}`);open(`http://127.0.0.1:${port}`);return;}await sleep(250);}
 const lines=fs.readFileSync(logPath,'utf8').split(/\r?\n/).slice(-16).join('\n');throw Error('启动未完成。旧版数据不会自动升级。错误记录：'+logPath+'\n'+lines);
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
