import { describe, expect, it, vi } from 'vitest';
import { readFeishuWorkbook } from '../src/services/feishu-client.js';
import { readFeishuWorkbookWithCli } from '../src/services/feishu-cli.js';

const credentials = { appId:'fixture-id',appSecret:'fixture-secret' };
const wiki = { wikiToken:'wikiA',sheetId:'tabB' };
const direct = { spreadsheetToken:'bookA' };
const entry = (sheet_id:string,index:number,title:string) => ({
  sheet_id,index,title,hidden:index===1,resource_type:'sheet',grid_properties:{row_count:1,column_count:1},
});
const a=entry('tabA',0,'第一张'), b=entry('tabB',1,'未知用途的隐藏页');
type Fields = Record<string,unknown>;
type Adjust = (path:string,occurrence:number,data:Fields)=>Fields;
function upstream(adjust?:Adjust) {
  const visits=new Map<string,number>();
  function data(path:string) {
    const count=(visits.get(path)??0)+1;
    visits.set(path,count);
    let result:Fields;
    if(path==='/wiki/v2/spaces/get_node')result={node:{obj_token:'bookA',obj_type:'sheet'}};
    else if(path==='/sheets/v3/spreadsheets/bookA')result={spreadsheet:{token:'bookA',title:'合成工作簿'}};
    else if(path.endsWith('/sheets/query'))result={sheets:count%2?[b,a]:[a,b]};
    else if(path.includes('/sheets/v3/'))result={sheet:path.endsWith('/tabA')?a:b};
    else if(path.includes('/values/')){
      const tab=path.includes('tabA!')?'tabA':'tabB';
      result={revision:10,spreadsheetToken:'bookA',valueRange:{revision:10,range:tab+'!A1:A1',values:[[tab==='tabA'?'表头':'其他字段']]}};
    }else throw Error('unexpected fixture URL');
    return adjust?.(path,count,result)??result;
  }
  const fetcher=vi.fn<typeof fetch>(async(input,init)=>{
    const url=new URL(String(input)), path=decodeURIComponent(url.pathname.slice('/open-apis'.length));
    if(path==='/auth/v3/tenant_access_token/internal')return Response.json({code:0,tenant_access_token:'authFixture'});
    expect(init?.headers).toEqual({Authorization:'Bearer authFixture'});
    expect(init?.method).toBe('GET');
    expect(url.origin).toBe('https://open.feishu.cn');
    return Response.json({code:0,data:data(path)});
  });
  return {data,fetcher,visits};
}

