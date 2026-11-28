import {it,expect} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {cpus,totalmem,release,platform} from 'node:os';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {randomUUID} from 'node:crypto';
import {openDatabase,runMigrations} from '../src/db/connection.js';
import {listResources} from '../src/services/rd1-resources.js';
import {getWorkbench,listCooperations,listProjects,recordFollowup,getCooperation} from '../src/services/rd1-projects.js';
import {createImportJob,configureImportJob,previewImportJob,commitImportJob} from '../src/services/rd1-import.js';
import {saveQuote,adoptQuote,confirm,exportData,exportWorkbook} from '../src/services/rd1-commerce.js';
import ExcelJS from 'exceljs';
import {freshTestDb} from './helpers.js';
import {saveResource,resolveIdentity} from '../src/services/rd1-identity.js';

it('W4 resolves a known profile identity even when the stored account uses another namespace',()=>{
  const env=freshTestDb();try{
    const first=saveResource(env.db,{displayName:'Synthetic alias identity',accounts:[{platform:'xiaohongshu',namespace:'pgy_id',platformUserId:'0000123',profileUrl:'https://www.xiaohongshu.com/user/profile/synthetic-stable-user'}],idempotencyKey:randomUUID()});
    const match=resolveIdentity(env.db,{platform:'xiaohongshu',namespace:'user_id',platformUserId:'synthetic-stable-user',profileUrl:'https://www.xiaohongshu.com/user/profile/synthetic-stable-user?source=other',displayName:'Renamed synthetic account'});
    expect(match.matches).toEqual([first.id]);
    expect(()=>saveResource(env.db,{displayName:'Renamed synthetic account',accounts:[{platform:'xiaohongshu',namespace:'user_id',platformUserId:'synthetic-stable-user',profileUrl:'https://www.xiaohongshu.com/user/profile/synthetic-stable-user?source=other'}],idempotencyKey:randomUUID()})).toThrow();
  }finally{env.cleanup();}
});

