import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SubmissionPageIndex, supportsSubmissionPage, type SubmissionIndexRow } from '../src/services/submission-page-index.js';
import type { LibraryQuery } from '../src/domain/library-contracts.js';

const rows: SubmissionIndexRow[] = [
  { id:'z9', displayName:'北京Echo', projectName:'阿尔法', dateValue:'2026-02', price:8.5 },
  { id:'a3', displayName:'北京Echo', projectName:'北京ABC', dateValue:'2026-01-31', price:0 },
  { id:'é', displayName:'阿Å', projectName:'Å', dateValue:null, price:null },
  { id:'e\u0301', displayName:'阿A\u030a', projectName:'A\u030a', dateValue:'  ', price:null },
  { id:'a2', displayName:' ', projectName:' ', dateValue:'2026-02-01', price:12 },
  { id:'a1', projectName:null, dateValue:'2026-01', price:12 },
  { id:'a0', projectName:'😀\0ABC', dateValue:'2026-02', price:0 },
];

describe('提报列表 SQLite 分页索引', () => {
  let index: SubmissionPageIndex;
  beforeEach(() => { index = new SubmissionPageIndex(rows); });
  afterEach(() => { index.close(); });
  function page(options: Omit<LibraryQuery,'dataset'> = {}) { return index.page({dataset:'submission',...options}); }

  it('默认按输入顺序取页，末页越界仍返回正确总数', () => {
    expect(page({page:2,pageSize:2})).toEqual({ids:['é','e\u0301'],total:7,totalBeforeFilter:7});
    expect(page({page:20,pageSize:2})).toEqual({ids:[],total:7,totalBeforeFilter:7});
  });

  it('四种排序与旧表逐页一致，包括汉字、等价 Unicode、空白、0 以及降序的同值 ID', () => {
    for (const field of ['displayName','projectName','dateValue','price'] as const) {
      for (const direction of ['asc','desc'] as const) {
        const ordered = [...rows].sort((a,b) => {
          const x=a[field],y=b[field],id=a.id.localeCompare(b.id);
          const empty=(v:typeof x)=>v==null||typeof v==='string'&&!v.trim();
          if (empty(x)||empty(y)) return empty(x)===empty(y)?id:empty(x)?1:-1;
          const cmp=typeof x==='number'?x-Number(y):String(x).localeCompare(String(y),'zh-CN');
          return cmp===0?id:direction==='asc'?cmp:-cmp;
        });
        const ids=[1,2,3,4].flatMap(p=>page({page:p,pageSize:2,sort:{field,direction}}).ids);
        expect(ids).toEqual(ordered.map(row=>row.id));
      }
    }
  });

  it('金额精确比较、未知与不等于，文本和日期按照相同事实行组合', () => {
    expect(page({filters:[{field:'price',op:'eq',value:' +0.0 '}]}).ids).toEqual(['a3','a0']);
    expect(page({filters:[{field:'price',op:'neq',value:'0'}]}).ids).toEqual(['z9','a2','a1']);
    expect(page({filters:[{field:'dateValue',op:'empty'}]}).ids).toEqual(['é','e\u0301']);
    expect(page({filters:[{field:'dateValue',op:'gte',value:'2026-02'}, {field:'price',op:'gt',value:' 8.4 '}]}).ids).toEqual(['z9','a2']);
    expect(page({filters:[{field:'projectName',op:'contains',value:'abC'}, {field:'price',op:'lt',value:'9'}],match:'any'})).toEqual({ids:['z9','a3','a0'],total:3,totalBeforeFilter:7});
  });

  it('包含匹配大小写折叠、嵌入 NUL 和 UTF-16，严格等于区别排序等价的字符串', () => {
    expect(page({filters:[{field:'displayName',op:'contains',value:'eCHo'}],sort:{field:'displayName',direction:'asc'}}).ids).toEqual(['a3','z9']);
    expect(page({filters:[{field:'displayName',op:'eq',value:'阿Å'}]}).ids).toEqual(['é']);
    expect(page({filters:[{field:'displayName',op:'empty'}]}).ids).toEqual(['a2','a1','a0']);
    expect(page({filters:[{field:'projectName',op:'contains',value:'\0abc'}]}).ids).toEqual(['a0']);
    expect(page({filters:[{field:'projectName',op:'contains',value:'\ude00'}]}).ids).toEqual(['a0']);
    expect(page({filters:[{field:'projectName',op:'eq',value:'Å'}]}).ids).toEqual(['é']);
    expect(page({filters:[{field:'dateValue',op:'contains',value:'-02'}]}).ids).toEqual(['z9','a2','a0']);
  });

  it('只有支持且有效的条件可走索引，其余回到原查询编译和验证', () => {
    const queries: Partial<LibraryQuery>[] = [
      {dataset:'creators'}, {q:'全文条件'}, {sourceId:'legacy'}, {creatorIds:[]}, {creatorId:'one'},
      {sort:{field:'sourceNote',direction:'asc'}},
      {filters:[{field:'price',op:'eq',value:'1e2'}]}, {filters:[{field:'price',op:'contains',value:'2'}]},
      {filters:[{field:'dateValue',op:'eq',value:'2026-02-30'}]}, {filters:[{field:'dateValue',op:'gte',value:'2026-01-01T14:00:00Z'}]},
      {filters:[{field:'projectName',op:'gt',value:'a'}]}, {filters:[{field:'projectName',op:'eq'}]},
      {filters:[{field:'custom:other',op:'empty'}]},
    ];
    for(const options of queries) expect(supportsSubmissionPage({dataset:'submission',...options})).toBe(false);
  });
});
