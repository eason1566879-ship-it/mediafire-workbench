import {createHash,randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync,renameSync,readdirSync,statSync,unlinkSync} from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type {Db} from '../db/connection.js';
import {openDatabase,runMigrations,LATEST_SCHEMA_VERSION} from '../db/connection.js';
import {inflateSync} from 'node:zlib';
import {countAllTables} from './backup-service.js';
import {err} from '../domain/errors.js';
import {newId,nowIso} from '../domain/ids.js';
import {localDay,requireText,requestHash} from './rd1-core.js';

export function workspacePaths(dataDir:string){const root=path.resolve(dataDir);return {dataDir:root,dbPath:path.join(root,'creatordesk.sqlite'),assetDir:path.join(root,'assets'),backupDir:path.join(root,'backups'),stagingDir:path.join(root,'staging')};}
export type WorkspacePaths=ReturnType<typeof workspacePaths>;
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
function inside(root:string,name:string){if(!name||name.includes('\\')||name.includes(':')||name.split('/').some(s=>s==='..'||s==='.'||s===''))throw err.validation('文件路径无效');const target=path.resolve(root,name);if(!target.startsWith(path.resolve(root)+path.sep))throw err.validation('文件路径越界');return target;}
function setup(p:WorkspacePaths){for(const dir of [p.dataDir,p.assetDir,p.backupDir,p.stagingDir])mkdirSync(dir,{recursive:true});}
function completeImage(bytes:Buffer,mime:string){
 const invalid=()=>{throw err.validation('图片内容不完整或格式损坏，请重新导出图片');};
 const dimensions=(w:number,h:number)=>{if(!w||!h||w*h>40_000_000)invalid();};
 try{
  if(mime==='image/png'){
   let offset=8,header=false,end=false;const parts:Buffer[]=[];
   while(offset+12<=bytes.length){const length=bytes.readUInt32BE(offset),kind=bytes.toString('ascii',offset+4,offset+8);if(length>bytes.length-offset-12)invalid();
    if(!header){if(kind!=='IHDR'||length!==13)invalid();dimensions(bytes.readUInt32BE(offset+8),bytes.readUInt32BE(offset+12));header=true;}
    if(kind==='IDAT')parts.push(bytes.subarray(offset+8,offset+8+length));
    offset+=length+12;if(kind==='IEND'){if(length!==0||offset!==bytes.length)invalid();end=true;break;}
   }
   if(!end||!parts.length||!inflateSync(Buffer.concat(parts),{maxOutputLength:160_000_000}).length)invalid();
  }else if(mime==='image/jpeg'){
   let offset=2,frame=false,scan=false;
   while(offset+4<=bytes.length){if(bytes[offset]!==255)invalid();while(bytes[offset]===255)offset++;const marker=bytes[offset++];
    if(marker===217)break;const length=bytes.readUInt16BE(offset);if(length<2||offset+length>bytes.length)invalid();
    if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)){if(length<8)invalid();dimensions(bytes.readUInt16BE(offset+5),bytes.readUInt16BE(offset+3));frame=true;}
    offset+=length;if(marker===218){scan=offset<bytes.length-2;break;}
   }if(!frame||!scan)invalid();
  }else{
   if(bytes.readUInt32LE(4)+8!==bytes.length)invalid();let offset=12,frame=false;
   while(offset+8<=bytes.length){const kind=bytes.toString('ascii',offset,offset+4),length=bytes.readUInt32LE(offset+4);if(offset+8+length>bytes.length)invalid();
    if(kind==='VP8 '){if(length<10||bytes.toString('hex',offset+11,offset+14)!=='9d012a')invalid();dimensions(bytes.readUInt16LE(offset+14)&16383,bytes.readUInt16LE(offset+16)&16383);frame=true;}
    if(kind==='VP8L'){if(length<5||bytes[offset+8]!==47)invalid();const bits=bytes.readUInt32LE(offset+9);dimensions((bits&16383)+1,((bits>>>14)&16383)+1);frame=true;}
    offset+=8+length+(length%2);
   }if(offset!==bytes.length||!frame)invalid();
  }
 }catch{invalid();}
}
export function listAssets(db:Db,factId:string){return (db.prepare('SELECT * FROM case_assets WHERE fact_id=? ORDER BY rowid').all(factId) as Record<string,any>[]).map(a=>({...a,factId:a.fact_id,url:`/api/rd1/assets/${a.id}`}));}
export function assetFile(db:Db,p:WorkspacePaths,id:string){const row=db.prepare('SELECT * FROM case_assets WHERE id=?').get(id) as {path:string;mime:string;hash:string}|undefined;if(!row)throw err.notFound('图片不存在');const file=inside(p.assetDir,row.path);if(!existsSync(file)||hash(readFileSync(file))!==row.hash)throw err.state('图片缺失或损坏，请从备份恢复');return {file,mime:row.mime};}
export function uploadAsset(db:Db,p:WorkspacePaths,factId:string,bytes:Buffer){
 setup(p);const fact=db.prepare("SELECT id FROM resource_facts WHERE id=? AND kind='case' AND retracted_at IS NULL").get(factId);if(!fact)throw err.notFound('有效案例不存在');
 if(bytes.length>10*1024*1024||bytes.length<12)throw err.validation('图片大小须在10MB以内');
 let mime='',ext='';if(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&bytes.subarray(12,16).toString()==='IHDR'){mime='image/png';ext='png';}
 else if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255&&bytes[bytes.length-2]===255&&bytes[bytes.length-1]===217){mime='image/jpeg';ext='jpg';}
 else if(bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP'){mime='image/webp';ext='webp';}
 else throw err.validation('仅支持真实PNG、JPEG或WebP图片');
 completeImage(bytes,mime);
 const digest=hash(bytes),duplicate=db.prepare('SELECT * FROM case_assets WHERE fact_id=? AND hash=?').get(factId,digest) as Record<string,any>|undefined;
 if(duplicate)return {...duplicate,factId,url:`/api/rd1/assets/${duplicate.id}`};
 if((db.prepare('SELECT COUNT(*) n FROM case_assets WHERE fact_id=?').get(factId) as {n:number}).n>=6)throw err.validation('每案例最多6张图片');
 const id=newId('asset'),name=`${id}.${ext}`,target=inside(p.assetDir,name),staged=inside(p.stagingDir,`${id}.tmp`);
 writeFileSync(staged,bytes,{flag:'wx'});
 try{return db.transaction(()=>{renameSync(staged,target);db.prepare('INSERT INTO case_assets(id,fact_id,path,mime,size,hash) VALUES(?,?,?,?,?,?)').run(id,factId,name,mime,bytes.length,digest);return {id,factId,path:name,mime,size:bytes.length,hash:digest,url:`/api/rd1/assets/${id}`};})();}
 catch(e){if(existsSync(target))unlinkSync(target);if(existsSync(staged))unlinkSync(staged);throw e;}
}
interface AssetManifest {path:string;size:number;hash:string}
export interface WorkspaceManifest {formatVersion:string;createdAt:string;reason:string;schemaVersions:number[];checksum:string;recordCounts:Record<string,number>;assets:AssetManifest[]}
function readPackage(file:string):{manifest:WorkspaceManifest;dbBytes:Buffer;assets:{meta:AssetManifest;bytes:Buffer}[]} {
 if(!existsSync(file))throw err.notFound('备份不存在');
 if(statSync(file).size>1024*1024*1024)throw err.validation('备份文件过大');
 let zip:AdmZip;try{zip=new AdmZip(file);}catch{throw err.validation('备份包损坏');}
 const entries=zip.getEntries(),names=new Set<string>();let total=0;
 for(const entry of entries){if(entry.isDirectory)continue;inside('C:/rd1-validation-root',entry.entryName);if(names.has(entry.entryName))throw err.validation('备份包含重复路径');names.add(entry.entryName);total+=entry.header.size;if(total>2*1024*1024*1024)throw err.validation('备份解压规模超出限制');}
 const manifestEntry=zip.getEntry('manifest.json'),data=zip.getEntry('database.sqlite');if(!manifestEntry||!data)throw err.validation('备份缺少清单或数据库');
 if(manifestEntry.header.size>4*1024*1024)throw err.validation('备份清单过大');
 let manifest:WorkspaceManifest;try{manifest=JSON.parse(manifestEntry.getData().toString());}catch{throw err.validation('备份清单损坏');}
 manifest.formatVersion=String(manifest.formatVersion??(manifest as unknown as {backupVersion?:string}).backupVersion);
 if(!['1','2'].includes(manifest.formatVersion))throw err.validation('不支持的备份版本');
 if(!Array.isArray(manifest.schemaVersions)||manifest.schemaVersions.some(v=>!Number.isInteger(v)||v<1||v>LATEST_SCHEMA_VERSION))throw err.validation('备份来自较新版本，请升级程序后恢复');
 const dbBytes=data.getData();if(hash(dbBytes)!==manifest.checksum)throw err.validation('备份数据库校验失败');
 if(String(manifest.formatVersion)==='1')manifest.assets=[];
 if(!Array.isArray(manifest.assets))throw err.validation('媒体清单缺失');
 const assets=manifest.assets.map(meta=>{inside('C:/rd1-validation-root',meta.path);const entry=zip.getEntry('assets/'+meta.path);if(!entry)throw err.validation('备份缺少案例图片');const bytes=entry.getData();if(bytes.length!==meta.size||hash(bytes)!==meta.hash)throw err.validation('备份图片校验失败');return {meta,bytes};});
 const allowed=new Set(['manifest.json','database.sqlite',...manifest.assets.map(a=>'assets/'+a.path)]);
 if([...names].some(n=>!allowed.has(n)))throw err.validation('备份含未列入清单的文件');
 return {manifest,dbBytes,assets};
}
function backupPath(p:WorkspacePaths,id:string){if(!/^[a-zA-Z0-9_.-]+\.zip$/.test(id))throw err.validation('备份名称无效');return inside(p.backupDir,id);}
export function inspectWorkspaceBackup(p:WorkspacePaths,id:string){return readPackage(backupPath(p,id)).manifest;}
export function workspaceBackupFile(p:WorkspacePaths,id:string){readPackage(backupPath(p,id));return backupPath(p,id);}
export function receiveWorkspaceBackup(p:WorkspacePaths,bytes:Buffer){
 setup(p);if(bytes.length>512*1024*1024)throw err.validation('备份超过512MB，请将完整ZIP复制到备份目录后刷新');
 const id=`imported-${hash(bytes).slice(0,32)}.zip`,target=backupPath(p,id),temp=inside(p.stagingDir,`${randomUUID()}.zip`);
 writeFileSync(temp,bytes,{flag:'wx'});try{const manifest=readPackage(temp).manifest;if(!existsSync(target))renameSync(temp,target);else unlinkSync(temp);return {...manifest,id,name:id,path:target,counts:manifest.recordCounts};}catch(e){if(existsSync(temp))unlinkSync(temp);throw e;}
}
export function createWorkspaceBackup(db:Db,p:WorkspacePaths,reason='manual'){
 setup(p);const bytes=db.serialize();
 const hasAssets=!!db.prepare("SELECT name FROM sqlite_master WHERE name='case_assets'").get();
 const assets=hasAssets?(db.prepare('SELECT path,size,hash FROM case_assets ORDER BY path').all() as AssetManifest[]):[];
 const manifest:WorkspaceManifest={formatVersion:'2',createdAt:nowIso(),reason,schemaVersions:(db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as {version:number}[]).map(r=>r.version),checksum:hash(bytes),recordCounts:countAllTables(db),assets};
 const zip=new AdmZip();zip.addFile('database.sqlite',bytes);
 for(const asset of assets){const file=inside(p.assetDir,asset.path);if(!existsSync(file))throw err.state('案例图片缺失，完整备份未完成');const data=readFileSync(file);if(data.length!==asset.size||hash(data)!==asset.hash)throw err.state('案例图片损坏，完整备份未完成');zip.addFile('assets/'+asset.path,data);}
 zip.addFile('manifest.json',Buffer.from(JSON.stringify(manifest)));
 const id=`rd1-${reason}-${Date.now()}-${randomUUID().slice(0,8)}.zip`,target=backupPath(p,id),temp=inside(p.stagingDir,`${id}.tmp`);
 zip.writeZip(temp);readPackage(temp);renameSync(temp,target);
 return {...manifest,id,name:id,path:target,counts:manifest.recordCounts};
}
export function listWorkspaceBackups(p:WorkspacePaths){setup(p);return readdirSync(p.backupDir).filter(n=>n.endsWith('.zip')).flatMap(id=>{try{const manifest=inspectWorkspaceBackup(p,id);return [{...manifest,id,name:id,path:backupPath(p,id),counts:manifest.recordCounts}];}catch{return [];}}).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));}
const dailyCache=new Map<string,string>();
export function dailyWorkspaceBackup(db:Db,p:WorkspacePaths){
 if(dailyCache.get(p.dbPath)===localDay())return;
 const list=listWorkspaceBackups(p).filter(b=>b.reason==='daily');
 if(list.some(b=>localDay(new Date(b.createdAt))===localDay())){dailyCache.set(p.dbPath,localDay());return;}
 createWorkspaceBackup(db,p,'daily');
 dailyCache.set(p.dbPath,localDay());
 for(const old of listWorkspaceBackups(p).filter(b=>b.reason==='daily').slice(7))unlinkSync(backupPath(p,old.id));
}
interface RestoreJournal {phase:'prepared'|'switching'|'verified';oldDb:string;oldAssets:string;newDb:string;newAssets:string;hadAssets:boolean}
function journalFile(p:WorkspacePaths){return path.join(p.dataDir,'restore-journal.json');}
/** Before opening SQLite, recover a crashed switch. Keep all recovery copies for inspection. */
export function recoverWorkspace(p:WorkspacePaths){
 const journal=journalFile(p);if(!existsSync(journal))return;
 let state:RestoreJournal;try{state=JSON.parse(readFileSync(journal,'utf8'));}catch{throw err.state('恢复日志损坏，请保留目录并联系支持');}
 for(const file of [state.oldDb,state.oldAssets,state.newDb,state.newAssets])if(!path.resolve(file).startsWith(path.resolve(p.stagingDir)+path.sep))throw err.state('恢复日志路径校验失败');
 if(state.phase!=='verified'){
   if(existsSync(state.oldDb)){if(existsSync(p.dbPath))renameSync(p.dbPath,inside(p.stagingDir,`failed-${randomUUID()}.sqlite`));for(const suffix of ['-wal','-shm'])if(existsSync(p.dbPath+suffix))unlinkSync(p.dbPath+suffix);renameSync(state.oldDb,p.dbPath);}
   if(existsSync(state.oldAssets)){if(existsSync(p.assetDir))renameSync(p.assetDir,inside(p.stagingDir,`failed-assets-${randomUUID()}`));renameSync(state.oldAssets,p.assetDir);}
 }
 unlinkSync(journal);
}
export function restoreWorkspace(db:Db,p:WorkspacePaths,id:string,controller:{close():void;reopen():Db}){
 dailyCache.delete(p.dbPath);
 setup(p);if(existsSync(journalFile(p)))throw err.state('已有恢复任务，请先重启完成恢复');
 const bundle=readPackage(backupPath(p,id));
 const token=randomUUID(),newDb=inside(p.stagingDir,`${token}.sqlite`),newAssets=inside(p.stagingDir,`${token}-assets`);
 writeFileSync(newDb,bundle.dbBytes,{flag:'wx'});mkdirSync(newAssets);
 for(const {meta,bytes} of bundle.assets){const target=inside(newAssets,meta.path);mkdirSync(path.dirname(target),{recursive:true});writeFileSync(target,bytes,{flag:'wx'});}
 const verify=openDatabase(newDb);try{
  if(verify.pragma('integrity_check',{simple:true})!=='ok')throw err.validation('备份数据库完整性检查失败');
  const actualVersions=(verify.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as {version:number}[]).map(r=>r.version);
  if(JSON.stringify(actualVersions)!==JSON.stringify(bundle.manifest.schemaVersions)||actualVersions.some(v=>v>LATEST_SCHEMA_VERSION))throw err.validation('备份实际版本与清单不符');
  const before=countAllTables(verify);for(const [table,n]of Object.entries(bundle.manifest.recordCounts))if(before[table]!==n)throw err.validation('备份记录数量与清单不符');
  runMigrations(verify);
  if((verify.pragma('foreign_key_check') as unknown[]).length)throw err.validation('备份关系校验失败');
  const rows=verify.prepare('SELECT path,hash,size FROM case_assets').all() as AssetManifest[];
  if(rows.length!==bundle.assets.length||rows.some(r=>!bundle.assets.some(a=>a.meta.path===r.path&&a.meta.hash===r.hash&&a.meta.size===r.size)))throw err.validation('数据库与案例图片清单不一致');
 }finally{verify.close();}
 const safety=createWorkspaceBackup(db,p,'pre-restore');
 const state:RestoreJournal={phase:'prepared',oldDb:inside(p.stagingDir,`${token}-previous.sqlite`),oldAssets:inside(p.stagingDir,`${token}-previous-assets`),newDb,newAssets,hadAssets:existsSync(p.assetDir)};
 writeFileSync(journalFile(p),JSON.stringify(state));controller.close();
 try{
  state.phase='switching';writeFileSync(journalFile(p),JSON.stringify(state));
  renameSync(p.dbPath,state.oldDb);if(state.hadAssets)renameSync(p.assetDir,state.oldAssets);
  renameSync(newDb,p.dbPath);renameSync(newAssets,p.assetDir);
  const restored=controller.reopen();if(restored.pragma('integrity_check',{simple:true})!=='ok')throw err.state('恢复后完整性检查失败');
  state.phase='verified';writeFileSync(journalFile(p),JSON.stringify(state));unlinkSync(journalFile(p));
  return {success:true,safetyBackup:safety.id,counts:countAllTables(restored)};
 }catch(e){try{controller.close();}catch{}recoverWorkspace(p);controller.reopen();throw e;}
}
/** Restore receipts live outside the database being replaced; unknown outcomes never repeat a destructive restore. */
export function restoreWorkspaceOnce(db:Db,p:WorkspacePaths,id:string,key:string,controller:{close():void;reopen():Db}){
 requireText(key,'请求标识');if(key.length>200)throw err.validation('请求标识过长');setup(p);
 const file=inside(p.stagingDir,`restore-receipt-${requestHash(key)}.json`);
 type Receipt={backupId:string;status:'started'|'complete'|'failed';result?:ReturnType<typeof restoreWorkspace>};
 const persist=(value:Receipt)=>{const temp=file+'.tmp';writeFileSync(temp,JSON.stringify(value));renameSync(temp,file);};
 if(existsSync(file)){const previous=JSON.parse(readFileSync(file,'utf8')) as Receipt;if(previous.backupId!==id)throw err.state('相同请求标识不能用于不同备份');if(previous.status==='complete')return previous.result!;if(previous.status==='started')throw err.state('上次恢复结果尚未核对，请重启并检查当前资料与保护性备份，再重新发起恢复');}
 persist({backupId:id,status:'started'});try{const result=restoreWorkspace(db,p,id,controller);persist({backupId:id,status:'complete',result});return result;}catch(e){persist({backupId:id,status:'failed'});throw e;}
}