// Explicit opt-in: this scale fixture never touches the configured application DB.
it.skipIf(process.env.RD1_ACCEPTANCE_PERF!=='1')('W4 independent T26 service scale samples',()=>{
  const evidence=path.resolve(process.cwd(),'../../evidence/rd1-validation');
  mkdirSync(evidence,{recursive:true});
  const base=mkdtempSync(path.join(evidence,'w4-perf-workspace-'));
  for(const sub of ['assets','backups','staging'])mkdirSync(path.join(base,sub));
  const db=openDatabase(path.join(base,'creatordesk.sqlite'));
  const stamp='2026-10-25T00:00:00.000Z';
  const samples:Record<string,{milliseconds:number[],p95Ms:number,rows:number}>= {};
  const measure=(name:string,fn:()=>unknown)=>{
    const times:number[]=[];let result:any;
    for(let n=0;n<10;n++){const start=performance.now();result=fn();times.push(performance.now()-start);}
    samples[name]={milliseconds:times,p95Ms:[...times].sort((a,b)=>a-b)[9],rows:Array.isArray(result)?result.length:result?.counts?['overdue','today','unscheduled','upcoming'].reduce((n,key)=>n+result[key].length,0):result?.items?.length??result?.total??0};
    writeFileSync(path.join(evidence,'w4-performance-progress.json'),JSON.stringify({base,samples},null,2));
  };
  try{
    runMigrations(db);
    db.transaction(()=>{
      const c=db.prepare('INSERT INTO creators(id,display_name,tags,created_at,updated_at) VALUES(?,?,?,?,?)');
      const a=db.prepare('INSERT INTO platform_accounts(id,creator_id,platform,namespace,platform_user_id,nickname,followers,followers_observed_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)');
      const p=db.prepare('INSERT INTO projects(id,name,created_at,updated_at) VALUES(?,?,?,?)');
      const o=db.prepare('INSERT INTO opportunities(id,project_id,creator_id,created_at,updated_at) VALUES(?,?,?,?,?)');
      const d=db.prepare('INSERT INTO deliverables(id,opportunity_id,cooperation_id,account_id,content_type,quantity,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)');
      const next=db.prepare('INSERT INTO next_actions(id,opportunity_id,cooperation_id,text,due_at,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)');
      for(let i=0;i<10000;i++){c.run(`w4-c${i}`,`验收达人${i}`,JSON.stringify([i%2?'美妆':'生活']),stamp,stamp);for(let j=0;j<2;j++)a.run(`w4-a${i}-${j}`,`w4-c${i}`,j?'douyin':'xiaohongshu','user_id',String(i).padStart(8,'0'),`验收账号${i}-${j}`,i*100+j,'2026-10-25',stamp,stamp);}
      for(let i=0;i<50;i++){p.run(`w4-p${i}`,`验收项目${i}`,stamp,stamp);for(let j=0;j<500;j++){const id=`w4-o${i}-${j}`,creator=(i*500+j)%10000;o.run(id,`w4-p${i}`,`w4-c${creator}`,stamp,stamp);d.run(`w4-d${i}-${j}`,id,`co_${id}`,`w4-a${creator}-0`,'image_text',1,stamp,stamp);if(j%4!==0)next.run(`w4-next${i}-${j}`,id,`co_${id}`,'核对本次报价',j%4===1?'2026-10-24':j%4===2?'2026-10-25':'2026-10-26','todo',stamp,stamp);}}
    }).immediate();
    expect((db.prepare('SELECT COUNT(*) n FROM opportunities').get() as {n:number}).n).toBe(25000);
    measure('resourcesFirstPage',()=>listResources(db));
    measure('resourcesPage2',()=>listResources(db,{page:2,pageSize:30}));
    measure('resourcesSearchFilter',()=>listResources(db,{q:'验收达人9',platform:'xiaohongshu',minFollowers:500000,tag:'美妆'}));
    measure('projects',()=>listProjects(db));
    measure('project500Cooperations',()=>listCooperations(db,'w4-p0'));
    measure('workbench25000Cooperations',()=>getWorkbench(db,'2026-10-25'));
    measure('workbenchUnscheduledPage1',()=>getWorkbench(db,'2026-10-25',{bucket:'unscheduled',page:1,pageSize:50}));
    measure('workbenchOverduePage2',()=>getWorkbench(db,'2026-10-25',{bucket:'overdue',page:2,pageSize:50}));
    measure('ordinaryFollowupSave',()=>{const coop=getCooperation(db,'co_w4-o0-0');return recordFollowup(db,coop.id,{version:coop.version,summary:'合成性能验收',actionDecision:'keep',idempotencyKey:randomUUID()});});
    expect(samples.workbenchUnscheduledPage1.rows).toBe(50);
    expect(samples.workbenchOverduePage2.rows).toBe(50);
    for(const [name,sample] of Object.entries(samples))expect(sample.p95Ms, name).toBeLessThan(name==='resourcesSearchFilter'||name==='ordinaryFollowupSave'?1000:2000);
    const report={date:new Date().toISOString(),kind:'service benchmarks only, no browser/network latency',environment:{cpu:cpus()[0]?.model,cores:cpus().length,totalMemoryGiB:totalmem()/1024**3,system:platform(),release:release(),node:process.version,browser:'not used'},workspace:base,scale:{creators:10000,accounts:20000,projects:50,opportunities:25000,perProject:500,cooperations:25000,deliverables:25000},samples,thresholds:{firstListMs:2000,filterMs:1000,saveMs:1000},separateReport:'w4-import-export-performance.json',unverified:['Browser first actionable paint','Real office hardware comparison']};
    writeFileSync(path.join(evidence,'w4-performance.json'),JSON.stringify(report,null,2));
  } finally {db.close();}
},240000);

