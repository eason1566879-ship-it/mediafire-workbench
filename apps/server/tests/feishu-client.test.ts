import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFeishuGrid, readFeishuSheet } from '../src/services/feishu-client.js';

const credentials = { appId: 'fixture-id', appSecret: 'fixture-secret' };
const source = { spreadsheetToken: 'bookFixture', sheetId: 'tab123' };
const auth = { code: 0, tenant_access_token: 'fixture-access' };
function metadata(rows = 1, columns = 1, title = '示例名单') {
  return { code: 0, data: { sheet: {
    sheet_id: source.sheetId, title, resource_type: 'sheet',
    grid_properties: { row_count: rows, column_count: columns },
  } } };
}
function page(range = 'A1:A1', values: unknown = [['名字']], revision = 6) {
  return { code: 0, data: {
    spreadsheetToken: source.spreadsheetToken, revision,
    valueRange: { range: range ? source.sheetId + '!' + range : '', values, revision, majorDimension: 'ROWS' },
  } };
}
function batch(pages: ReturnType<typeof page>[]) {
  return { code: 0, data: { spreadsheetToken: source.spreadsheetToken, revision: 6, valueRanges: pages.map(p => p.data.valueRange) } };
}
function sequence(...results: unknown[]) {
  return vi.fn<typeof fetch>(async () => {
    if (!results.length) throw Error('unexpected request');
    const next = results.shift();
    return next instanceof Response ? next : Response.json(next);
  });
}

afterEach(() => vi.useRealTimers());