describe('整本飞书工作簿读取',()=>{
  it('共享一次授权、按页签位置读取隐藏及未知用途表，忽略响应数组次序',async()=>{
    const api=upstream();
    const result=await readFeishuWorkbook(wiki,credentials,api.fetcher);
    expect(result).toMatchObject({spreadsheetToken:'bookA',title:'合成工作簿',revision:'10'});
    expect(result.sheets).toEqual([
      {sheetId:'tabA',index:0,hidden:false,title:'第一张',revision:'10',rowCount:1,columnCount:1,rows:[['表头']]},
      {sheetId:'tabB',index:1,hidden:true,title:'未知用途的隐藏页',revision:'10',rowCount:1,columnCount:1,rows:[['其他字段']]},
    ]);
    expect(api.fetcher.mock.calls.filter(([url])=>String(url).includes('tenant_access_token'))).toHaveLength(1);
    expect(api.visits.get('/wiki/v2/spaces/get_node')).toBe(2);
    expect(api.visits.get('/sheets/v2/spreadsheets/bookA/values/tabA!A1:A1')).toBe(3);
  });

  it('直接文档链接可无sheet参数；CLI与应用使用相同的完整读取及版本校验',async()=>{
    const api=upstream();
    const run=vi.fn(async(_file:string,args:string[])=>{
      expect(args.slice(0,2)).toEqual(['api','GET']);
      expect(args.slice(3,5)).toEqual(['--as','user']);
      return {code:0,stdout:JSON.stringify({ok:true,identity:'user',data:api.data(args[2].slice('/open-apis'.length))}),stderr:''};
    });
    const cli=await readFeishuWorkbookWithCli(direct,{executable:'fixture-only',run});
    expect(cli).toEqual(await readFeishuWorkbook(direct,credentials,upstream().fetcher));
    expect(api.visits.has('/wiki/v2/spaces/get_node')).toBe(false);
  });

  it('目录不完整、重复ID、缺少中间索引、空标题、未知页签类型或尺寸超限阻止整本读取',async()=>{
    for(const catalog of [
      {sheets:[a,b],has_more:true},{sheets:[]},{sheets:[a,b],total:3},{sheets:[a,{...b,sheet_id:a.sheet_id}]},
      {sheets:[a,{...b,index:2}]},{sheets:[a,{...b,index:0}]},{sheets:[{...a,title:' '}]},
      {sheets:[{...a,hidden:undefined}]},{sheets:[{...a,resource_type:'bitable'}]},
      {sheets:[a,{...b,grid_properties:{row_count:50000,column_count:40}}]},
      {sheets:Array.from({length:101},(_,i)=>entry('t'+i,i,'页签'))},
    ]){
      const api=upstream((path,_n,data)=>path.endsWith('/sheets/query')?catalog:data);
      await expect(readFeishuWorkbook(direct,credentials,api.fetcher)).rejects.toThrow(/完整|上限|非普通/);
      expect([...api.visits.keys()].some(path=>path.includes('/values/'))).toBe(false);
    }
  });
  it('拒绝已消失的链接页签，且在请求开始前拦截无效标识',async()=>{
    const api=upstream();
    await expect(readFeishuWorkbook({...direct,sheetId:'../elsewhere'},credentials,api.fetcher)).rejects.toThrow(/标识/);
    expect(api.fetcher).not.toHaveBeenCalled();
    await expect(readFeishuWorkbook({...direct,sheetId:'removed'},credentials,api.fetcher)).rejects.toThrow(/不存在/);
  });
  it('逐项核对文档、目录和实际页签身份，并在最终版本锚点检测中途修改',async()=>{
    const adjusters:Adjust[]=[
      (p,n,d)=>p.endsWith('get_node')&&n===2?{node:{obj_token:'another',obj_type:'sheet'}}:d,
      (p,_n,d)=>p.endsWith('/bookA')?{spreadsheet:{title:'同名',token:'other'}}:d,
      (p,n,d)=>p.endsWith('/bookA')&&n===2?{spreadsheet:{title:'重命名',token:'bookA'}}:d,
      (p,n,d)=>p.endsWith('/sheets/query')&&n===2?{sheets:[a,{...b,hidden:false}]}:d,
      (p,n,d)=>p.endsWith('/sheets/query')&&n===2?{sheets:[a]}:d,
      (p,n,d)=>p.endsWith('/sheets/query')&&n===2?{sheets:[{...a,index:1},{...b,index:0}]}:d,
      (p,_n,d)=>p.endsWith('/sheets/tabA')?{sheet:{...a,title:'重命名'}}:d,
      (p,_n,d)=>p.endsWith('/sheets/tabB')?{sheet:{...b,sheet_id:'wrong'}}:d,
      (p,_n,d)=>p.includes('/values/tabB!')?{...d,revision:11,valueRange:{...(d.valueRange as Fields),revision:11}}:d,
      (p,n,d)=>p.includes('/values/tabA!')&&n===3?{...d,revision:11,valueRange:{...(d.valueRange as Fields),revision:11}}:d,
      (p,n,d)=>p.includes('/values/tabA!')&&n===3?{...d,valueRange:{range:'tabA!A1',values:[]}}:d,
    ];
    for(const adjust of adjusters)await expect(readFeishuWorkbook(wiki,credentials,upstream(adjust).fetcher)).rejects.toThrow(/完整|变化/);
  });
});
