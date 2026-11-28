import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { freshTestDb } from './helpers.js';
import { applyFeishuWorkbook } from '../src/services/feishu-sync.js';
import { exportLibrary, queryLibrary } from '../src/services/rd1-library.js';
import { saveResource } from '../src/services/rd1-identity.js';
import { saveFact, saveSupplier } from '../src/services/rd1-resources.js';
import type { LibraryQuery } from '../src/domain/library-contracts.js';

let f:ReturnType<typeof freshTestDb>;
beforeEach(()=>{
  f=freshTestDb();
  f.db.prepare('UPDATE feishu_source SET url=?').run('https://team.feishu.cn/sheets/example?sheet=people');
});
afterEach(()=>f.cleanup());

const profile='https://www.xiaohongshu.com/user/profile/example';
const sheet=(sheetId:string,title:string,index:number,rows:string[][])=>({
  sheetId,title,index,rows,rowCount:rows.length,columnCount:rows[0].length,hidden:false,revision:'1',
});
const people=sheet('people','全部达人',0,[['达人昵称','主页链接'],['示例',profile]]);
const book=(...sheets:ReturnType<typeof sheet>[])=>({spreadsheetToken:'example',title:'隔离示例',revision:'1',sheets:[people,...sheets]});
const first=['提报年月','达人昵称','主页链接','编号','评分','全空'];
const second=['评分','日期','达人昵称','提报项目','编号'];
const submitA=sheet('sub-a','提报甲',1,[first,['2026-11-20','示例',profile,'0012','2','']]);
const submitB=sheet('sub-b','提报乙',2,[second,['10','2026-11-21','未关联','示例项目','0022']]);
const load=(input:LibraryQuery)=>queryLibrary(f.db,input);

