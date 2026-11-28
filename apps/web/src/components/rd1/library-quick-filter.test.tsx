import {describe,expect,it} from 'vitest';
import type {LibraryColumn,LibraryQuery} from '../../../../server/src/domain/library-contracts';
import {quickFieldScope,quickFilterColumns} from './library-quick-filter';

const column=(key:string):LibraryColumn=>({key,label:key,origin:key.startsWith('original:')?'original':'standard',defaultVisible:true,type:'text'});

describe('resource quick filters',()=>{
  it('offers fields present in the table and uses the original Feishu field when both exist',()=>{
    const columns=['aiCurrentTags','displayName','platform','tags','original:达人类型','original:项目名称','original:合作平台','aiTags'].map(column);
    expect(quickFilterColumns(columns).map(c=>c.key)).toEqual(['original:达人类型','original:合作平台','aiCurrentTags','original:项目名称']);
    expect(quickFilterColumns([column('original:说明')])).toEqual([]);
  });

  it('requests choices across all pages while retaining other conditions, current worksheet and explicit empty roster',()=>{
    const eq={field:'original:达人类型',op:'eq' as const,value:'美食'};
    const conditions=[{...eq,op:'neq' as const,value:'其他'},eq,{field:'aiCurrentTags',op:'contains' as const,value:'测评'}];
    const query:LibraryQuery={dataset:'feishu',feishuSheetId:'sheet-a',creatorIds:[],q:'搜索词',filters:conditions,page:4,pageSize:50,sort:{field:'original:粉丝数',direction:'desc'}};
    const scope=quickFieldScope(query,eq.field);
    expect(scope.index).toBe(1);
    expect(scope.selected).toBe('美食');
    expect(scope.query).toEqual({...query,page:1,filters:[conditions[0],conditions[2]]});
    expect(query.filters).toEqual(conditions);
  });

  it('keeps multiple equalities created in the advanced editor without choosing one to replace',()=>{
    const query:LibraryQuery={dataset:'creators',match:'all',filters:['a','b'].map(value=>({field:'tags',op:'eq',value}))};
    expect(quickFieldScope(query,'tags')).toMatchObject({index:-1,query:{filters:query.filters}});
  });
});
