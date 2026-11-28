import {describe,expect,it} from 'vitest';
import {projectSheetCatalog,readProjectSheetFacts} from '../src/services/ai-project-sheet-facts.js';
import {projectProgress} from '../src/domain/project-sheet-progress.js';
import type {ProjectSheetSource,ProjectSheetRow,ProjectSheetView} from '../src/domain/project-sheet-contracts.js';

function source(id:string,amount:string):ProjectSheetSource{
  return {id,projectId:id,projectName:'样本'+id,url:'https://example.test/safe',sheetId:'test',sheetTitle:'样本表'+id,
    headers:['作者',amount,'任意新列'],mapping:{fields:{name:'作者',settlement:amount}},scope:null,syncedAt:'2026-07-04T00:00:00Z',
    lastAttemptAt:null,lastError:null,version:1};
}
const a=source('A','结算额度'), b=source('B','实付金额');
function row(s:ProjectSheetSource,n:number,person:string|null,money:string):ProjectSheetRow{
  return {sourceId:s.id,projectId:s.projectId,projectName:s.projectName,sheetTitle:s.sheetTitle,name:'样本姓名'+n,
    sourceUrl:s.url,rowNo:n,key:'k'+n,creatorId:person,status:'已发布',schedule:'2026/07/04',publishedAt:null,attention:['发布日期待同步'],
    values:{作者:'样本姓名'+n,[s.mapping.fields.settlement!]:money,'任意新列':'内部值'+n}};
}
const rows=[row(a,2,'c','￥1,200'),row(a,3,null,''),row(b,4,'c','0'),row(b,5,'d','￥800')];
const view:ProjectSheetView={sources:[a,b],rows,changes:[{sourceId:a.id,projectId:a.id,key:rows[0].key,name:rows[0].name,at:'2026-07-05T00:00:00Z',kind:'updated',fields:['结算额度']}]};

