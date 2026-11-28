import { createHash } from 'node:crypto';
import type { Db } from '../db/connection.js';
import { AppError, ErrorCode, err } from '../domain/errors.js';
import { newId, nowIso } from '../domain/ids.js';
import { normalizeProfile, resolveIdentity, saveResource } from './rd1-identity.js';
import { feishuColumnName, type FeishuSnapshot } from './feishu-client.js';
import { feishuSheetKind } from '../domain/feishu-source.js';
import type { FeishuWorkbookSnapshot } from './feishu-workbook.js';
import { syncFeishuBusiness } from './feishu-business.js';

type Source = { url:string; header_row:number; name_column:string; profile_column:string; generation:number; synced_url:string|null; headers_json:string };
type StoredRow = { row_key:string; row_no:number; values_json:string; creator_id:string|null };
type Profile = ReturnType<typeof normalizeProfile>;
type IncomingRow = {
  rowNo:number; json:string; name:string; profile:Profile|null; identity:string|null;
  base:string; old?:StoredRow; key?:string;
};
const nicknames = ['达人昵称','达人名称','达人姓名','博主昵称','博主名称','账号昵称','小红书昵称','抖音昵称','昵称'];
const homepages = ['主页链接','达人主页','达人主页链接','博主主页','账号主页','个人主页','主页','小红书主页','小红书主页链接','抖音主页','抖音主页链接'];
const recordColumns = new Set(['记录id','记录编号','记录号','recordid']);

function column(headers:string[],explicit:string,aliases:string[]) {
  if(explicit){
    const index=headers.findIndex(header=>header.trim()===explicit.trim());
    if(index<0)throw err.validation(`已配置的列「${explicit}」在当前表头中不存在，请核对列映射。`);
    return index;
  }
  const indices=headers.flatMap((header,index)=>aliases.includes(header.trim())?[index]:[]);
  return indices.length===1?indices[0]:-1;
}