describe('飞书只读 OpenAPI（合成响应）', () => {
  it('从知识库解析真实文档标识，读取全部分页，保留行号、链接、文字、数字和选项', async () => {
    const link = { type: 'url', text: '查看主页', link: 'https://example.com/profile/01' };
    const rows = Array.from({ length: 500 }, () => Array<unknown>(27).fill(null));
    rows[0].splice(0, 7, '昵称', '主页', false, 0, '001', '日期', '备注');
    rows[1].splice(0, 7, [{ type: 'text', text: '甲' }], [link], 2, link,
      { type: 'multipleValue', values: [1, '乙'] }, '2026/11/27', [{ type: 'text', text: '参考' }, link]);
    rows[2].splice(0, 3, { ...link, text: '  ' }, [{ ...link, text: link.link }], { type: 'url', link: link.link });
    const wiki = { code: 0, data: { node: { obj_type: 'sheet', obj_token: source.spreadsheetToken } } };
    const fetcher = sequence(auth, wiki, metadata(501, 27), page('A1:AA500', rows), page('', []),
      metadata(501, 27), page('A1', [['昵称']]), wiki);
    const result = await readFeishuSheet({ wikiToken: 'wikiFixture', sheetId: source.sheetId }, credentials, fetcher);
    expect(result).toMatchObject({ title: '示例名单', revision: '6' });
    expect(result.rows).toHaveLength(501);
    expect(result.rows[0].slice(0, 7)).toEqual(['昵称', '主页', 'false', '0', '001', '日期', '备注']);
    const titledLink = '查看主页（' + link.link + '）';
    expect(result.rows[1].slice(0, 7)).toEqual(['甲', titledLink, '2', titledLink, '1、乙', '2026/11/27', '参考' + titledLink]);
    expect(result.rows[2].slice(0, 3)).toEqual([link.link, link.link, link.link]);
    expect(result.rows[500]).toEqual([]);
    const requests = fetcher.mock.calls.map(([input, init]) => ({ url: new URL(String(input)), init }));
    expect(requests.map(r => decodeURIComponent(r.url.pathname))).toEqual([
      '/open-apis/auth/v3/tenant_access_token/internal', '/open-apis/wiki/v2/spaces/get_node',
      '/open-apis/sheets/v3/spreadsheets/bookFixture/sheets/tab123',
      '/open-apis/sheets/v2/spreadsheets/bookFixture/values/tab123!A1:AA500',
      '/open-apis/sheets/v2/spreadsheets/bookFixture/values/tab123!A501:AA501',
      '/open-apis/sheets/v3/spreadsheets/bookFixture/sheets/tab123',
      '/open-apis/sheets/v2/spreadsheets/bookFixture/values/tab123!A1:A1',
      '/open-apis/wiki/v2/spaces/get_node',
    ]);
    expect(requests[1].url.searchParams.get('token')).toBe('wikiFixture');
    expect(requests[3].url.searchParams.get('valueRenderOption')).toBe('UnformattedValue');
    expect(requests[3].url.searchParams.get('dateTimeRenderOption')).toBe('FormattedString');
    expect(JSON.parse(String(requests[0].init?.body))).toEqual({ app_id: credentials.appId, app_secret: credentials.appSecret });
    expect(requests[0].init?.method).toBe('POST');
    for (const { url, init } of requests) {
      expect(url.origin).toBe('https://open.feishu.cn');
      expect(init?.redirect).toBe('error');
    }
    for (const { init } of requests.slice(1)) {
      expect(init?.method).toBe('GET');
      expect(init?.body).toBeUndefined();
      expect(init?.headers).toEqual({ Authorization: 'Bearer fixture-access' });
    }
  });

  it('提号表遇到飞书未提供的值或嵌入图片时保留原行入口，并保留文档链接', async () => {
    const doc = {type:'mention',text:'审稿',link:'https://example.com/note'};
    const responses = [metadata(1,3), page('A1:C1',[[{type:'#UNSUPPORT VALUE'}, {type:'embed-image'}, doc]]),
      metadata(1,3), page('A1:A1',[[{type:'#UNSUPPORT VALUE'}]])];
    const result = await readFeishuGrid(source, async () => responses.shift()!, undefined, true);
    expect(result.rows).toEqual([['飞书未返回此值','图片（见飞书原行）','审稿（https://example.com/note）']]);
  });

  it('接受飞书明确标记为空的范围，并从中取实际版本', async () => {
    // An entirely empty range may omit values altogether.
    const empty = page('', null, 0);
    Reflect.deleteProperty(empty.data.valueRange, 'values');
    const actual = sequence(auth, metadata(2, 3), page('', null, 0), metadata(2, 3), empty);
    expect(await readFeishuSheet(source, credentials, actual)).toEqual({ title: '示例名单', revision: '0', rows: [[], []] });
  });

  it('整页为空时继续读取后面的非空行', async () => {
    const fetcher = sequence(auth, metadata(501), page('', []), page('A501:A501', [['最后一行']]), metadata(501), page('', []));
    const result = await readFeishuSheet(source, credentials, fetcher);
    expect(result.rows).toHaveLength(501);
    expect(result.rows[500]).toEqual(['最后一行']);
  });

  it('按零基闭区间保留合并元数据，排序无关，越界或版本间更改会拒收', async () => {
    const vertical = { start_row_index: 0, end_row_index: 1, start_column_index: 0, end_column_index: 0 };
    const horizontal = { start_row_index: 0, end_row_index: 0, start_column_index: 1, end_column_index: 2 };
    const withMerges = (...merges:unknown[]) => {
      const result = metadata(3,3);
      return { ...result, data: { sheet: { ...result.data.sheet, merges } } };
    };
    const before = withMerges(vertical, horizontal);
    const complete = sequence(auth,before,page('',[]),withMerges(horizontal,vertical),page('',[]));
    expect((await readFeishuSheet(source,credentials,complete)).merges).toEqual([
      {startRow:0,endRow:1,startColumn:0,endColumn:0}, {startRow:0,endRow:0,startColumn:1,endColumn:2},
    ]);
    const changed = sequence(auth,before,page('',[]),withMerges(horizontal));
    await expect(readFeishuSheet(source,credentials,changed)).rejects.toThrow(/变化/);
    for(const invalid of [{...vertical,start_column_index:-1},{...vertical,end_row_index:3},{...horizontal,end_column_index:'2'},{}])
      await expect(readFeishuSheet(source,credentials,sequence(auth,withMerges(invalid)))).rejects.toThrow(/完整/);
  });

  it('保留链接的格式化标题，只在分段文字与平面标题一致时接受两者', async () => {
    const link = {type:'url',link:'https://example.com',cellPosition:[0,0],
      texts:[{text:'查看',segmentStyle:{}},{text:'案例',segmentStyle:{}}]};
    const values = [[{...link,text:'查看案例'},link]];
    const valid = sequence(auth,metadata(1,2),page('A1:B1',values),metadata(1,2),page('A1:A1',[[values[0][0]]]));
    expect((await readFeishuSheet(source,credentials,valid)).rows).toEqual([['查看案例（https://example.com）','查看案例（https://example.com）']]);
    const conflict = sequence(auth,metadata(),page('A1:A1',[[{...link,text:'其他标题'}]]));
    await expect(readFeishuSheet(source,credentials,conflict)).rejects.toThrow(/A1/);
  });

  it('未配置凭据或来源不合法时不发送网络请求', async () => {
    const fetcher = sequence();
    await expect(readFeishuSheet(source, { ...credentials, appSecret: '' }, fetcher)).rejects.toThrow(/App Secret/);
    for (const bad of [{ ...source, sheetId: '../evil' }, { ...source, spreadsheetToken: 'https://other.example' },
      { ...source, wikiToken: 'ambiguous' }, { sheetId: 'only' }])
      await expect(readFeishuSheet(bad, credentials, fetcher)).rejects.toThrow(/标识/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('不允许上游知识库将访问目标改到别处，拒绝非电子表格及非数据页签', async () => {
    for (const [type, token, reason] of [['docx', 'docFixture', '电子表格'], ['bitable', 'baseFixture', '电子表格'],
      ['sheet', '//elsewhere.test', '完整']] as const) {
      const fetcher = sequence(auth, { code: 0, data: { node: { obj_type: type, obj_token: token } } });
      await expect(readFeishuSheet({ wikiToken: 'wikiFixture', sheetId: source.sheetId }, credentials, fetcher)).rejects.toThrow(reason);
      expect(fetcher).toHaveBeenCalledTimes(2);
    }
    const meta = metadata();
    meta.data.sheet.resource_type = 'bitable';
    await expect(readFeishuSheet(source, credentials, sequence(auth, meta))).rejects.toThrow(/普通工作表/);
  });

  it('转换鉴权、权限、限流和网络错误，错误消息不带上游正文或密钥', async () => {
    await expect(readFeishuSheet(source, credentials, sequence({ code: 10003, msg: 'secret echoed' }))).rejects.toThrow(/应用认证失败/);
    const cases: [unknown, RegExp][] = [
      [Response.json({ code: 1310213, msg: 'secret echoed' }, { status: 400 }), /无权读取/],
      [new Response('secret echoed', { status: 403 }), /无权读取/],
      [new Response('secret echoed', { status: 429 }), /请求过于频繁/],
      [new Response('secret echoed', { status: 502 }), /暂时不可用/],
      [new Response(null, { status: 302, headers: { location: 'https://elsewhere.test' } }), /重定向/],
      [new Response('malformed'), /完整/],
    ];
    for (const [upstream, reason] of cases) {
      const result = readFeishuSheet(source, credentials, sequence(auth, upstream));
      await expect(result).rejects.toThrow(reason);
      await expect(result).rejects.not.toThrow(/secret echoed/);
    }
    const broken: typeof fetch = async () => { throw Error('fixture-secret'); };
    await expect(readFeishuSheet(source, credentials, broken)).rejects.toThrow(/连接飞书/);
  });

  it('发现单元格值、行数、方向、实际范围或版本缺失时拒绝使用整份结果', async () => {
    const bad = page('A1:B2', [['a', 'b'], ['c', 'd']]);
    for (const valueRange of [
      { ...bad.data.valueRange, range: source.sheetId + '!A1:B1' }, { ...bad.data.valueRange, range: source.sheetId + '!A1:C2' },
      { ...bad.data.valueRange, values: [] }, { ...bad.data.valueRange, values: [['a', 'b', 'c']] },
      { ...bad.data.valueRange, majorDimension: 'COLUMNS' }, { ...bad.data.valueRange, range: '', values: [['a']] },
      { ...bad.data.valueRange, revision: 8 },
    ]) {
      const data = { ...bad.data, valueRange };
      await expect(readFeishuSheet(source, credentials, sequence(auth, metadata(2, 2), { code: 0, data }))).rejects.toThrow(/完整/);
    }
    for (const data of [{ ...bad.data, spreadsheetToken: 'other' }, { ...bad.data, revision: null }])
      await expect(readFeishuSheet(source, credentials, sequence(auth, metadata(2, 2), { code: 0, data }))).rejects.toThrow(/完整/);
    const attachment = page('A1:A1', [[{ type: 'attachment', id: 'private' }]]);
    await expect(readFeishuSheet(source, credentials, sequence(auth, metadata(), attachment))).rejects.toThrow(/A1/);
  });

  it('按返回坐标放置数据，合并核对未覆盖的边缘区域和不齐的行尾，补回被截短的值', async () => {
    const meta = metadata(4, 6);
    Reflect.deleteProperty(meta.data.sheet, 'resource_type');
    const clipped = page('B2:D3', [['甲', '主页'], ['乙']]);
    Reflect.deleteProperty(clipped.data.valueRange, 'majorDimension');
    const fetcher = sequence(auth, meta, clipped, batch([page('', []), page('', []), page('', []),
      page('D2:F3', [[null, '边缘值', null], [null, null, null]]), page('C3', [['补回的主页']])]), meta, page('', []));
    const { rows } = await readFeishuSheet(source, credentials, fetcher);
    expect(rows).toEqual([[], ['', '甲', '主页', '', '边缘值'], ['', '乙', '补回的主页'], []]);
    const checked = new URL(String(fetcher.mock.calls[3][0]));
    expect(checked.pathname).toMatch(/values_batch_get$/);
    expect(checked.searchParams.get('ranges')?.split(',').map(s => s.split('!')[1]))
      .toEqual(['A1:F1', 'A4:F4', 'A2:A3', 'D2:F3', 'C3:C3']);
  });

  it('交错缺列在多范围接口按批读取，少返回任何一个范围均不接受', async () => {
    const rows = Array.from({ length: 50 }, (_, i) => i % 2 ? ['乙'] : ['甲', '值']);
    const sourcePage = page('A1:D50', rows);
    const blanks = (count: number) => batch(Array.from({ length: count }, () => page('', [])));
    const fetcher = sequence(auth, metadata(50, 4), sourcePage, blanks(16), blanks(10), metadata(50, 4), page('A1', [['甲']]));
    const result = await readFeishuSheet(source, credentials, fetcher);
    expect(result.rows).toEqual(rows);
    expect(fetcher).toHaveBeenCalledTimes(7);
    const partial = sequence(auth, metadata(50, 4), sourcePage, blanks(15));
    await expect(readFeishuSheet(source, credentials, partial)).rejects.toThrow(/完整/);
  });

  it('尾部省略整行会合并补读，若补读仍拿不到值或明确的空范围则中止', async () => {
    const fetcher = sequence(auth, metadata(500, 2), page('A1:B500', [['头', '值']]), page('A2:B500', []));
    await expect(readFeishuSheet(source, credentials, fetcher)).rejects.toThrow(/完整/);
    expect(decodeURIComponent(String(fetcher.mock.calls.at(-1)?.[0]))).toContain('tab123!A2:B500');
  });

  it('发现分页间、元数据或最终校验版本变化时中止', async () => {
    const pages = sequence(auth, metadata(501), page('', []), page('', [], 7));
    await expect(readFeishuSheet(source, credentials, pages)).rejects.toThrow(/已变化/);
    const resized = sequence(auth, metadata(), page(), metadata(2));
    await expect(readFeishuSheet(source, credentials, resized)).rejects.toThrow(/已变化/);
    const changedAfter = sequence(auth, metadata(), page(), metadata(), page('A1:A1', [['更新']], 7));
    await expect(readFeishuSheet(source, credentials, changedAfter)).rejects.toThrow(/已变化/);
    const node = (id: string) => ({ code: 0, data: { node: { obj_type: 'sheet', obj_token: id } } });
    const relinked = sequence(auth, node(source.spreadsheetToken), metadata(), page(), metadata(), page(), node('newBook'));
    await expect(readFeishuSheet({ wikiToken: 'wikiFixture', sheetId: source.sheetId }, credentials, relinked)).rejects.toThrow(/已变化/);
  });

  it('超过工作表尺寸和响应字节预算时阻止导入', async () => {
    for (const [rows, columns] of [[50_001, 1], [1, 257], [50_000, 41]])
      await expect(readFeishuSheet(source, credentials, sequence(auth, metadata(rows, columns)))).rejects.toThrow(/读取上限/);
    for (const upstream of [new Response('', { headers: { 'content-length': String(11 * 1024 * 1024) } }),
      new Response(new Uint8Array(10 * 1024 * 1024 + 1))])
      await expect(readFeishuSheet(source, credentials, sequence(auth, upstream))).rejects.toThrow(/大小限制/);
  });

  it('整次读取达到期限时撤销请求', async () => {
    vi.useFakeTimers();
    const waiting: typeof fetch = (_, init) => new Promise((_resolve, reject) =>
      init?.signal?.addEventListener('abort', () => reject(Error('interrupted')), { once: true }));
    const rejected = expect(readFeishuSheet(source, credentials, waiting)).rejects.toThrow(/超时/);
    await vi.advanceTimersByTimeAsync(90_001);
    await rejected;
  });
});