describe('business table columns from synchronized Feishu worksheets',()=>{
  it('preserves manual facts without a worksheet and after an empty matching worksheet is added',()=>{
    const person=saveResource(f.db,{displayName:'本地达人',accounts:[],idempotencyKey:randomUUID()});
    const fact=saveFact(f.db,{kind:'submission',creatorId:person.id,title:'人工提报',projectName:'本地项目',sources:[{note:'人工记录依据'}],idempotencyKey:randomUUID()});
    expect(load({dataset:'submission'}).feishuHeaders).toBeUndefined();
    applyFeishuWorkbook(f.db,0,book(sheet('empty','空提报表',1,[['项目','其他空列']])));
    const result=load({dataset:'submission'});
    expect(result.feishuHeaders).toEqual(['项目','其他空列']);
    expect(result.columns.filter(c=>c.origin==='original').map(c=>[c.key,c.type])).toEqual([['original:项目','text'],['original:其他空列','text']]);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({factId:fact.id,values:{projectName:'本地项目'}});
    expect(result.items[0].values['original:项目']).toBeUndefined();
    for(const scope of [{creatorIds:[]},{filters:[{field:'original:项目',op:'not_empty' as const}]}]){
      const empty=load({dataset:'submission',...scope});
      expect(empty.items).toEqual([]);expect(empty.feishuHeaders).toEqual(result.feishuHeaders);
    }
    expect(load({dataset:'creators'}).feishuHeaders).toEqual(['达人昵称','主页链接','项目','其他空列']);
    expect(load({dataset:'cooperation'}).feishuHeaders).toBeUndefined();
  });

  it('combines worksheet headers in physical order, retaining field types and exact cells across all submission paths',async()=>{
    applyFeishuWorkbook(f.db,0,book(submitB,submitA));
    const expected=[...new Set([...first,...second])];
    const result=load({dataset:'submission'});
    expect(result.feishuHeaders).toEqual(expected);
    expect(result.columns).toEqual(expect.arrayContaining([
      expect.objectContaining({key:'original:编号',type:'text'}),
      expect.objectContaining({key:'original:评分',type:'number'}),
      expect.objectContaining({key:'original:日期',type:'date'}),
      expect.objectContaining({key:'original:全空',type:'text'}),
    ]));
    const selection=load({dataset:'submission',creatorIds:[]});
    expect(selection.items).toEqual([]);expect(selection.feishuHeaders).toEqual(expected);
    expect(selection.columns.find(c=>c.key==='original:评分')?.type).toBe('number');
    const sort={field:'original:评分',direction:'desc' as const};
    for(const input of [
      {dataset:'submission' as const,sort,pageSize:1}, {dataset:'submission' as const,sort,pageSize:1,page:3},
      {dataset:'submission' as const,sort,filters:[{field:'original:评分',op:'gt' as const,value:'2'}]},
      {dataset:'submission' as const,sort,filters:[{field:'original:全空',op:'empty' as const}]},
      {dataset:'submission' as const,sort,filters:[{field:'projectName',op:'contains' as const,value:'示例'}]},
    ]){
      expect(load(input)).toEqual(f.db.transaction(()=>load(input))());
    }
    const rows=load({dataset:'submission',sort}).items;
    expect(rows.map(row=>row.values['original:评分'])).toEqual(['10','2']);
    expect(rows.map(row=>row.values['original:编号'])).toEqual(['0022','0012']);
    expect(rows[0]).toMatchObject({feishuSheetId:'sub-b',feishuRowNo:2,values:{identityStatus:'身份待核实'}});
    expect(rows[1]).toMatchObject({feishuSheetId:'sub-a',feishuRowNo:2});
    const xlsx=await exportLibrary(f.db,{dataset:'submission',sort,columns:['original:编号','original:评分','original:全空']});
    const downloaded=new ExcelJS.Workbook();
    await downloaded.xlsx.load(xlsx as unknown as Parameters<typeof downloaded.xlsx.load>[0]);
    const output=downloaded.worksheets[0];
    expect([1,2,3].map(i=>output.getCell(1,i).value)).toEqual(['编号','评分','全空']);
    expect([2,3].map(i=>output.getCell(i,1).value)).toEqual(['0022','0012']);
  });

  it('keeps native business entities and independent source rows for suppliers, reviews, cases and cooperation',()=>{
    const suppliers=sheet('org','供应商库',1,[['供应商名称','自编号'],['示例机构','0031'],['','0022']]);
    const reviews=sheet('reviews','红黑榜',2,[['达人昵称','主页链接','红黑榜','上榜理由'],['示例',profile,'黑榜','源表评价']]);
    const cases=sheet('cases','优质案例',3,[['达人昵称','主页链接','优质案例 / 项目1','优质案例 / 理由','优质案例 / 项目2','优质案例 / 合作笔记链接'],['示例',profile,'甲','理由甲','乙','https://example.org/work']]);
    const cooperation=sheet('coop','合作记录',4,[['达人昵称','主页链接','合作项目','返点备注'],['示例',profile,'示例业务','待面议']]);
    applyFeishuWorkbook(f.db,0,book(suppliers,reviews,cases,cooperation));
    for(const [dataset,s] of [['suppliers',suppliers],['review',reviews],['case',cases],['cooperation',cooperation]] as const){
      const result=load({dataset});
      expect(result.feishuHeaders).toEqual(s.rows[0]);
      expect(result.items).toHaveLength(dataset==='case'?2:1);
      for(const row of result.items){
        expect(row).toMatchObject({feishuSheetId:s.sheetId,feishuRowNo:2});
        expect(s.rows[0].map(label=>row.values['original:'+label])).toEqual(s.rows[1]);
      }
      const raw=load({dataset:'feishu',feishuSheetId:s.sheetId});
      expect(raw.feishuHeaders).toBeUndefined();
      expect(raw.columns.map(c=>c.label)).toEqual(s.rows[0]);
      expect(Object.keys(raw.items[0].values)).toEqual(s.rows[0].map(h=>'original:'+h));
      if(dataset==='suppliers'){
        expect(result.items[0].organizationId).toBeTruthy();
        expect(raw.items.map(row=>row.organizationId)).toEqual([result.items[0].organizationId,undefined]);
      }
      if(dataset==='case'){
        expect(raw.items).toHaveLength(1);
        expect(raw.items[0].factId).toBeUndefined();
      }
    }
  });

  it('keeps same-named Feishu cells and system fields distinct in the table, query and Excel export',async()=>{
    const labels=['最新 AI 标签','最近打标时间','AI 打标状态','身份核实情况'];
    const system=['aiCurrentTags','aiTaggedAt','aiTagState','identityStatus'];
    const values=['原表分类','2025-03-01','备注状态','外部核实备注'];
    const headers=['达人昵称','提报项目',...labels];
    const custom=sheet('collision','提报丙',1,[headers,['待查','项目',...values]]);
    applyFeishuWorkbook(f.db,0,book(custom,submitA));
    const query:LibraryQuery={dataset:'submission',filters:[{field:'original:AI 打标状态',op:'eq',value:'备注状态'}]};
    const result=load(query);
    expect(result).toEqual(f.db.transaction(()=>load(query))());
    const columns=new Map(result.columns.map(c=>[c.key,c.label]));
    const keys=labels.flatMap((label,i)=>['original:'+label,system[i]]);
    const expected=labels.flatMap(label=>[label,'系统 · '+label]);
    expect(keys.map(k=>columns.get(k))).toEqual(expected);
    expect(result.items).toHaveLength(1);
    expect(labels.map(label=>result.items[0].values['original:'+label])).toEqual(values);
    expect(result.items[0].values.identityStatus).toBe('身份待核实');
    const creators=load({dataset:'creators'});
    expect(creators.columns.find(c=>c.key==='original:最新 AI 标签')?.label).toBe('最新 AI 标签');
    expect(creators.columns.find(c=>c.key==='aiCurrentTags')?.label).toBe('系统 · 最新 AI 标签');
    expect(load({dataset:'cooperation'}).columns.find(c=>c.key==='aiCurrentTags')?.label).toBe('最新 AI 标签');
    expect(load({dataset:'feishu',feishuSheetId:'collision'}).columns.map(c=>c.label)).toEqual(headers);

    const data=await exportLibrary(f.db,{...query,columns:keys});
    const xlsx=new ExcelJS.Workbook();
    await xlsx.xlsx.load(data as unknown as Parameters<typeof xlsx.xlsx.load>[0]);
    const exported=xlsx.worksheets[0];
    expect(keys.map((_,i)=>exported.getCell(1,i+1).value)).toEqual(expected);
    expect(values.map((_,i)=>exported.getCell(2,2*i+1).value)).toEqual(values);
    expect(exported.getCell(2,8).value).toBe('身份待核实');
  });

  it('exports the same localized extension labels as manual business lists without translating original headers',async()=>{
    const person=saveResource(f.db,{displayName:'手工记录',accounts:[],idempotencyKey:randomUUID()});
    saveFact(f.db,{kind:'submission',creatorId:person.id,title:'手工提报',sources:[{note:'人工补录'}],
      payload:{priceBasis:'含税参考',platform:'本地平台',referencePrice:12.5,unknownColumns:{priceBasis:'原字段内容'}},idempotencyKey:randomUUID()});
    saveSupplier(f.db,{name:'手工机构',profile:{region:'示例地区',invoice:'专票'},idempotencyKey:randomUUID()});
    for(const [dataset,keys,labels,cells] of [
      ['submission',['payload:priceBasis','payload:platform','payload:referencePrice','original:priceBasis'],
        ['价格口径','记录平台','参考价格','priceBasis'],['含税参考','本地平台',12.5,'原字段内容']],
      ['suppliers',['profile:region','profile:invoice'],['地区','开票资料'],['示例地区','专票']],
    ] as const){
      const list=load({dataset});
      expect(list.feishuHeaders).toBeUndefined();
      expect(keys.map(key=>list.columns.find(c=>c.key===key)?.label)).toEqual(labels);
      const file=await exportLibrary(f.db,{dataset,columns:[...keys]});
      const xlsx=new ExcelJS.Workbook();
      await xlsx.xlsx.load(file as unknown as Parameters<typeof xlsx.xlsx.load>[0]);
      expect(keys.map((_,i)=>xlsx.worksheets[0].getCell(1,i+1).value)).toEqual(labels);
      expect(keys.map((_,i)=>xlsx.worksheets[0].getCell(2,i+1).value)).toEqual(cells);
    }
    expect(load({dataset:'submission',filters:[{field:'payload:referencePrice',op:'gt',value:'12'}]}).total).toBe(1);
  });
});