describe('project sheet local answers',()=>{
  it('按来源解释编码，同时保留客户反馈、可接、二核及履约事实',()=>{
    const fields={brand:'品牌意见',accept:'可接',confirmed:'复核意见',review:'执行'};
    const known={...a,mapping:{fields,oneMeansYes:{brand:true,confirmed:true}}};
    const unknown={...b,mapping:{fields}};
    const first={...row(known,2,'c',''),status:'达人不可接',values:{品牌意见:'1',可接:'否',复核意见:'',执行:''}};
    const second={...row(known,3,'d',''),values:{品牌意见:'1',可接:'是',复核意见:'1',执行:'已发布'}};
    const third={...row(unknown,4,'e',''),status:'已提交',values:{品牌意见:'1',可接:'是',复核意见:'1',执行:''}};
    expect(projectProgress(first,known)).toMatchObject({brand:'客户认可',accept:'达人不可接',confirmed:'未填写',stages:['brandApproved','unavailable']});
    expect(projectProgress(second,known).stages).toEqual(['brandApproved','confirmed','published']);
    expect(projectProgress(third,unknown).stages).toEqual([]);
    const data={sources:[known,unknown],rows:[first,second,third],changes:[]};
    const filters=[{field:'progress:brand',op:'eq',value:'客户认可'}];
    expect(readProjectSheetFacts(data,{mode:'count',filters}).text).toContain('2 条提号记录');
    expect(readProjectSheetFacts(data,{mode:'people',filters:[...filters,{field:'progress:accept',op:'eq',value:'达人不可接'}]}).text).toContain('1 位已关联达人');
    expect(readProjectSheetFacts(data,{mode:'count',filters:[{field:'progress:confirmed',op:'eq',value:'二核确认合作'},{field:'progress:execution',op:'eq',value:'已发布'}]}).text).toContain('1 条提号记录');
  });
  it('publishes a field directory without identifiers, names, URLs or values',()=>{
    const catalog=JSON.stringify(projectSheetCatalog(view.sources));
    expect(catalog).toContain('mapped:settlement');expect(catalog).toContain('raw:任意新列');
    expect(catalog).not.toMatch(/内部值|样本姓名|样本表|https:/);
    expect(projectSheetCatalog([])).toBeUndefined();
  });
  it('aggregates equivalent fields across project-specific headings and excludes missing figures',()=>{
    const result=readProjectSheetFacts(view,{mode:'sum',metric:'mapped:settlement',groupBy:'project'});
    expect(result.text).toContain('样本A · 结算价合计 1,200（1 条缺少有效数值）');
    expect(result.text).toContain('样本B · 结算价合计 800');
    expect(readProjectSheetFacts(view,{mode:'people'}).text).toContain('2 位已关联达人，另有 1 条记录尚未关联达人');
    expect(readProjectSheetFacts(view,{mode:'distinct',metric:'project'},{creators:new Set(['c'])}).text).toContain('项目共 2 项');
    expect(readProjectSheetFacts(view,{mode:'distinct',groupBy:['project']},{creators:new Set(['c'])}).observation.distinctCount).toBe(2);
  });
  it('finds workbook shorthand locally across same-named tabs of one project, including sync changes',()=>{
    const sources=[{...a,projectName:'同一项目',workbookTitle:'样本甲项目提号表',sheetTitle:'Sheet1'},
      {...b,projectName:'同一项目',workbookTitle:'样本乙项目提号表',sheetTitle:'Sheet1'}];
    const v={...view,sources};
    const directory=JSON.stringify(projectSheetCatalog(sources));
    expect(directory).toContain('workbook');expect(directory).not.toMatch(/样本甲|样本乙|同一项目|Sheet1/);
    for(const field of ['workbook','source']){
      const filters=[{field,op:'contains',value:'样本甲'}];
      const answer=readProjectSheetFacts(v,{filters}).text;
      expect(answer).toContain('找到 2 条提号记录');expect(answer).toContain('同一项目 / 样本甲项目提号表 / Sheet1 第 2 行');
      expect(answer).not.toContain('样本乙');
      expect(readProjectSheetFacts(v,{table:'changes',filters}).text).toContain('同一项目 / 样本甲项目提号表 / Sheet1');
    }
  });
  it('reports missing dates and full original row references, and can carry the same filters into a follow-up',()=>{
    const initial=readProjectSheetFacts(view,{mode:'list',fields:['raw:任意新列','publishedAt'],filters:[{field:'project',op:'eq',value:'样本A'}]});
    expect(initial.text).toContain('发布日期 待同步');expect(initial.text).toContain('内部值2');expect(initial.text).toContain('样本表A 第 2 行');
    const follow=readProjectSheetFacts(view,{inheritFilters:true,mode:'count',filters:[{field:'schedule',op:'gte',value:'2026-07-04'}]},
      {creators:new Set(['c']),priorFilters:initial.projectSheetPlan.filters});
    expect(follow.text).toContain('1 条提号记录');expect(follow.text).not.toContain('样本B');
  });
  it('uses real sync events for change questions and rejects unknown fields',()=>{
    expect(readProjectSheetFacts(view,{table:'changes',filters:[{field:'change',op:'eq',value:'更新'}]}).text).toContain('变化的原列 结算额度');
    expect(()=>readProjectSheetFacts(view,{fields:['raw:虚构字段']})).toThrow();
    expect(()=>readProjectSheetFacts(view,{table:'changes',mode:'people'})).toThrow();
    expect(readProjectSheetFacts(view,{table:'changes'},{creators:new Set(['d'])}).text).toContain('0 条同步变更');
  });
  it('同项目换问题只继承来源，明确追问上次名单则保留业务条件',()=>{
    const priorFilters=[{field:'project',op:'eq' as const,value:'样本A'},{field:'mapped:settlement',op:'gt' as const,value:'1000'}];
    const additional=[{field:'mapped:settlement',op:'empty'}];
    for(const inherit of [{scopeFromPrevious:'source'},{inheritFilters:true}]){
      const r=readProjectSheetFacts(view,{...inherit,mode:'count',filters:additional},{priorFilters});
      expect(r.projectSheetPlan.filters).toEqual([priorFilters[0],...additional]);
      expect(r.text).toContain('1 条提号记录');
    }
    const r=readProjectSheetFacts(view,{scopeFromPrevious:'results',mode:'sum',metric:'mapped:settlement'},{priorFilters});
    expect(r.projectSheetPlan.filters).toEqual(priorFilters);
    expect(r.text).toContain('1,200');
    expect(readProjectSheetFacts(view,{scopeFromPrevious:'results',filters:additional},{priorFilters}).text).toContain('0 条提号记录');
  });
  it('keeps API placeholders and spreadsheet errors out of field counts and numerical answers',()=>{
    const partial={...view,rows:[row(a,6,'a','飞书未返回此值'),row(a,7,'a','图片（见飞书原行）'),row(b,9,'b','#REF!')]};
    const filter={field:'mapped:settlement',op:'not_empty'};
    const count=readProjectSheetFacts(partial,{mode:'count',filters:[filter]});
    expect(count.text).toContain('0 条提号记录');expect(count.text).toContain('3 条记录的筛选字段未能从飞书读取');
    expect(readProjectSheetFacts(partial,{mode:'sum',metric:'mapped:settlement'}).text).toContain('无可用数值');
    expect(readProjectSheetFacts(partial,{fields:['mapped:settlement']}).text).toContain('飞书公式错误（#REF!）');
  });
});
