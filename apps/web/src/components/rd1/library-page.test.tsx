import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import * as library from './library-page';
import { compareHeaderNames } from './feishu-source';
import {orderedAllColumns,resolveColumnView} from './library-column-preferences';
import {businessPreferenceSort,columnDetailPath,creatorSelectionLabel,localDetailColumns,rowIdentityName} from './library-sheet-columns';
import { ResourcesPage } from './resources-page';
import type { LibraryColumn, LibraryQuery, LibraryResult, LibraryViewConfig } from '../../../../server/src/domain/library-contracts';

afterEach(() => vi.unstubAllGlobals());

const config: LibraryViewConfig = {
  query: { dataset: 'source', sourceId: 'sheet-a', creatorIds: ['creator-a'], q: '户外', filters: [{ field: '原列', op: 'contains', value: '旅行' }], page: 2, pageSize: 30 },
  columns: ['原列'], widths: { 原列: 220 },
};

describe('resource layouts share one query', () => {
  it('opens the Feishu mirror from a retired source link and removes the Excel import entry',()=>{
    const src=renderToStaticMarkup(<MemoryRouter initialEntries={['/resources?view=source']}><ResourcesPage/></MemoryRouter>);
    expect(src).toContain('飞书原表');
    expect(src).toContain('最近一次成功同步');
    expect(src).not.toContain('Excel 导入');
    expect(src).not.toContain('href="/import"');
    const sheet=renderToStaticMarkup(<MemoryRouter initialEntries={['/resources?view=feishu']}><ResourcesPage/></MemoryRouter>);
    expect(sheet).toContain('最近一次成功同步');
    expect(sheet).not.toContain('每行来自一次已提交的 Excel 导入');
  });
  it('opens the synced sheet only on the ordinary resource entry and keeps explicit datasets',()=>{
    expect(library.initialLibraryDataset(new URLSearchParams(),false)).toBe('creators');
    expect(library.initialLibraryDataset(new URLSearchParams(),true)).toBe('feishu');
    for(const entry of ['projectId=p1','selectedCreators=%5B%22a%22%5D','q=工作室','creatorId=abc']){
      expect(library.initialLibraryDataset(new URLSearchParams(entry),true)).toBe('creators');
    }
    expect(library.initialLibraryDataset(new URLSearchParams('view=source'),true)).toBe('feishu');
    expect(library.initialLibraryDataset(new URLSearchParams('view=feishu'),false)).toBe('feishu');
    expect(library.initialLibraryDataset(new URLSearchParams('setup=feishu'),true)).toBe('feishu');
    expect(library.initialLibraryDataset(new URLSearchParams('setup=feishu&view=source'),true)).toBe('feishu');
  });
  it('recognizes safe single rich links and keeps their title separate from the original cell',()=>{
    expect(library.feishuCellLink('作品（第一期）（https://example.org/p?q=1）')).toEqual({href:'https://example.org/p?q=1',label:'作品（第一期）'});
    expect(library.feishuCellLink('http://example.org/p')).toEqual({href:'http://example.org/p',label:'http://example.org/p'});
    for(const value of ['作品（javascript:alert(1)）','file:///x','看 https://example.org','a（https://a.test） b（https://b.test）',42])expect(library.feishuCellLink(value)).toBeUndefined();
  });
  it('reconciles selections only when a successful refresh changes the displayed sheet or removes conditions',()=>{
    const sheet={dataset:'feishu' as const,page:3,q:'春',filters:[{field:'original:昵称',op:'contains' as const,value:'茶'},{field:'original:旧列',op:'eq' as const,value:'1'}],sort:{field:'original:旧列',direction:'desc' as const}};
    const source={headers:['昵称','旧列'],syncedUrl:'A'};
    expect(library.queryAfterFeishuSync(sheet,'A',source)).toBeUndefined();
    expect(library.queryAfterFeishuSync({...sheet,dataset:'creators'},'A',{...source,syncedUrl:'B'})).toBeUndefined();
    expect(library.queryAfterFeishuSync(sheet,'A',{...source,syncedUrl:'B'})).toMatchObject({switched:true,filtersChanged:false,sortChanged:true,query:{page:1,filters:sheet.filters,sort:undefined}});
    expect(library.queryAfterFeishuSync(sheet,'A',{...source,sortSourceKey:'new-book'},null,'old-book')).toMatchObject({switched:true,sortChanged:true,query:{sort:undefined}});
    expect(library.queryAfterFeishuSync(sheet,'A',{...source,headers:['昵称']})).toMatchObject({switched:false,filtersChanged:true,sortChanged:true,query:{q:'春',filters:sheet.filters.slice(0,1),sort:undefined}});
  });
  it('retains an explicit worksheet through reading, clearing filters and deep links, and drops its parameter when switching datasets',async()=>{
    const query:LibraryQuery={dataset:'feishu',feishuSheetId:'reviews',q:'查询',creatorIds:['a'],page:3,pageSize:50};
    const current=new URLSearchParams({projectId:'p'});
    const next=library.libraryViewParams(current,{query,columns:['original:评价']});
    expect(next.get('feishuSheetId')).toBe('reviews');expect(JSON.parse(next.get('state')!).query).toEqual(query);
    expect(library.initialLibraryDataset(new URLSearchParams('feishuSheetId=reviews'),false)).toBe('feishu');
    expect(library.clearLibraryFilters(query)).toEqual({dataset:'feishu',feishuSheetId:'reviews',creatorIds:['a'],page:1,pageSize:50});
    expect(library.libraryViewParams(next,{query:{dataset:'review'},columns:[]}).has('feishuSheetId')).toBe(false);
    const fetcher=vi.fn(async()=>({ok:true,json:async()=>({data:{total:0}})}));vi.stubGlobal('fetch',fetcher);
    await library.readLibraryQuery(query);
    expect(fetcher).toHaveBeenCalledWith('/api/rd1/library/query',expect.objectContaining({body:JSON.stringify(query)}));
  });
  it('reconciles the selected worksheet against its own headers and keeps a removed deep link scoped',()=>{
    const sheets=[
      {sheetId:'a',title:'达人',kind:'creators' as const,total:2,headers:['昵称'],hidden:false},
      {sheetId:'b',title:'评价',kind:'review' as const,total:1,headers:['评价'],hidden:true},
    ];
    const base='https://example.feishu.cn/wiki/book',snapshot={headers:['昵称'],sheets,syncedUrl:base+'?sheet=a',defaultSheetId:'a'};
    const query:LibraryQuery={dataset:'feishu',feishuSheetId:'b',filters:[{field:'original:评价',op:'contains',value:'好'}],sort:{field:'original:评价',direction:'desc'}};
    expect(library.queryAfterFeishuSync(query,base+'?sheet=b',snapshot,'b')).toBeUndefined();
    expect(library.queryAfterFeishuSync(query,snapshot.syncedUrl,{...snapshot,sheets:[sheets[0]]})).toMatchObject({
      sheetMissing:true,filtersChanged:false,sortChanged:false,query:{...query,page:1}
    });
    const changed={...snapshot,sheets:[sheets[0],{...sheets[1],headers:['新列']}]};
    expect(library.queryAfterFeishuSync(query,snapshot.syncedUrl,changed)).toMatchObject({sheetMissing:false,filtersChanged:true,sortChanged:true,query:{feishuSheetId:'b',filters:[]}});
    expect(library.queryAfterFeishuSync({dataset:'feishu'},base+'?sheet=b',snapshot,'b')).toMatchObject({switched:true});
    const selected=renderToStaticMarkup(<library.FeishuSheetSelect value="b" sheets={sheets} onChange={()=>{}}/>);
    expect(selected).toContain('value="b" selected=""');expect(selected).toContain('评价（隐藏页） · 1 行');
    expect(renderToStaticMarkup(<library.FeishuSheetSelect value="removed" sheets={sheets} onChange={()=>{}}/>)).toContain('原工作表已不在同步范围');
  });
  it('links to individual source rows by sheet and stable key, treats absent rows as scoped and labels unlinked Feishu identities',()=>{
    const row={id:'projection',feishuSheetId:'review-sheet',feishuRowKey:'stable:key/1',feishuRowNo:7,values:{}};
    const html=renderToStaticMarkup(<MemoryRouter><library.FeishuRowLink row={row} params={new URLSearchParams({projectId:'p'})}/></MemoryRouter>);
    expect(html).toContain('查看飞书原表第 7 行');
    const link=new URL(/href="([^"]+)"/.exec(html)![1].replaceAll('&amp;','&'),'http://localhost');
    expect(link.searchParams.get('feishuSheetId')).toBe('review-sheet');expect(link.searchParams.get('feishuRowKey')).toBe(row.feishuRowKey);
    expect(link.searchParams.get('projectId')).toBe('p');
    const query=JSON.parse(link.searchParams.get('state')!).query;
    expect(library.clearLibraryFilters(query)).toEqual(query);
    expect(library.libraryEmptyState(query,0,0)).toBe('scope');
    const cleared=library.libraryViewParams(link.searchParams,{query:{dataset:'feishu',feishuSheetId:'review-sheet'},columns:[]});
    expect(cleared.has('feishuRowKey')).toBe(false);expect(cleared.get('feishuSheetId')).toBe('review-sheet');
    expect(renderToStaticMarkup(<library.FeishuIdentityStatus dataset="review" row={row}/>)).toContain('身份待核实');
    expect(renderToStaticMarkup(<library.FeishuIdentityStatus dataset="review" row={{...row,creatorId:'linked'}}/>)).toBe('');
    expect(renderToStaticMarkup(<library.FeishuIdentityStatus dataset="review" row={{id:'local',values:{}}}/>)).toBe('');
    expect(renderToStaticMarkup(<MemoryRouter initialEntries={['/resources?view=feishu&feishuRowKey=orphan']}><ResourcesPage/></MemoryRouter>)).toContain('此原表行链接缺少所属工作表');
  });
  it('limits the creator catalogue to Feishu headers and account AI, with a compact default layout',()=>{
    const headers=['达人昵称','达人类型','粉丝数(w)','合作价格（裸价）'];
    const standard=(key:string):LibraryColumn=>({key,label:key,origin:'standard',type:'text',defaultVisible:true});
    const schema=['displayName','followers','custom:city','aiCurrentTags','aiTaggedAt','aiTagState'].map(standard);
    const query:LibraryQuery={dataset:'creators',filters:[{field:'original:达人类型',op:'contains',value:'生活'}]};
    const view=library.libraryPresentation({query,columns:['displayName','followers','original:达人类型'],allColumns:true},schema,headers);
    expect(view.columns.map(c=>c.key)).toEqual(['original:达人昵称','accountOriginal:达人类型','original:粉丝数(w)','original:合作价格（裸价）','aiCurrentTags','aiTaggedAt','aiTagState']);
    expect(view.config.allColumns).toBe(false);
    expect(view.config.query.filters).toBe(query.filters);
    expect(library.initialLibraryColumns('creators',view.columns,view.config.columns,true)).toEqual(['original:达人昵称','accountOriginal:达人类型','original:粉丝数(w)','aiCurrentTags','aiTaggedAt']);
  });
  it('retains explicit sheet column choices and groups only the known historical AI fields',()=>{
    const columns:LibraryColumn[]=Array.from({length:14},(_,i)=>({key:'original:'+i,label:String(i),type:'text',origin:'original',defaultVisible:true}));
    expect(library.initialLibraryColumns('feishu',columns,[])).toEqual(columns.map(c=>c.key));
    expect(library.initialLibraryColumns('feishu',columns,['original:12','original:9'])).toEqual(['original:12','original:9']);
    expect(library.historicalAiColumn({...columns[0],key:'analysisState',origin:'standard'})).toBe(true);
    expect(library.historicalAiColumn({...columns[0],key:'analysisState'})).toBe(false);
    expect(library.historicalAiColumn({...columns[0],key:'aiCurrentTags',origin:'standard'})).toBe(false);
  });
  it('uses the full physical column sequence in each Feishu business category and keeps the raw mirror pure',()=>{
    const headers=['登记日期','达人昵称','English Header','供应商','登记日期'];
    const standard=(key:string,label=key):LibraryColumn=>({key,label,origin:'standard',type:'text',defaultVisible:false});
    const schema=[standard('name'),standard('displayName'),standard('payload:priceBasis'),
      ...['aiTagState','aiTaggedAt','identityStatus','aiCurrentTags'].map(key=>standard(key)),...headers.slice(0,4).reverse().map(label=>({...standard('original:'+label,'原表 · '+label),origin:'original' as const}))];
    const raw=['登记日期','达人昵称','English Header','供应商'];
    for(const dataset of ['cooperation','submission','case','review','suppliers','feishu'] as const){
      const view=library.libraryPresentation({query:{dataset},columns:[]},schema,headers);
      const extras=dataset==='feishu'?[]:dataset==='suppliers'?['identityStatus']:['aiCurrentTags','aiTaggedAt','aiTagState','identityStatus'];
      expect(view.columns.map(c=>c.key)).toEqual([...raw.map(h=>'original:'+h),...extras]);
      expect(view.columns.slice(0,4).map(c=>c.label)).toEqual(raw);
      expect(library.initialLibraryColumns(dataset,view.columns,[],view.fromSheet)).toEqual(view.columns.map(c=>c.key));
    }
    const collision=library.libraryPresentation({query:{dataset:'case'},columns:[]},[standard('aiCurrentTags','系统 · 最新 AI 标签')],['最新 AI 标签']);
    expect(collision.columns.map(c=>c.label)).toEqual(['最新 AI 标签','系统 · 最新 AI 标签']);
    const empty=library.libraryPresentation({query:{dataset:'suppliers'},columns:[]},[standard('name')],['English Header']);
    expect(empty.columns.map(c=>[c.label,c.origin])).toEqual([['English Header','original']]);
  });

  it('replaces mixed legacy layouts while preserving explicit filters, sorts, and later physical selections',()=>{
    const schema:LibraryColumn[]=['name','type','note','aiCurrentTags','identityStatus'].map(key=>({key,label:key,origin:'standard',type:'text',defaultVisible:true}));
    const headers=['单位','联系方式','地区','备注'],all=headers.map(h=>'original:'+h);
    const query:LibraryQuery={dataset:'suppliers',filters:[{field:'profile:referenceRebate',op:'gt',value:'0'}],sort:{field:'name',direction:'desc'}};
    const mixed={query,columns:['name','type','note',all[0],all[1]],widths:{name:240},allColumns:false};
    for(const input of [resolveColumnView({query,columns:[]},mixed,false),resolveColumnView(mixed,null,true)]){
      const view=library.libraryPresentation(input,schema,headers);
      expect(view.config.query).toBe(query);
      expect(view.fieldLabel('profile:referenceRebate')).toBe('参考返点');
      expect(view.fieldLabel('payload:unknownField')).toBe('已停用字段');
      expect(view.config.widths).toBeUndefined();
      expect(library.initialLibraryColumns('suppliers',view.columns,view.config.columns,view.fromSheet)).toEqual([...all,'identityStatus']);
    }
    const chosen={query,columns:[all[2],all[0]],widths:{[all[2]]:220}};
    const saved=library.libraryPresentation(chosen,schema,headers);
    expect(saved.config).toBe(chosen);
    expect(library.initialLibraryColumns('suppliers',saved.columns,saved.config.columns,true)).toEqual(chosen.columns);
    const noSource=library.libraryPresentation({query,columns:[]},[
      ...schema,{key:'profile:referenceRebate',label:'referenceRebate',type:'number',origin:'standard',defaultVisible:false},
      {key:'profile:helperKey',label:'helperKey',type:'text',origin:'standard',defaultVisible:false}]);
    expect(noSource.fromSheet).toBe(false);
    expect(noSource.columns.find(c=>c.key==='profile:referenceRebate')?.label).toBe('参考返点');
    expect(noSource.columns.some(c=>c.key==='profile:helperKey')).toBe(false);
    const manualColumns=localDetailColumns(noSource.columns.concat(
      {key:'sourceNote',label:'来源说明',origin:'standard',type:'text',defaultVisible:false},
      {key:'analysisState',label:'旧核验任务状态',origin:'standard',type:'text',defaultVisible:false}
    ),{id:'manual',values:{'profile:referenceRebate':0,sourceNote:['手工补录'],analysisState:'已完成'}});
    expect(manualColumns.map(c=>c.label)).toEqual(['参考返点','来源说明']);
  });

  it('keeps explicit legacy sorts, maps only unambiguous stored identity sorts, and ignores retired defaults',()=>{
    const sort={field:'displayName',direction:'desc' as const};
    const headers=['活动名称','达人昵称','机构名称'];
    expect(businessPreferenceSort('submission',sort,false,headers)).toEqual({field:'original:达人昵称',direction:'desc'});
    expect(businessPreferenceSort('submission',sort,false,[...headers,'博主名称'])).toBeUndefined();
    expect(businessPreferenceSort('suppliers',{...sort,field:'name'},false,headers)).toEqual({field:'original:机构名称',direction:'desc'});
    const title={...sort,field:'title'};
    expect(businessPreferenceSort('case',title,false,headers)).toBeUndefined();
    expect(businessPreferenceSort('case',title,true,headers)).toBe(title);
    expect(businessPreferenceSort('case',title,false)).toBe(title);
    expect(businessPreferenceSort('case',{...sort,field:'analysisState'},false)).toBeUndefined();
    for(const field of ['original:活动名称','aiCurrentTags','identityStatus']){
      expect(businessPreferenceSort('case',{...sort,field},false,headers)).toEqual({...sort,field});
    }
    expect(businessPreferenceSort('suppliers',{...sort,field:'aiCurrentTags'},false,headers)).toBeUndefined();
  });

  it('links actual names to the correct entity and labels selection independently of the first visible column',()=>{
    const raw=(label:string):LibraryColumn=>({key:'original:'+label,label,origin:'original',type:'text',defaultVisible:true});
    const row={id:'business',creatorId:'c',organizationId:'s',feishuRowNo:8,values:{'original:时间':'周一','original:达人昵称':'选中的达人','original:供应商':'甲机构'}};
    expect(columnDetailPath(raw('时间'),row,false)).toBeUndefined();
    expect(columnDetailPath(raw('达人昵称'),row,false)).toBe('/resources/c');
    expect(columnDetailPath(raw('供应商'),row,false)).toBe('/suppliers/s');
    expect(columnDetailPath(raw('名称'),row,true)).toBe('/suppliers/s');
    expect(columnDetailPath(raw('我的账号'),row,false,'我的账号')).toBe('/resources/c');
    expect(creatorSelectionLabel(row,raw('达人昵称'))).toBe('选择达人 选中的达人');
    expect(creatorSelectionLabel(row,raw('供应商'))).toBe('选择第 8 行关联达人');
    expect(rowIdentityName({id:'manual',values:{title:'人工登记标题'}},raw('达人昵称'))).toBe('人工登记标题');
  });

  it('compares exact header names separately from record linkage',()=>{
    expect(compareHeaderNames(['主页','博主昵称','类型'],['主页','达人昵称','主页'])).toEqual({
      shared:['主页'],sourceOnly:['博主昵称','类型'],localOnly:['达人昵称'],
    });
  });
  it('hides the previous count, rows and column choices immediately when the query changes', () => {
    const result: LibraryResult = { columns: [{ key: 'displayName', label: '达人昵称', type: 'text', origin: 'standard', defaultVisible: true }], items: [{ id: 'old-account', creatorId: 'creator-a', values: { displayName: '旧数据集' } }], total: 5324, totalBeforeFilter: 5324, page: 1, pageSize: 30, sources: [], grain: '账号记录' };
    const previous = { key: 'creators-query', loading: false, error: '', schema: result.columns, result };
    const next = library.visibleLibraryLoad('cooperation-query', previous);
    expect(next.loading).toBe(true);
    expect(next.result).toBeUndefined();
    expect(next.schema).toEqual([]);
    expect(library.visibleLibraryLoad('creators-query', previous).result?.total).toBe(5324);
  });

  it('does not reuse schema or errors from a previous source, filter, page or refresh request', () => {
    const old = { key: 'source-a-filter-x-page-1-refresh-0', loading: false, error: '旧查询字段不可用', schema: [{ key: 'oldColumn', label: '旧原列', type: 'text' as const, origin: 'original' as const, defaultVisible: true }] };
    for (const nextKey of ['source-b-filter-x-page-1-refresh-0', 'source-a-filter-y-page-1-refresh-0', 'source-a-filter-x-page-2-refresh-0', 'source-a-filter-x-page-1-refresh-1']) {
      expect(library.visibleLibraryLoad(nextKey, old)).toMatchObject({ loading: true, error: '', schema: [] });
    }
  });

  it('does not expose a response that finishes reading after its query was abandoned', async () => {
    let finish!: (value: unknown) => void;
    const body = new Promise(resolve => { finish = resolve; });
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: () => body })));
    const controller = new AbortController();
    const request = library.readLibraryQuery({ dataset: 'creators' }, controller.signal);
    controller.abort();
    finish({ data: { total: 5324, items: [] } });
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('keeps search, project and AI actions when opening a former source overview', () => {
    const params = new URLSearchParams({ layout: 'overview', projectId: 'project-a', state: JSON.stringify(config) });
    const html = renderToStaticMarkup(<MemoryRouter initialEntries={[`/resources?${params}`]}><ResourcesPage /></MemoryRouter>);
    expect(html).toContain('搜索全部字段');
    expect(html).toContain('最近一次成功同步');
    expect(html).not.toContain('Excel 导入明细');
    expect(html).toContain('AI 找人');
    expect(html).toContain('表格设置');
    expect(html).not.toContain('aria-label="自然语言找人"');
    expect(html).not.toContain('aria-label="条件组合"');
    expect(html).toContain('href="/projects/project-a"');
  });

  it('canonicalizes retired named views once, preserving layout, project and usable constraints', () => {
    const params = new URLSearchParams({ layout: 'overview', projectId: 'project-a', savedView: 'saved-a', creatorId: 'old-creator', selectedCreators: '["page1","page2"]' });
    const next = library.libraryViewParams(params, config);
    expect(next.get('layout')).toBe('overview');
    expect(next.get('projectId')).toBe('project-a');
    expect(next.get('view')).toBe('feishu');
    expect(next.has('savedView')).toBe(false);
    expect(next.has('selectedCreators')).toBe(false);
    expect(next.has('creatorId')).toBe(false);
    const converted=JSON.parse(next.get('state')!);
    expect(converted).toEqual({query:{dataset:'feishu',page:1,pageSize:30,q:'户外',creatorIds:['creator-a']},columns:[]});
    expect(library.libraryViewParams(next,converted).toString()).toBe(next.toString());
  });

  it('从项目批次进入资源库，保留取消返回入口并显示已选名单入口', () => {
    const from = '/projects/p1?tab=roster&batchId=import-7&rosterStatus=pending';
    const params = new URLSearchParams({ projectId: 'p1', returnTo: from, selectedCreators: '["a","b"]' });
    const html = renderToStaticMarkup(<MemoryRouter initialEntries={['/resources?' + params]}><ResourcesPage /></MemoryRouter>);
    expect(html).toContain('href="/projects/p1?tab=roster&amp;batchId=import-7&amp;rosterStatus=pending"');
    expect(html).toContain('查看已选名单');
  });

  it('逐行溯源或换业务表时不带走原名单，同一表翻页保留名单',()=>{
    const params=new URLSearchParams({view:'creators',selectedCreators:'["a"]',tagAccounts:'["acct"]',tagScope:'old',tagging:'1',tagMode:'new'});
    const page=library.libraryViewParams(params,{query:{dataset:'creators',page:2},columns:[]});
    expect(page.get('selectedCreators')).toBe('["a"]');
    const original=library.libraryViewParams(page,{query:{dataset:'feishu',feishuSheetId:'s1',feishuRowKey:'r1'},columns:[]});
    for(const key of ['selectedCreators','tagAccounts','tagScope','tagging','tagMode'])expect(original.has(key)).toBe(false);
    original.set('selectedCreators','["b"]');
    expect(library.libraryViewParams(original,{query:{dataset:'feishu',feishuSheetId:'s2'},columns:[]}).has('selectedCreators')).toBe(false);
  });

  it('keeps an explicitly cleared sort across pagination but does not apply it to another table, worksheet or named view',()=>{
    const current=new URLSearchParams({view:'feishu',feishuSheetId:'a',sortDefault:'1'});
    const view={query:{dataset:'feishu' as const,feishuSheetId:'a',page:2},columns:[]};
    expect(library.libraryViewParams(current,view).get('sortDefault')).toBe('1');
    expect(library.libraryViewParams(current,{...view,query:{...view.query,feishuSheetId:'b'}}).has('sortDefault')).toBe(false);
    expect(library.libraryViewParams(current,{query:{dataset:'cooperation'},columns:[]}).has('sortDefault')).toBe(false);
    expect(library.libraryViewParams(current,view,'named').has('sortDefault')).toBe(false);
  });

  it('clears filters without expanding an explicit empty or selected list', () => {
    expect(library.clearLibraryFilters(config.query)).toEqual({ dataset: 'source', sourceId: 'sheet-a', creatorIds: ['creator-a'], page: 1, pageSize: 30 });
    expect(library.clearLibraryFilters({ dataset: 'creators', creatorIds: [], q: '户外' }).creatorIds).toEqual([]);
  });

  it('starts new conditions with a visible identity field and keeps the current AI labels', () => {
    const columns: LibraryColumn[] = [
      { key: 'aiCurrentTags', label: '当前 AI 标签', type: 'text', origin: 'standard', defaultVisible: false },
      { key: 'displayName', label: '达人昵称', type: 'text', origin: 'standard', defaultVisible: true },
    ];
    expect(library.defaultFilterColumn(columns)?.key).toBe('displayName');
    expect(columns.map(column => column.key)).toContain('aiCurrentTags');
  });

  it('opens the creator list with operational columns and keeps an explicitly saved order', () => {
    const columns: LibraryColumn[] = ['tags','platformUserId','displayName','aiCurrentTags','platform','followers','aiTaggedAt','original:达人类型','sourceFile'].map(key=>({
      key,label:key,type:'text',origin:'standard',defaultVisible:true,
    }));
    expect(library.initialLibraryColumns('creators',columns,[])).toEqual(['displayName','platform','followers','original:达人类型','aiCurrentTags','aiTaggedAt']);
    const oldView={query:{dataset:'creators' as const},columns:['sourceFile','displayName','tags']};
    const presentation=library.libraryPresentation(oldView,columns);
    expect(library.initialLibraryColumns('creators',presentation.columns,presentation.config.columns)).toEqual(['displayName','tags']);
    expect(library.initialLibraryColumns('creators',columns.filter(c=>c.key!=='original:达人类型'),[])).toContain('tags');
  });

  it('drops ten standard columns and widths from prior all-column preferences and named views while preserving matching original and custom fields',()=>{
    const retired=['aiTags','latestAnalysisTags','analysisState','lastAnalyzedAt','analysisCount','sourceFile','sourceSheet','sourceRow','importedAt','sourceNote'];
    const retained=['displayName','aiCurrentTags','aiTagState','aiTaggedAt','original:来源文件','custom:sourceFile','newField'];
    const schema:LibraryColumn[]=[...retired,...retained].map(key=>({
      key,label:['sourceFile','custom:sourceFile','original:来源文件'].includes(key)?'来源文件':key,
      type:'text',origin:key.startsWith('original:')?'original':key.startsWith('custom:')?'custom':'standard',defaultVisible:true
    }));
    const stored={columns:['custom:sourceFile','sourceFile','displayName',...retired.slice(1)],widths:{sourceFile:160,'custom:sourceFile':170},allColumns:true};
    const plain:LibraryViewConfig={query:{dataset:'creators',filters:[{field:'sourceFile',op:'eq',value:'原始表'}],sort:{field:'analysisCount',direction:'desc'}},columns:[]};
    for(const layout of [resolveColumnView(plain,stored,false),resolveColumnView({...plain,...stored},null,true)]){
      const view=library.libraryPresentation(layout,schema);
      expect(view.columns.map(c=>c.key)).toEqual(retained);
      expect(view.config.columns).toEqual(['custom:sourceFile','displayName']);
      expect(view.config.widths).toEqual({'custom:sourceFile':170});
      expect(view.config.query).toBe(plain.query);
      expect(view.config.allColumns).toBe(true);
      expect(orderedAllColumns(view.config.columns,view.columns.map(c=>c.key))).toEqual(['custom:sourceFile','displayName',...retained.filter(k=>!['custom:sourceFile','displayName'].includes(k))]);
    }
    for(const dataset of ['source','cooperation','suppliers','submission','case','review'] as const){
      const layout={...stored,query:{dataset}};
      const view=library.libraryPresentation(layout,schema);
      if(dataset==='source'){expect(view.columns).toEqual(schema);expect(view.config).toBe(layout);}
      else{
        expect(view.columns.map(c=>c.key)).toEqual(retained);
        expect(view.config.columns).toEqual(['custom:sourceFile','displayName']);
        expect(view.fieldLabel('analysisState')).toBe('旧核验任务状态');
      }
    }
    const local={key:'sourceFile',label:'自定义来源文件',origin:'custom',type:'text',defaultVisible:true} as const;
    expect(library.libraryPresentation({...plain,...stored},[local]).columns).toEqual([local]);
  });

  it('exposes the third legacy filter and its independent clear action alongside the legacy sort',()=>{
    const view:LibraryViewConfig={query:{dataset:'creators',creatorIds:['selected'],match:'any',filters:[
      {field:'displayName',op:'contains',value:'甲'},{field:'platform',op:'eq',value:'平台'},{field:'sourceFile',op:'eq',value:'原始表'},
    ],sort:{field:'lastAnalyzedAt',direction:'desc'}},columns:['lastAnalyzedAt','displayName']};
    const params=new URLSearchParams({state:JSON.stringify(view)});
    const html=renderToStaticMarkup(<MemoryRouter initialEntries={['/resources?'+params]}><ResourcesPage/></MemoryRouter>);
    expect(html).toContain('来源文件 等于 原始表');expect(html).toContain('aria-label="移除来源文件筛选"');
    expect(html).toContain('按旧核验任务时间降序');expect(html).toContain('清除排序');
    expect(html).toContain('指定名单 1 位');
  });

  it('distinguishes an explicit empty analysis list from an empty workspace', () => {
    expect(library.libraryEmptyState({ dataset: 'creators', creatorIds: [] }, 0, 0)).toBe('scope');
    expect(library.libraryEmptyState({ dataset: 'creators' }, 0, 0)).toBe('empty');
    expect(library.libraryEmptyState({ dataset: 'creators', q: '无匹配' }, 0, 4)).toBe('filtered');
    expect(library.libraryEmptyState({ dataset: 'creators', page: 2 }, 1, 4)).toBe('page');
  });
});
