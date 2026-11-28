import {it,expect,describe} from 'vitest';
import {mkdtempSync,readFileSync,rmSync,writeFileSync,mkdirSync,existsSync,renameSync,unlinkSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openDatabase,runMigrations,type Db} from '../src/db/connection.js';
import {createCreator} from '../src/services/creator-service.js';
import {saveFact} from '../src/services/rd1-resources.js';
import {workspacePaths,uploadAsset,createWorkspaceBackup,inspectWorkspaceBackup,restoreWorkspace,recoverWorkspace,restoreWorkspaceOnce,receiveWorkspaceBackup} from '../src/services/rd1-storage.js';
import {createBackup} from '../src/services/backup-service.js';
import AdmZip from 'adm-zip';
import {createHash} from 'node:crypto';
import {MIGRATION_001_SQL,MIGRATION_001_NAME} from '../src/db/migrations/001_init.js';
import {MIGRATION_002_SQL,MIGRATION_002_NAME} from '../src/db/migrations/002_extended.js';
import {MIGRATION_003_SQL,MIGRATION_003_NAME} from '../src/db/migrations/003_reference_quotes.js';
import {MIGRATION_004_SQL,MIGRATION_004_NAME} from '../src/db/migrations/004_perf_indexes.js';
const pngFixture=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=','base64');
function isolated(){
 const dir=mkdtempSync(path.join(tmpdir(),'rd1-storage-fault-')),paths=workspacePaths(dir);let db=openDatabase(paths.dbPath);runMigrations(db);
 const creator=createCreator(db,{displayName:'恢复前原有达人'}),fact=saveFact(db,{kind:'case',creatorId:creator.id,title:'本地案例',sources:[{note:'脱敏故障验收'}],idempotencyKey:'fixture-fact'}),asset=uploadAsset(db,paths,fact.id,pngFixture);
 const controller={close(){if(db.open)db.close();},reopen(){db=openDatabase(paths.dbPath);return db;}};
 return {dir,paths,creator,fact,asset,controller,get db(){return db;},cleanup(){controller.close();const resolved=path.resolve(dir);if(!resolved.startsWith(path.resolve(tmpdir())+path.sep))throw new Error('Unsafe temporary cleanup');rmSync(resolved,{recursive:true,force:true});}};
}
function alteredBackup(f:ReturnType<typeof isolated>,edit:(zip:AdmZip,manifest:any)=>void){const backup=createWorkspaceBackup(f.db,f.paths),zip=new AdmZip(backup.path),manifest=JSON.parse(zip.readAsText('manifest.json'));edit(zip,manifest);zip.updateFile('manifest.json',Buffer.from(JSON.stringify(manifest)));const id='changed-'+Date.now()+'.zip';zip.writeZip(path.join(f.paths.backupDir,id));return id;}
function assertUnchanged(f:ReturnType<typeof isolated>,before:Buffer){expect(f.db.serialize()).toEqual(before);expect(readFileSync(path.join(f.paths.assetDir,f.asset.path))).toEqual(pngFixture);}

