import type {Db} from '../db/connection.js';
import type {LibraryDataset,LibraryRow} from '../domain/library-contracts.js';
import {fullUrl,unlinkedFeishuBusinessRows} from './feishu-business.js';
import {creatorProfileHeader,creatorSourceKey} from '../domain/creator-source-column.js';
import {normalizeProfile} from '../domain/profile-identity.js';

type Origin={rowKey:string;rowNo:number;sheetId:string;title:string;headers:string[];cells:string[]};
type Raw={row_key:string;row_no:number;sheet_id:string;values_json:string;entity:string};
type Sheet={sheetId:string;title:string;kind:string;headers:string[]};

function readSheets(db:Db):Sheet[]{
  const manifest=db.prepare('SELECT sheet_id,title,kind,headers_json FROM feishu_sheets ORDER BY position').all() as
    {sheet_id:string;title:string;kind:string;headers_json:string}[];
  return manifest.map(s=>({sheetId:s.sheet_id,title:s.title,kind:s.kind,headers:JSON.parse(s.headers_json)}));
}

/** Business tabs use the physical headers, including a sheet with no projected business rows. */
export function feishuBusinessHeaders(db:Db,dataset:LibraryDataset):string[]|undefined{
  if(dataset==='creators'){
    const sheets=readSheets(db).filter(s=>s.kind!=='suppliers');
    if(!sheets.length)return;
    return [...new Set(sheets.flatMap(s=>s.headers))];
  }
  if(!['cooperation','submission','case','review','suppliers'].includes(dataset))return;
  const sheets=db.prepare('SELECT headers_json FROM feishu_sheets WHERE kind=? ORDER BY position,sheet_id').all(dataset) as {headers_json:string}[];
  if(!sheets.length)return;
  return [...new Set(sheets.flatMap(sheet=>JSON.parse(sheet.headers_json) as string[]))];
}

function attachCreatorRows(db:Db,rows:LibraryRow[],sheets:Sheet[],origins:Map<string,Origin[]>){
  const mapping=db.prepare('SELECT default_sheet_id,profile_column,name_column FROM feishu_source WHERE id=1').get() as
    {default_sheet_id:string;profile_column:string;name_column:string};
  const layouts=new Map(sheets.filter(s=>s.kind!=='suppliers').map(s=>{
    const configured=s.sheetId===mapping.default_sheet_id;
    const profile=s.headers.findIndex(h=>configured&&mapping.profile_column?h.trim()===mapping.profile_column.trim():
      /^(?:主页链接|(?:达人|博主|账号|个人|小红书|抖音)?主页(?:链接)?)$/.test(h.trim()));
    const info=s.headers.flatMap((h,i)=>creatorProfileHeader(h)||(configured&&h===mapping.name_column)?[i]:[]);
    return [s.sheetId,{kind:s.kind,profile,info}];
  }));
  const accounts=new Map<string,LibraryRow[]>();
  for(const row of rows){
    const group=accounts.get(row.creatorId!);
    if(group)group.push(row);else accounts.set(row.creatorId!,[row]);
  }
  for(const [id,refs] of origins){
    const group=accounts.get(id);
    if(!group)continue;
    const best=new Map<LibraryRow,{source:Origin;score:number}>();
    for(const source of refs){
      const layout=layouts.get(source.sheetId);
      if(!layout)continue;
      const raw=source.cells[layout.profile],identity=normalizeProfile(fullUrl(raw??''));
      const matches=identity.id?group.filter(r=>r.values.platform===identity.platform&&r.values.namespace===identity.namespace&&r.values.platformUserId===identity.id)
        :raw?.trim()?group.filter(r=>fullUrl(raw)===r.values.profileUrl):group;
      if(matches.length!==1)continue;
      const row=matches[0];
      const score=(layout.kind==='creators'?1000:0)+layout.info.filter(i=>source.cells[i]?.trim()).length;
      if(!best.has(row)||score>best.get(row)!.score)best.set(row,{source,score});
    }
    for(const [row,{source}] of best){
      attachOrigin(row,source,false);
      source.headers.forEach((name,i)=>{row.values[creatorSourceKey(name)]=source.cells[i]??null;});
    }
  }
}

function attachOrigin(row:LibraryRow,origin:Origin,withCells:boolean){
  row.feishuSheetId=origin.sheetId;
  row.feishuRowNo=origin.rowNo;
  row.feishuRowKey=origin.rowKey;
  if(withCells)origin.headers.forEach((key,i)=>{row.values['original:'+key]=origin.cells[i]??null;});
}