it.skipIf(process.env.RD1_ACCEPTANCE_EXTENDED!=='1')('W4 real XLSX 10000-row import and 500-confirmation export samples',async()=>{
  const evidence=path.resolve(process.cwd(),'../../evidence/rd1-validation');mkdirSync(evidence,{recursive:true});
  const base=mkdtempSync(path.join(evidence,'w4-import-perf-workspace-'));
  const workbook=new ExcelJS.Workbook(),sheet=workbook.addWorksheet('Creators');
  sheet.addRow(['Name','ID','Followers']);for(let i=0;i<10000;i++)sheet.addRow([`Synthetic creator ${i}`,String(i).padStart(10,'0'),i*100]);
  const buffer=Buffer.from(await workbook.xlsx.writeBuffer());
  writeFileSync(path.join(evidence,'w4-10000-creators.xlsx'),buffer);
  const parsePreview:number[]=[],commit:number[]=[],exports:number[]=[];let db:ReturnType<typeof openDatabase>|undefined;
  const saveReport=()=>writeFileSync(path.join(evidence,'w4-import-export-performance.json'),JSON.stringify({createdAt:new Date().toISOString(),workspace:base,fixture:{rows:10000,xlsxBytes:buffer.length},parsePreviewMs:parsePreview,commitMs:commit,export500Ms:exports,p95:{parsePreview:[...parsePreview].sort((a,b)=>a-b)[Math.ceil(parsePreview.length*.95)-1],commit:[...commit].sort((a,b)=>a-b)[Math.ceil(commit.length*.95)-1],export500:[...exports].sort((a,b)=>a-b)[Math.ceil(exports.length*.95)-1]},layer:'actual XLSX parser and services; browser progress and Office viewing not verified'},null,2));
  try{
    for(let sample=0;sample<10;sample++){
      db?.close();const dir=path.join(base,`sample-${sample}`);mkdirSync(dir);for(const sub of ['assets','backups','staging'])mkdirSync(path.join(dir,sub));db=openDatabase(path.join(dir,'creatordesk.sqlite'));runMigrations(db);
      const start=performance.now();const job=await createImportJob(db,{buffer,fileName:'synthetic-10000.xlsx'});
      configureImportJob(db,{id:job.id,configVersion:job.configVersion,configs:[{sheet:'Creators',purpose:'creator',headerRow:1,mapping:{Name:'displayName',ID:'platformUserId',Followers:'followers'},platform:'xiaohongshu',namespace:'user_id'}]});
      const preview=previewImportJob(db,{id:job.id});parsePreview.push(performance.now()-start);expect(preview.counts.ready).toBe(10000);
      const writing=performance.now();const result=commitImportJob(db,{id:job.id,configVersion:preview.configVersion,previewVersion:preview.previewVersion,selectedRowKeys:preview.rows.map(r=>r.rowKey),idempotencyKey:randomUUID()});commit.push(performance.now()-writing);expect(result.entities.creators).toBe(10000);expect(result.entities.accounts).toBe(10000);saveReport();
    }
    const active=db!,stamp='2026-10-25T00:00:00.000Z',basis=JSON.stringify({time:stamp,channel:'Synthetic acceptance',summary:'Both parties approved exact stated scope and price'});
    active.transaction(()=>{
      active.prepare('INSERT INTO projects(id,name,created_at,updated_at) VALUES(?,?,?,?)').run('w4-export-project','Synthetic export',stamp,stamp);
      const rows=active.prepare('SELECT id,creator_id FROM platform_accounts LIMIT 500').all() as {id:string;creator_id:string}[];
      for(const [i,a] of rows.entries()){
        const opp=`w4-export-o${i}`,coop=`co_${opp}`,delivery=`w4-export-d${i}`;
        active.prepare('INSERT INTO opportunities(id,project_id,creator_id,created_at,updated_at) VALUES(?,?,?,?,?)').run(opp,'w4-export-project',a.creator_id,stamp,stamp);
        active.prepare('INSERT INTO deliverables(id,opportunity_id,cooperation_id,account_id,content_type,quantity,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(delivery,opp,coop,a.id,'image_text',1,stamp,stamp);
        const quote=saveQuote(active,{cooperationId:coop,providerName:'Synthetic supplier',pricingMode:'package',deliverableIds:[delivery],packageAmountCents:260000,taxBasis:'inclusive',version:1,idempotencyKey:randomUUID()});
        adoptQuote(active,coop,{quoteId:quote.id,version:2,idempotencyKey:randomUUID()});
        confirm(active,{cooperationId:coop,quoteGroups:[{quoteId:quote.id,deliverableIds:[delivery],clientPriceCents:320000,clientTaxBasis:'inclusive',clientBasis:basis,creatorBasis:basis}],schedule:'2026-11-25',version:3,idempotencyKey:randomUUID()});
      }
    }).immediate();
    for(let sample=0;sample<10;sample++){const start=performance.now();const data=exportData(active,{projectId:'w4-export-project',kind:'final',idempotencyKey:randomUUID()});const binary=await exportWorkbook(data);exports.push(performance.now()-start);expect(data.rows).toHaveLength(500);if(sample===0){writeFileSync(path.join(evidence,'w4-500-confirmed.xlsx'),binary);const read=new ExcelJS.Workbook();await read.xlsx.load(binary as never);expect(read.worksheets[0].rowCount).toBe(501);expect(read.worksheets[0].getCell('F2').value).toBe(3200);}saveReport();}
    expect(Math.max(...parsePreview),'10000-row parse and preview p95').toBeLessThanOrEqual(30000);
    expect(Math.max(...commit),'10000-row commit p95').toBeLessThanOrEqual(30000);
    expect(Math.max(...exports),'500-confirmation export p95').toBeLessThanOrEqual(5000);
  }finally{db?.close();saveReport();}
},600000);