describe('RD1 restore validation and recovery fault matrix',()=>{
 it('keeps a restore receipt outside the replaced DB and does not erase later edits on retry',()=>{
  const f=isolated();try{const backup=createWorkspaceBackup(f.db,f.paths);const imported=receiveWorkspaceBackup(f.paths,readFileSync(backup.path));expect(imported.recordCounts.creators).toBe(1);
   const first=restoreWorkspaceOnce(f.db,f.paths,imported.id,'one-restore',f.controller);createCreator(f.db,{displayName:'恢复后新增'});
   expect(restoreWorkspaceOnce(f.db,f.paths,imported.id,'one-restore',f.controller)).toEqual(first);expect(f.db.prepare('SELECT count(*) n FROM creators').get()).toEqual({n:2});
   expect(()=>restoreWorkspaceOnce(f.db,f.paths,backup.id,'one-restore',f.controller)).toThrow();
  }finally{f.cleanup();}
 });
 it.each(['broken_zip','db_checksum','missing_media','media_checksum','path_traversal','future_schema','record_counts','unlisted_file','manifest_db_media_mismatch'] as const)('rejects %s before closing the live DB or replacing assets',(fault)=>{
  const f=isolated();try{
   const id=alteredBackup(f,(zip,m)=>{
    if(fault==='db_checksum')zip.updateFile('database.sqlite',Buffer.from('invalid-sqlite'));
    if(fault==='missing_media')zip.deleteFile('assets/'+f.asset.path);
    if(fault==='media_checksum')zip.updateFile('assets/'+f.asset.path,Buffer.from('corrupted'));
    if(fault==='path_traversal')m.assets[0].path='../outside.png';
    if(fault==='future_schema')m.schemaVersions=[1,2,3,4,5,99];
    if(fault==='record_counts')m.recordCounts.creators=99;
    if(fault==='unlisted_file')zip.addFile('hidden.txt',Buffer.from('unlisted'));
    if(fault==='manifest_db_media_mismatch'){zip.deleteFile('assets/'+f.asset.path);m.assets=[];}
   });
   if(fault==='broken_zip')writeFileSync(path.join(f.paths.backupDir,id),Buffer.from('not a zip'));
   const before=f.db.serialize();let closes=0;
   expect(()=>restoreWorkspace(f.db,f.paths,id,{close(){closes++;f.controller.close();},reopen:f.controller.reopen})).toThrow();expect(closes).toBe(0);assertUnchanged(f,before);expect(existsSync(path.join(f.paths.dataDir,'restore-journal.json'))).toBe(false);
  }finally{f.cleanup();}
 });
 it('refuses a restore if the current workspace cannot first make a complete safety backup',()=>{
  const f=isolated();try{const backup=createWorkspaceBackup(f.db,f.paths);const before=f.db.serialize();unlinkSync(path.join(f.paths.assetDir,f.asset.path));let closes=0;expect(()=>restoreWorkspace(f.db,f.paths,backup.id,{close(){closes++;f.controller.close();},reopen:f.controller.reopen})).toThrow();expect(closes).toBe(0);expect(f.db.serialize()).toEqual(before);expect(existsSync(path.join(f.paths.dataDir,'restore-journal.json'))).toBe(false);writeFileSync(path.join(f.paths.assetDir,f.asset.path),pngFixture);}finally{f.cleanup();}
 });
 it('rolls both DB and media back if opening the switched database fails once',()=>{
  const f=isolated();try{const backup=createWorkspaceBackup(f.db,f.paths);const added=createCreator(f.db,{displayName:'备份之后的重要新增'});const fact=saveFact(f.db,{kind:'case',creatorId:added.id,title:'新增案例',sources:[{note:'隔离新增'}],idempotencyKey:'later-fact'});const second=uploadAsset(f.db,f.paths,fact.id,pngFixture);let opens=0;
   expect(()=>restoreWorkspace(f.db,f.paths,backup.id,{close:f.controller.close,reopen(){opens++;if(opens===1)throw new Error('injected first reopen failure');return f.controller.reopen();}})).toThrow('injected first reopen failure');
   expect(opens).toBe(2);expect(f.db.prepare('SELECT display_name FROM creators WHERE id=?').get(added.id)).toEqual({display_name:'备份之后的重要新增'});expect(f.db.prepare('SELECT count(*) n FROM case_assets').get()).toEqual({n:2});expect(readFileSync(path.join(f.paths.assetDir,second.path))).toEqual(pngFixture);expect(readFileSync(path.join(f.paths.assetDir,f.asset.path))).toEqual(pngFixture);expect(f.db.pragma('integrity_check',{simple:true})).toBe('ok');expect(f.db.pragma('foreign_key_check')).toEqual([]);expect(existsSync(path.join(f.paths.dataDir,'restore-journal.json'))).toBe(false);
  }finally{f.cleanup();}
 });
 it('reads and restores a real backupVersion 1 archive produced by the shipped old backup writer',()=>{
  const f=isolated();let old:Db|undefined;try{
   const oldFile=path.join(f.dir,'old-v4.sqlite');old=openDatabase(oldFile);old.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,applied_at TEXT NOT NULL)');
   [[MIGRATION_001_NAME,MIGRATION_001_SQL],[MIGRATION_002_NAME,MIGRATION_002_SQL],[MIGRATION_003_NAME,MIGRATION_003_SQL],[MIGRATION_004_NAME,MIGRATION_004_SQL]].forEach(([name,sql],i)=>{old!.exec(sql);old!.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(i+1,name,'2026-10-19');});
   const legacyCreator=createCreator(old,{displayName:'旧版备份达人',accounts:[{platform:'xiaohongshu',platformUserId:'000099999999999999',nickname:'旧账号'}]});
   const backup=createBackup(old,{backupDir:f.paths.backupDir,reason:'legacy-v1-test'});expect(new AdmZip(backup.path).readAsText('manifest.json')).toContain('"backupVersion": "1"');old.close();old=undefined;
   const id=path.basename(backup.path);expect(inspectWorkspaceBackup(f.paths,id).formatVersion).toBe('1');
   restoreWorkspace(f.db,f.paths,id,f.controller);expect(f.db.prepare('SELECT display_name FROM creators WHERE id=?').get(legacyCreator.id)).toEqual({display_name:'旧版备份达人'});expect(f.db.prepare('SELECT version FROM schema_migrations ORDER BY version').all()).toEqual([1,2,3,4,5,6,7,8,9,10,11,12,13,14,15].map(version=>({version})));expect(f.db.prepare('SELECT namespace,platform_user_id FROM platform_accounts').get()).toEqual({namespace:'legacy_unknown',platform_user_id:'000099999999999999'});expect(f.db.prepare('SELECT count(*) n FROM case_assets').get()).toEqual({n:0});expect(readdirSync(f.paths.assetDir)).toEqual([]);expect(f.db.pragma('foreign_key_check')).toEqual([]);
  }finally{if(old?.open)old.close();f.cleanup();}
 });
 it.each(['prepared','db_moved','assets_moved','new_db_moved','new_assets_moved','verified'] as const)('recovers a process interruption at %s without mixing old DB and new assets',(phase)=>{
  const f=isolated();try{
   const oldDb=path.join(f.paths.stagingDir,'old.sqlite'),oldAssets=path.join(f.paths.stagingDir,'old-assets'),newDb=path.join(f.paths.stagingDir,'new.sqlite'),newAssets=path.join(f.paths.stagingDir,'new-assets');
   writeFileSync(newDb,f.db.serialize());const staged=openDatabase(newDb);staged.prepare('UPDATE creators SET display_name=? WHERE id=?').run('恢复目标版本',f.creator.id);staged.close();mkdirSync(newAssets);writeFileSync(path.join(newAssets,'new-marker.txt'),'new assets');
   f.controller.close();const journal={phase:phase==='prepared'?'prepared':phase==='verified'?'verified':'switching',oldDb,oldAssets,newDb,newAssets,hadAssets:true};writeFileSync(path.join(f.paths.dataDir,'restore-journal.json'),JSON.stringify(journal));
   if(phase!=='prepared')renameSync(f.paths.dbPath,oldDb);
   if(['assets_moved','new_db_moved','new_assets_moved','verified'].includes(phase))renameSync(f.paths.assetDir,oldAssets);
   if(['new_db_moved','new_assets_moved','verified'].includes(phase))renameSync(newDb,f.paths.dbPath);
   if(['new_assets_moved','verified'].includes(phase))renameSync(newAssets,f.paths.assetDir);
   recoverWorkspace(f.paths);f.controller.reopen();expect(existsSync(path.join(f.paths.dataDir,'restore-journal.json'))).toBe(false);
   if(phase==='verified'){expect(f.db.prepare('SELECT display_name FROM creators WHERE id=?').get(f.creator.id)).toEqual({display_name:'恢复目标版本'});expect(readFileSync(path.join(f.paths.assetDir,'new-marker.txt'),'utf8')).toBe('new assets');}
   else {expect(f.db.prepare('SELECT display_name FROM creators WHERE id=?').get(f.creator.id)).toEqual({display_name:'恢复前原有达人'});expect(readFileSync(path.join(f.paths.assetDir,f.asset.path))).toEqual(pngFixture);expect(existsSync(path.join(f.paths.assetDir,'new-marker.txt'))).toBe(false);}
   expect(f.db.pragma('integrity_check',{simple:true})).toBe('ok');expect(f.db.pragma('foreign_key_check')).toEqual([]);
  }finally{f.cleanup();}
 });
 it('rejects a tampered recovery journal before touching the live workspace',()=>{
  const f=isolated();try{const before=f.db.serialize(),outside=path.join(f.dir,'outside.sqlite');writeFileSync(outside,'sentinel');writeFileSync(path.join(f.paths.dataDir,'restore-journal.json'),JSON.stringify({phase:'switching',oldDb:outside,oldAssets:f.paths.stagingDir,newDb:f.paths.stagingDir,newAssets:f.paths.stagingDir,hadAssets:true}));expect(()=>recoverWorkspace(f.paths)).toThrow();assertUnchanged(f,before);expect(readFileSync(outside,'utf8')).toBe('sentinel');}finally{f.cleanup();}
 });
 it('rejects a database carrying an undeclared newer migration even when ZIP hashes and counts match',()=>{
  const f=isolated();try{const id=alteredBackup(f,(zip,m)=>{const file=path.join(f.paths.stagingDir,'future-schema.sqlite');writeFileSync(file,zip.readFile('database.sqlite')!);const newer=openDatabase(file);newer.prepare('INSERT INTO schema_migrations(version,name,applied_at) VALUES(?,?,?)').run(99,'future-release','2030-01-01');const bytes=newer.serialize();newer.close();zip.updateFile('database.sqlite',bytes);m.checksum=createHash('sha256').update(bytes).digest('hex');m.recordCounts.schema_migrations=8;});
   const before=f.db.serialize();let closes=0;expect(()=>restoreWorkspace(f.db,f.paths,id,{close(){closes++;f.controller.close();},reopen:f.controller.reopen})).toThrow();expect(closes).toBe(0);assertUnchanged(f,before);
  }finally{f.cleanup();}
 });
 it('rejects incomplete image payloads even if their header imitates an allowed format',()=>{
  const f=isolated();try{const before=(f.db.prepare('SELECT count(*) n FROM case_assets').get() as {n:number}).n;expect(()=>uploadAsset(f.db,f.paths,f.fact.id,pngFixture.subarray(0,24))).toThrow();expect(f.db.prepare('SELECT count(*) n FROM case_assets').get()).toEqual({n:before});}finally{f.cleanup();}
 });
});
it('round trips DB and validated media together; corrupt package leaves original untouched',()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'cd-rd1-storage-')),paths=workspacePaths(dir);
 let db=openDatabase(paths.dbPath);runMigrations(db);
 try {
  const c=createCreator(db,{displayName:'图片测试'});
  const fact=saveFact(db,{kind:'case',creatorId:c.id,title:'案例',sources:[{note:'虚构验收'}],idempotencyKey:'fact'});
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=','base64');
  const asset=uploadAsset(db,paths,fact.id,png);
  const backup=createWorkspaceBackup(db,paths,'manual');
  expect(inspectWorkspaceBackup(paths,backup.id).assets).toHaveLength(1);
  createCreator(db,{displayName:'备份后新增'});
  restoreWorkspace(db,paths,backup.id,{close:()=>db.close(),reopen:()=>{db=openDatabase(paths.dbPath);return db;}});
  expect(db.prepare('SELECT count(*) n FROM creators').get()).toEqual({n:1});
  expect(readFileSync(path.join(paths.assetDir,asset.path))).toEqual(png);
  expect(()=>uploadAsset(db,paths,fact.id,Buffer.from('not-an-image'))).toThrow();
  expect(()=>inspectWorkspaceBackup(paths,'../escape.zip')).toThrow();
 }finally{db.close();if(path.resolve(dir).startsWith(path.resolve(tmpdir())+path.sep))rmSync(dir,{recursive:true,force:true});}
});