function pendingSheetRows(db:Db,sheet:Sheet,keysJson?:string){
  const records=(keysJson===undefined
    ?db.prepare('SELECT row_key,row_no,values_json FROM feishu_rows WHERE sheet_id=? AND creator_id IS NULL ORDER BY row_no').all(sheet.sheetId)
    :db.prepare(`SELECT r.row_key,r.row_no,r.values_json FROM json_each(?) k CROSS JOIN feishu_rows r
        WHERE r.row_key=k.value AND r.sheet_id=? AND r.creator_id IS NULL ORDER BY r.row_no`).all(keysJson,sheet.sheetId)
  ) as Pick<Raw,'row_key'|'row_no'|'values_json'>[];
  const input=records.map(r=>({rowKey:r.row_key,rowNo:r.row_no,creatorId:null,values:JSON.parse(r.values_json) as string[]}));
  const byKey=new Map(input.map(r=>[r.rowKey,r]));
  return unlinkedFeishuBusinessRows({...sheet,rows:input}).map(item=>{
    const origin:Origin={rowKey:item.rowKey,rowNo:item.rowNo,sheetId:sheet.sheetId,title:sheet.title,
      headers:sheet.headers,cells:byKey.get(item.rowKey)!.values};
    return {row:{id:item.id,values:item.values},origin};
  });
}

export function creatorFeishuOrigins(db:Db,creatorId:string){
  return db.prepare(`WITH RECURSIVE family(id) AS (
    SELECT ? UNION SELECT m.old_id FROM merge_redirects m JOIN family f ON m.new_id=f.id WHERE m.entity_type='creator'
  ) SELECT s.sheet_id AS sheetId,s.title,count(*) AS count FROM feishu_rows r
    JOIN family f ON r.creator_id=f.id JOIN feishu_sheets s ON s.sheet_id=r.sheet_id
    GROUP BY s.sheet_id ORDER BY s.position,s.sheet_id`).all(creatorId) as {sheetId:string;title:string;count:number}[];
}

/** Attach the current Feishu row coordinates, including rows awaiting an identity match. */
export function feishuLibraryOrigins(db:Db,dataset:LibraryDataset,rows:LibraryRow[],currentCreator:(id:string)=>string|undefined,pageIds?:readonly string[],pendingRowKeys?:readonly string[]){
  const origins=new Map<string,Origin[]>();
  const scope=dataset==='submission'&&pageIds?new Set(pageIds):undefined;
  if(scope?.size===0)return origins;
  const sheets=readSheets(db);
  if(!sheets.length)return origins;
  const bySheet=new Map(sheets.map(s=>[s.sheetId,s]));
  function append(entity:string,entry:Origin){
    const group=origins.get(entity);
    if(group)group.push(entry);else origins.set(entity,[entry]);
  }
  function add(entity:string,data:Raw){
    const sheet=bySheet.get(data.sheet_id);
    if(!sheet)return;
    append(entity,{rowKey:data.row_key,rowNo:data.row_no,sheetId:data.sheet_id,title:sheet.title,headers:sheet.headers,cells:JSON.parse(data.values_json)});
  }
  if(dataset==='creators'){
    const records=db.prepare(`SELECT r.*,r.creator_id AS entity FROM feishu_rows r JOIN feishu_sheets s ON s.sheet_id=r.sheet_id
      WHERE r.creator_id IS NOT NULL AND s.kind!='suppliers' ORDER BY s.position,s.sheet_id,r.row_no`).iterate() as Iterable<Raw>;
    for(const data of records)add(currentCreator(data.entity)??data.entity,data);
    attachCreatorRows(db,rows,sheets,origins);
    return origins;
  }else{
    const statement=db.prepare(`SELECT r.*,l.entity_id AS entity FROM feishu_business_links l JOIN feishu_rows r
      ON l.sheet_id=r.sheet_id AND l.row_key=r.row_key JOIN feishu_source s ON s.workbook_key=l.workbook_key
      WHERE (l.slot=? OR (?='case' AND l.slot GLOB 'case:[0-9]*'))
      ${scope?'AND l.entity_id IN (SELECT value FROM json_each(?))':''}
      ORDER BY r.row_no${scope?',r.rowid':''}`);
    const records=statement.iterate(dataset==='suppliers'?'supplier':dataset,dataset,...(scope?[JSON.stringify(pageIds)]:[])) as Iterable<Raw>;
    for(const data of records)add(data.entity,data);
    const keys=scope?pendingRowKeys:undefined;
    if(keys?.length!==0&&(!scope||pageIds?.some(id=>id.startsWith('fs_pending_')))){
      const keysJson=keys===undefined?undefined:JSON.stringify([...new Set(keys)]);
      for(const sheet of sheets){
        if(sheet.kind!==dataset||dataset==='suppliers')continue;
        for(const {row,origin} of pendingSheetRows(db,sheet,keysJson)){
          if(scope&&!scope.has(row.id))continue;
          rows.push(row);
          append(row.id,origin);
        }
      }
    }
  }
  for(const row of rows){
    const refs=origins.get(row.id);
    if(!refs?.length)continue;
    attachOrigin(row,refs[0],true);
  }
  return origins;
}
