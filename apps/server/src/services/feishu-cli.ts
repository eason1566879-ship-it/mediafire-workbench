import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { err } from '../domain/errors.js';
import { readFeishuGrid } from './feishu-client.js';
import { readFeishuWorkbookGrid, type FeishuRequest, type FeishuWorkbookSource } from './feishu-workbook.js';

type Source = Parameters<typeof readFeishuGrid>[0];
type Fields = Record<string, unknown>;
type Output = { code: number; stdout: string; stderr: string };
type Command = (executable: string, args: string[], timeout: number) => Promise<Output>;
type CliOptions = { executable?: string | null; run?: Command; projectCells?: boolean };
const maxOutput = 10 * 1024 * 1024;
const maxRead = 64 * 1024 * 1024;
const unavailable = '尚未找到飞书官方 CLI，请先在此电脑安装。';
const unauthorized = '飞书 CLI 当前没有可用的用户授权，请在运行工作台的系统用户下完成授权。';
const incomplete = () => err.state('飞书 CLI 返回的数据不完整，请重新更新。');
const oversized = () => err.state('飞书 CLI 返回的数据超过单次读取大小限制，请拆分工作表后重试。');
const timedOut = () => err.state('读取飞书 CLI 超时，请稍后重试。');

export function resolveFeishuCli(): string | null {
  const binary = process.platform === 'win32' ? 'lark-cli.exe' : 'lark-cli';
  const packagePath = ['node_modules', '@larksuite', 'cli', 'bin', binary];
  const candidates = [
    process.env.CREATORDESK_LARK_CLI,
    join(homedir(), '.workbuddy', 'binaries', 'node', 'cli-connector-packages', ...packagePath),
    process.env.APPDATA && join(process.env.APPDATA, 'npm', ...packagePath),
    ...(process.env.PATH ?? '').split(delimiter).filter(dir => isAbsolute(dir) && resolve(dir) !== process.cwd())
      .map(dir => join(dir, binary)),
  ];
  for (const file of candidates) {
    if (!file || !isAbsolute(file) || (process.platform === 'win32' && !file.toLowerCase().endsWith('.exe'))) continue;
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch { /* Try the next local installation. */ }
  }
  return null;
}

const runCommand: Command = (executable, args, timeout) => new Promise((resolveCommand, reject) => {
  const child = execFile(executable, args, {
    shell: false, windowsHide: true, timeout, maxBuffer: maxOutput, encoding: 'buffer',
    env: { ...process.env, NO_COLOR: '1', LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1', LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1' },
  }, (error, stdout, stderr) => {
    if (error?.killed || error?.signal) {
      reject(error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? oversized() : timedOut());
      return;
    }
    if (error && typeof error.code !== 'number') {
      reject(error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? oversized() : err.state('无法启动飞书 CLI，请检查本机安装。'));
      return;
    }
    try {
      const decode = (data: Buffer) => new TextDecoder('utf-8', { fatal: true }).decode(data);
      resolveCommand({ code: Number(error?.code ?? 0), stdout: decode(stdout), stderr: decode(stderr) });
    } catch { reject(incomplete()); }
  });
  child.stdin?.end();
});

function fields(value: unknown): Fields {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
}

function parse(text: string): Fields {
  try { return fields(JSON.parse(text)); } catch { return {}; }
}

function cliFailure(body: Fields) {
  const error = fields(body.error);
  const code = Number(error.code ?? body.code);
  const type = String(error.type ?? '');
  if ([99991400, 99991402, 429].includes(code) || type === 'rate_limit') return err.state('飞书请求过于频繁，请稍后重新更新。');
  if ([91402, 131005, 1310214, 1310249, 404].includes(code)) return err.state('飞书工作表不存在或已删除，请核对来源链接。');
  if ([91403, 131006, 1310213, 99991672, 99991679, 403].includes(code) || type === 'permission' || type === 'permission_denied')
    return err.state('当前飞书用户无权读取此工作表，请核对文档访问权限及 CLI 的电子表格或知识库只读授权。');
  if ([99991663, 99991668, 99991671, 99991677, 401].includes(code) || type === 'auth' || type === 'authentication')
    return err.state(unauthorized);
  return err.state('飞书 CLI 读取失败，请检查网络、用户授权和工作表的访问权限。');
}

function command(options: CliOptions) {
  const executable = options.executable === undefined ? resolveFeishuCli() : options.executable;
  if (!executable) return null;
  const run = options.run ?? runCommand;
  return (args: string[], timeout: number) => run(executable, args, timeout);
}

export async function getFeishuCliStatus(options: CliOptions = {}): Promise<{ installed: boolean; authorized: boolean; message: string }> {
  const execute = command(options);
  if (!execute) return { installed: false, authorized: false, message: unavailable };
  try {
    const result = await execute(['auth', 'status', '--json'], 10_000);
    if (result.code !== 0) throw incomplete();
    const parsed = parse(result.stdout);
    const status = parsed.ok === true ? fields(parsed.data) : parsed;
    const user = fields(fields(status.identities).user);
    if (typeof user.available !== 'boolean') throw incomplete();
    // The CLI can renew needs_refresh lazily during the next user-identity request.
    const authorized = user.available && !['expired', 'not_logged_in', 'invalid', 'revoked'].includes(String(user.status));
    return { installed: true, authorized, message: authorized ? '已连接本机飞书用户，更新时将核对工作表读取权限。' : unauthorized };
  } catch {
    return { installed: true, authorized: false, message: '无法确认飞书 CLI 用户状态，请检查本机配置。' };
  }
}

export async function readFeishuSheetWithCli(source: Source, options: CliOptions = {}) {
  return readFeishuGrid(source, cliRequest(options, 90_000));
}

export async function readFeishuWorkbookWithCli(source: FeishuWorkbookSource, options: CliOptions = {}) {
  return readFeishuWorkbookGrid(source, cliRequest(options, 240_000),
    (grid, send, expected) => readFeishuGrid(grid, send, expected, options.projectCells));
}

function cliRequest(options: CliOptions, timeout: number): FeishuRequest {
  const execute = command(options);
  if (!execute) throw err.state(unavailable);
  const deadline = Date.now() + timeout;
  let requests = 0, bytes = 0;
  return async path => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw timedOut();
    if (++requests > 512) throw err.state('飞书工作表超过单次读取请求上限，请拆分后重试。');
    // readFeishuGrid builds these paths from validated tokens and generated A1 coordinates.
    const [route, query] = path.split('?');
    const args = ['api', 'GET', '/open-apis' + decodeURIComponent(route), '--as', 'user', '--format', 'json'];
    if (query) args.push('--params', JSON.stringify(Object.fromEntries(new URLSearchParams(query))));
    const result = await execute(args, remaining);
    const size = Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr);
    bytes += size;
    if (size > maxOutput || bytes > maxRead) throw oversized();
    if (Date.now() >= deadline) throw timedOut();
    const body = parse(result.stdout);
    if (result.code !== 0) {
      const stderr = parse(result.stderr);
      throw cliFailure(stderr.error || stderr.code ? stderr : body);
    }
    if (body.ok === false) throw cliFailure(body);
    if (body.identity !== undefined && body.identity !== 'user') throw err.state(unauthorized);
    const api = body.ok === true ? fields(body.data) : body;
    if (api.code !== undefined && api.code !== 0) throw cliFailure(api);
    if (api.code === 0 && api.data && typeof api.data === 'object') return api;
    if (body.ok === true && body.data && typeof body.data === 'object' && !Array.isArray(body.data)) return { code: 0, data: api };
    throw incomplete();
  };
}
