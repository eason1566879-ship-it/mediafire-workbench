import { describe, expect, it, vi } from 'vitest';
import { getFeishuCliStatus, readFeishuSheetWithCli } from '../src/services/feishu-cli.js';

const source = { sheetId: 'sheetA', wikiToken: 'wikiA' };
const executable = 'fixture-lark-cli';
type Output = { code: number; stdout: string; stderr: string };
const json = (value: unknown): Output => ({ code: 0, stdout: JSON.stringify(value), stderr: '' });
const ok = (data: unknown) => json({ ok: true, identity: 'user', data });
const wiki = ok({ node: { obj_type: 'sheet', obj_token: 'bookA' } });
const meta = (rows = 1) => ok({ sheet: { sheet_id: 'sheetA', title: '示例', grid_properties: { row_count: rows, column_count: 2 } } });
const value = (range: string, values: unknown, revision = 17) => ok({
  spreadsheetToken: 'bookA', revision, valueRange: { range: range && 'sheetA!' + range, values },
});
function sequence(...responses: Output[]) {
  return vi.fn(async (_path: string, _args: string[], _timeout: number) => {
    const next = responses.shift();
    if (!next) throw Error('unexpected command');
    return next;
  });
}

describe('飞书 CLI 本机用户读取（注入合成命令结果）', () => {
  it('本机未安装时返回可区分状态并阻止读取', async () => {
    const run = sequence();
    expect(await getFeishuCliStatus({ executable: null, run })).toMatchObject({ installed: false, authorized: false });
    await expect(readFeishuSheetWithCli(source, { executable: null, run })).rejects.toThrow(/安装/);
    expect(run).not.toHaveBeenCalled();
  });

  it('本地状态识别可续期用户；未登录、仅应用身份、状态检查出错均不可用', async () => {
    for (const [status, expected] of [
      [{ identity: 'user', identities: { user: { available: true, status: 'needs_refresh', openId: 'private-id' } } }, true],
      [{ identity: 'bot', identities: { bot: { available: true }, user: { available: false } } }, false],
      [{ identity: 'none', identities: { user: { available: false, status: 'not_logged_in' } } }, false],
      [{ identities: { user: { available: true, status: 'revoked' } } }, false], [{}, false],
    ] as const) {
      const run = sequence(json(status));
      const actual = await getFeishuCliStatus({ executable, run });
      expect(run).toHaveBeenCalledWith(executable, ['auth', 'status', '--json'], 10_000);
      expect(actual).toMatchObject({ installed: true, authorized: expected });
      expect(JSON.stringify(actual)).not.toContain('private-id');
    }
  });

  it('只用用户身份读取指定知识库表格，分页、末行和富文本地址完整', async () => {
    const link = { type: 'url', text: '主页', link: 'https://example.org/a' };
    const run = sequence(wiki, meta(501), value('', []), value('A501:B501', [['乙', [link]]]), meta(501), value('', []), wiki);
    const result = await readFeishuSheetWithCli(source, { executable, run });
    expect(result).toMatchObject({ title: '示例', revision: '17' });
    expect(result.rows).toHaveLength(501);
    expect(result.rows[500]).toEqual(['乙', '主页（https://example.org/a）']);
    const calls = run.mock.calls.map(([,args]) => args);
    expect(calls.map(args => args[2])).toEqual(['/open-apis/wiki/v2/spaces/get_node',
      '/open-apis/sheets/v3/spreadsheets/bookA/sheets/sheetA', '/open-apis/sheets/v2/spreadsheets/bookA/values/sheetA!A1:B500',
      '/open-apis/sheets/v2/spreadsheets/bookA/values/sheetA!A501:B501', '/open-apis/sheets/v3/spreadsheets/bookA/sheets/sheetA',
      '/open-apis/sheets/v2/spreadsheets/bookA/values/sheetA!A1:A1', '/open-apis/wiki/v2/spaces/get_node']);
    for (const args of calls) {
      expect(args.slice(0, 2)).toEqual(['api', 'GET']);
      expect(args.slice(3, 7)).toEqual(['--as', 'user', '--format', 'json']);
    }
    expect(JSON.parse(calls[0][8])).toEqual({ token: 'wikiA' });
    expect(JSON.parse(calls[2][8])).toEqual({ valueRenderOption: 'UnformattedValue', dateTimeRenderOption: 'FormattedString' });
  });

  it('版本、知识库映射变化或返回错误身份时拒收整份结果', async () => {
    for (const [run, reason] of [
      [sequence(wiki, meta(), value('A1:B1', [['甲', '乙']]), meta(), value('A1:A1', [['甲']], 18)), /变化/],
      [sequence(wiki, meta(), value('', []), meta(), value('', []), ok({ node: { obj_type: 'sheet', obj_token: 'other' } })), /变化/],
      [sequence(json({ ok: true, identity: 'bot', data: { node: { obj_type: 'sheet', obj_token: 'bookA' } } })), /用户授权/],
      [sequence(ok({ node: { obj_type: 'bitable', obj_token: 'private' } })), /不是电子表格/],
    ] as const) await expect(readFeishuSheetWithCli(source, { executable, run })).rejects.toThrow(reason);
  });

  it('拒绝不合法的来源或过量响应，并对错误和标准错误脱敏', async () => {
    const idle = sequence();
    await expect(readFeishuSheetWithCli({ ...source, sheetId: '../evil' }, { executable, run: idle })).rejects.toThrow(/标识/);
    expect(idle).not.toHaveBeenCalled();
    for (const [output, reason] of [
      [{ code: 0, stdout: 'x'.repeat(10 * 1024 * 1024 + 1), stderr: '' }, /大小限制/],
      [{ code: 2, stdout: '', stderr: '{"error":{"type":"permission","message":"private"}}' }, /无权读取/],
      [json({ ok: false, error: { code: 99991400, message: 'private' } }), /频繁/],
      [json({ code: 91402, msg: 'private' }), /不存在/],
      [json({ ok: false, error: { type: 'auth', message: 'private' } }), /授权/],
      [{ code: 1, stdout: '', stderr: 'private contents' }, /CLI 读取失败/],
      [{ code: 0, stdout: '{"ok":true,"private"', stderr: '' }, /不完整/],
      [json({}), /不完整/],
    ] as const) {
      const pending = readFeishuSheetWithCli(source, { executable, run: sequence(output) });
      await expect(pending).rejects.toThrow(reason);
      await expect(pending).rejects.not.toThrow(/private/);
    }
  });
});