function readProfile(value:string|undefined):Profile|null {
  const cell=value?.trim();
  if(!cell||cell.match(/https?:\/\//gi)?.length!==1)return null;
  // A titled Feishu hyperlink is mirrored as “标题（URL）”. Interpret this only in the selected profile column.
  const labeled=/^.+（(https?:\/\/[^\s（）]+)）$/isu.exec(cell);
  const candidate=labeled?.[1]??cell;
  if(!/^https?:\/\/[^\s（）]+$/iu.test(candidate))return null;
  try{
    const url=new URL(candidate);
    if(url.username||url.password)return null;
    const p=normalizeProfile(candidate);
    return p.platform&&p.namespace&&p.id?p:null;
  }catch{return null;}
}

function uniqueRecordIds(headers:string[],body:string[][]) {
  const columns=headers.flatMap((header,index)=>recordColumns.has(header.toLowerCase().replace(/[\s_]+/g,''))?[index]:[]);
  if(columns.length!==1)return ()=>null;
  const column=columns[0],seen=new Set<string>(),repeated=new Set<string>();
  for(const values of body){
    const id=values[column]?.trim();
    if(!id)continue;
    if(seen.has(id))repeated.add(id);
    seen.add(id);
  }
  return (values:string[])=>{
    const id=values[column]?.trim();
    return id&&!repeated.has(id)?id:null;
  };
}

function profileIdentity(profile:Profile|null) {
  return profile?JSON.stringify([profile.platform,profile.namespace,profile.id]):null;
}

function rowBase(url:string,values:string[],identity:string|null,recordId:string|null) {
  const kind=identity?'profile':recordId?'record':'values';
  const digest=createHash('sha256').update(JSON.stringify([url,kind,identity??recordId??values])).digest('hex');
  return kind[0]+digest;
}

export function headerLayout(snapshot:FeishuSnapshot, first:number, workbook:boolean) {
  const upper=snapshot.rows[first], merges=snapshot.merges??[];
  const ambiguous=()=>err.validation('无法完整核实合并表头，请检查表头起始行、合并范围和子列名称。');
  if(merges.some(m=>m.startRow<first&&m.endRow>=first))throw ambiguous();
  const active=merges.filter(m=>m.startRow===first);
  const groups=active.filter(m=>m.endRow===first&&m.endColumn>m.startColumn);
  if(!groups.length)return {headers:[...upper],bodyStart:first+1};
  // A horizontally merged title alone can be a one-line caption. An adjacent vertical
  // header spanning both rows confirms that the next row is part of this header.
  if(!active.some(m=>m.endRow===first+1&&m.startColumn===m.endColumn)){
    if(!workbook)throw ambiguous();
    const headers=[...upper];
    for(const m of groups)for(let i=m.startColumn+1;i<=m.endColumn;i++)
      headers[i]=(upper[m.startColumn]??'')+'（'+feishuColumnName(i+1)+'列）';
    return {headers,bodyStart:first+1};
  }
  const lower=snapshot.rows[first+1];
  if(!lower||active.length>256||merges.some(m=>m.startRow===first+1))throw ambiguous();
  const width=Math.max(upper.length,lower.length,...active.map(m=>m.endColumn+1));
  if(width>256)throw ambiguous();
  const labels:string[]=[],grouped=new Set<number>();
  for(let i=0;i<width;i++){
    const cover=active.filter(m=>m.startColumn<=i&&i<=m.endColumn);
    if(cover.length>1)throw ambiguous();
    const m=cover[0],top=upper[i]??'',bottom=lower[i]??'';
    if(!m){
      if(bottom!=='')throw ambiguous();
      labels.push(top);
    }else if(m.startColumn===m.endColumn&&m.endRow===first+1){
      if(!top.trim()||bottom!=='')throw ambiguous();
      labels.push(top);
    }else if(m.endRow===first&&m.endColumn>m.startColumn){
      const parent=upper[m.startColumn];
      if(!parent?.trim()||!bottom.trim()||(i!==m.startColumn&&top!==''))throw ambiguous();
      grouped.add(i);labels.push(parent+' / '+bottom);
    }else throw ambiguous();
  }
  // Repeated child headings under the same merged parent are separate source columns.
  const count=new Map<string,number>();
  for(const i of grouped){const label=labels[i].trim();count.set(label,(count.get(label)??0)+1);}
  for(const i of grouped)if((count.get(labels[i].trim())??0)>1)labels[i]+='（'+feishuColumnName(i+1)+'列）';
  return {headers:labels,bodyStart:first+2};
}

function prepare(snapshot:FeishuSnapshot,source:Source,workbook=false) {
  if(!Array.isArray(snapshot?.rows)||typeof snapshot.title!=='string'||typeof snapshot.revision!=='string')
    throw err.validation('缺少完整工作表内容，原镜像已保留。');
  if(!Number.isSafeInteger(source.header_row)||source.header_row<1||source.header_row>snapshot.rows.length)
    throw err.validation('指定表头行不存在，请检查工作表及表头行。');
  for(const row of snapshot.rows){
    if(!Array.isArray(row))throw err.validation('工作表包含无法读取的行。');
    for(const value of row)if(typeof value!=='string')throw err.validation('工作表仍有未解析的单元格，原镜像已保留。');
  }
  const {headers,bodyStart}=headerLayout(snapshot,source.header_row-1,workbook);
  // Trailing empty cells are common in values ranges. A live value beneath one must still fail.
  while(headers.length&&!headers[headers.length-1].trim())headers.pop();
  if(workbook){
    let width=headers.length;
    for(const row of snapshot.rows.slice(bodyStart))for(let i=row.length-1;i>=width;i--)if(row[i]!==''){width=i+1;break;}
    const taken=new Set<string>();
    for(let i=0;i<width;i++){
      let h=headers[i]||'';
      if(!h.trim())h='列 '+feishuColumnName(i+1);
      while(taken.has(h.trim()))h+='（'+feishuColumnName(i+1)+'列）';
      headers[i]=h;taken.add(h.trim());
    }
  }else if(!headers.length||headers.some(h=>!h.trim())||new Set(headers.map(h=>h.trim())).size!==headers.length)
    throw err.validation('表头存在空列名或重名，请补齐并区分列名后同步。');
  const nameIndex=column(headers,source.name_column,nicknames),profileIndex=column(headers,source.profile_column,homepages);
  if(nameIndex!==-1&&nameIndex===profileIndex)throw err.validation('达人昵称与主页必须分别映射到不同的列。');
  const recordId=uniqueRecordIds(headers,snapshot.rows.slice(bodyStart));
  const rows:IncomingRow[]=[];
  for(let index=bodyStart;index<snapshot.rows.length;index++){
    const raw=snapshot.rows[index];
    if(raw.slice(headers.length).some(value=>value!==''))throw err.validation(`工作表第 ${index+1} 行包含无表头的值，请补齐列名。`);
    if(raw.every(value=>value===''))continue;
    const values=headers.map((_,i)=>raw[i]??''),json=JSON.stringify(values);
    const profile=readProfile(values[profileIndex]),name=values[nameIndex]?.trim()??'';
    const identity=profileIdentity(profile);
    rows.push({rowNo:index+1,json,name,profile,identity,base:rowBase(source.url,values,identity,recordId(values))});
  }
  return {headers,rows};
}

function appendToGroup<T>(map:Map<string,T[]>,key:string,item:T) {
  const group=map.get(key);
  if(group)group.push(item);else map.set(key,[item]);
}

/** Compare actual values first, so a reorder or a newly duplicated record ID keeps its exact rows. */
function matchRows(incoming:IncomingRow[],previous:StoredRow[],source:Source) {
  const oldCells=previous.map(row=>JSON.parse(row.values_json) as string[]);
  const headers=JSON.parse(source.headers_json) as string[];
  const oldRecordId=uniqueRecordIds(headers,oldCells);
  const profileIndex=source.profile_column
    ?headers.findIndex(header=>header.trim()===source.profile_column.trim())
    :column(headers,'',homepages);
  const byPosition=new Map(previous.map(row=>[row.row_no,row]));
  const used=new Set<string>();
  function assign(row:IncomingRow,match:StoredRow|undefined) {
    if(!match)return;
    row.old=match;row.key=match.row_key;used.add(match.row_key);
  }
  for(const row of incoming){
    const match=byPosition.get(row.rowNo);
    if(match?.values_json===row.json)assign(row,match);
  }
  const byValue=new Map<string,StoredRow[]>();
  for(const old of [...previous].reverse())if(!used.has(old.row_key))appendToGroup(byValue,old.values_json,old);
  for(const row of incoming)if(!row.old)assign(row,byValue.get(row.json)?.pop());

  const byStableKey=new Map<string,StoredRow[]>();
  for(let i=previous.length-1;i>=0;i--){
    const old=previous[i];
    if(used.has(old.row_key))continue;
    const values=oldCells[i],identity=profileIdentity(readProfile(values[profileIndex])),recordId=oldRecordId(values);
    if(identity||recordId)appendToGroup(byStableKey,rowBase(source.url,values,identity,recordId),old);
  }
  for(const row of incoming)if(!row.old)assign(row,byStableKey.get(row.base)?.pop());

  const reserved=new Set(previous.map(row=>row.row_key)),slots=new Map<string,number>();
  for(const row of incoming)if(!row.key){
    let slot=slots.get(row.base)??0;
    do{row.key=row.base+'.'+(++slot);}while(reserved.has(row.key));
    slots.set(row.base,slot);
  }
  return previous.filter(row=>!used.has(row.row_key));
}

function creatorResolver(db:Db,rows:IncomingRow[]){
  const namesForProfile=new Map<string,Set<string>>(),profilesForName=new Map<string,Set<string>>();
  function remember(map:Map<string,Set<string>>,key:string,value:string){
    const values=map.get(key);
    if(values)values.add(value);else map.set(key,new Set([value]));
  }
  for(const row of rows)if(row.identity&&row.name){
    remember(namesForProfile,row.identity,row.name);remember(profilesForName,row.name,row.identity);
  }
  const checked=new Map<string,string|null>();
  const active=db.prepare('SELECT id FROM creators WHERE id=? AND archived=0');
  const anyNamesake=db.prepare('SELECT 1 FROM creators WHERE display_name=? LIMIT 1');
  return (row:IncomingRow):string|null=>{
    const {identity,profile}=row;
    if(!identity||!profile?.platform||!profile.url)return null;
    if(checked.has(identity))return checked.get(identity)!;
    const names=namesForProfile.get(identity);
    const name=names?.size===1?[...names][0]:'';
    const match=resolveIdentity(db,{platform:profile.platform,profileUrl:profile.url,displayName:name});
    let id:string|null=null;
    if(!match.conflict){
      if(match.matches.length===1&&active.get(match.matches[0]))id=match.matches[0];
      else if(!match.matches.length&&name&&profilesForName.get(name)?.size===1&&!anyNamesake.get(name)){
        id=saveResource(db,{displayName:name,accounts:[{platform:profile.platform,profileUrl:profile.url,nickname:name}],idempotencyKey:newId('fs')}).id;
      }
    }
    checked.set(identity,id);
    return id;
  };
}

type WorkbookSource = Source & { workbook_key:string|null; default_sheet_id:string|null };
type ManifestRow = {sheet_id:string;headers_json:string};

function crossReferenceAccounts(sheets:{headers:string[];rows:IncomingRow[]}[],resolve:(row:IncomingRow)=>string|null){
  const aliases=new Map<string,Set<string>>();
  const coordinates=new Map<IncomingRow,string>();
  const ids=new Map<IncomingRow,string|null>();
  for(const sheet of sheets){
    const headings=sheet.headers.map(h=>h.trim().toLowerCase());
    const idCol=headings.indexOf('达人id');
    const platformCol=headings.findIndex(h=>['平台','合作平台','提报平台'].includes(h));
    for(const row of sheet.rows){
      const id=resolve(row);
      ids.set(row,id);
      if(idCol<0||platformCol<0)continue;
      const cells=JSON.parse(row.json) as string[],key=cells[idCol]?.trim(),platform=cells[platformCol]?.trim();
      if(!key||!platform||!/^[-\w.]{2,120}$/.test(key)||/^(?:0+|1|none|null|unknown|n\/a|-+)$/i.test(key))continue;
      const coordinate=JSON.stringify([platform,key]);
      coordinates.set(row,coordinate);
      if(row.identity){
        const matches=aliases.get(coordinate)??new Set<string>();
        matches.add(id??'');aliases.set(coordinate,matches);
      }
    }
  }
  return (row:IncomingRow)=>{
    const verified=ids.get(row)??null;
    if(verified||row.identity)return verified;
    const matches=aliases.get(coordinates.get(row)??'');
    return matches?.size===1?([...matches][0]||null):null;
  };
}

function applyWorkbook(db:Db,expectedGeneration:number,book:FeishuWorkbookSnapshot,options:{allowEmpty?:boolean},single=false){
  return db.transaction(()=>{
    const source=db.prepare('SELECT * FROM feishu_source WHERE id=1').get() as WorkbookSource;
    if(!source?.url)throw err.state('尚未配置飞书来源。');
    if(source.generation!==expectedGeneration)throw err.state('来源配置或镜像已更新，请重新读取后同步。');
    const url=new URL(source.url),documentUrl=url.origin+url.pathname;
    const linked=url.searchParams.get('sheet');
    const first=book.sheets.find(s=>s.sheetId===linked)?.sheetId??book.sheets.find(s=>!s.hidden)?.sheetId??book.sheets[0]?.sheetId;
    if(!book.sheets.length||!book.sheets.some(s=>s.sheetId===first)||new Set(book.sheets.map(s=>s.sheetId)).size!==book.sheets.length)
      throw err.validation('飞书工作表目录不完整，请重新读取。');
    const same=single?source.synced_url===source.url:source.workbook_key?source.workbook_key===book.spreadsheetToken:
      source.synced_url?.split('?')[0]===documentUrl;
    const oldSheets=new Map((db.prepare('SELECT sheet_id,headers_json FROM feishu_sheets').all() as ManifestRow[]).map(s=>[s.sheet_id,s]));
    const sheets=book.sheets.map(sheet=>{
      const settings={...source,url:documentUrl+'?sheet='+sheet.sheetId,headers_json:same?(oldSheets.get(sheet.sheetId)?.headers_json??'[]'):'[]'};
      if(sheet.sheetId!==(linked??first)){settings.header_row=1;settings.name_column='';settings.profile_column='';}
      return {...sheet,...prepare(sheet,settings,!single),settings};
    });
    const receipt={added:0,updated:0,removed:0,unchanged:0,total:sheets.reduce((n,s)=>n+s.rows.length,0),syncedAt:nowIso()};
    if(!receipt.total&&db.prepare('SELECT 1 FROM feishu_rows LIMIT 1').get()&&!options.allowEmpty)
      throw new AppError(ErrorCode.FEISHU_EMPTY_REQUIRES_CONFIRMATION,'整份飞书文档没有数据行，请确认是否清空飞书来源名单。');
    const deleteSheet=db.prepare('DELETE FROM feishu_rows WHERE sheet_id=?');
    for(const [id] of oldSheets)if(!same||!sheets.some(s=>s.sheetId===id)){
      const removed=deleteSheet.run(id).changes;
      if(!single||same)receipt.removed+=removed;
      db.prepare('DELETE FROM feishu_sheets WHERE sheet_id=?').run(id);
    }
    const select=db.prepare('SELECT row_key,row_no,values_json,creator_id FROM feishu_rows WHERE sheet_id=? ORDER BY row_no,row_key');
    const drop=db.prepare('DELETE FROM feishu_rows WHERE row_key=?');
    const upsert=db.prepare(`INSERT INTO feishu_rows(row_key,row_no,values_json,creator_id,sheet_id) VALUES (?,?,?,?,?)
      ON CONFLICT(row_key) DO UPDATE SET row_no=excluded.row_no,values_json=excluded.values_json,creator_id=excluded.creator_id`);
    const saveSheet=db.prepare(`INSERT INTO feishu_sheets(sheet_id,title,position,hidden,kind,headers_json) VALUES (?,?,?,?,?,?)
      ON CONFLICT(sheet_id) DO UPDATE SET title=excluded.title,position=excluded.position,hidden=excluded.hidden,kind=excluded.kind,headers_json=excluded.headers_json`);
    const resolve=creatorResolver(db,sheets.flatMap(s=>s.rows));
    const getCreator=single?resolve:crossReferenceAccounts(sheets,resolve);
    const business=sheets.map(s=>{
      const old=select.all(s.sheetId) as StoredRow[];
      const removed=matchRows(s.rows,old,s.settings);
      for(const row of removed)drop.run(row.row_key);
      receipt.removed+=removed.length;
      const h=JSON.stringify(s.headers);
      saveSheet.run(s.sheetId,s.title,s.index,Number(s.hidden),feishuSheetKind(s.title),h);
      const rows=s.rows.map(row=>{
        const creatorId=getCreator(row),prior=row.old;
        const identical=!!prior&&s.settings.headers_json===h&&prior.values_json===row.json&&prior.creator_id===creatorId;
        if(!identical||prior?.row_no!==row.rowNo)upsert.run(row.key,row.rowNo,row.json,creatorId,s.sheetId);
        if(identical)receipt.unchanged++;else if(prior)receipt.updated++;else receipt.added++;
        return {rowKey:row.key!,rowNo:row.rowNo,values:JSON.parse(row.json) as string[],creatorId};
      });
      return {sheetId:s.sheetId,title:s.title,headers:s.headers,merges:s.merges,rows};
    });
    if(!single)syncFeishuBusiness(db,{workbookKey:book.spreadsheetToken,sheets:business});
    const headers=sheets.find(s=>s.sheetId===first)!.headers;
    db.prepare(`UPDATE feishu_source SET synced_url=url,title=?,revision=?,synced_at=?,headers_json=?,receipt_json=?,
      workbook_key=?,default_sheet_id=?,generation=generation+1 WHERE id=1`)
      .run(book.title,book.revision,receipt.syncedAt,JSON.stringify(headers),JSON.stringify(receipt),single?null:book.spreadsheetToken,first);
    return receipt;
  }).immediate();
}

export function applyFeishuWorkbook(db:Db,generation:number,book:FeishuWorkbookSnapshot,options:{allowEmpty?:boolean}={}){
  return applyWorkbook(db,generation,book,options);
}

// Single-sheet callers supply no document catalog and cannot replace a multi-sheet mirror.
export function applyFeishuSnapshot(db:Db,generation:number,snapshot:FeishuSnapshot,options:{allowEmpty?:boolean}={}){
  const s=db.prepare('SELECT * FROM feishu_source WHERE id=1').get() as WorkbookSource;
  if(!s.url||s.workbook_key)throw err.state('请从配置的飞书文档重新读取整本。');
  const sheetId=new URL(s.url).searchParams.get('sheet')??'sheet';
  return applyWorkbook(db,generation,{spreadsheetToken:s.url,title:snapshot.title,revision:snapshot.revision,
    sheets:[{...snapshot,sheetId,index:0,hidden:false,rowCount:snapshot.rows.length,columnCount:snapshot.rows[0]?.length??0}]},options,true);
}
