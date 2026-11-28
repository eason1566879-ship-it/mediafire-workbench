import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFeishuConnection } from '../src/services/feishu-connect.js';

type Dependencies=NonNullable<Parameters<typeof createFeishuConnection>[0]>;
const url='https://accounts.feishu.cn/oauth/v2/device/verify?user_code=synthetic';
function fixture(){
  const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough(),kill:vi.fn()});
  const resolve=vi.fn<Dependencies['resolve']>().mockReturnValue('official-fixture');
  const status=vi.fn<Dependencies['status']>().mockResolvedValue({installed:true,authorized:false,message:'not connected'});
  const launch=vi.fn<Dependencies['launch']>().mockReturnValue(child as unknown as ReturnType<Dependencies['launch']>);
  const start=createFeishuConnection({resolve,status,launch});
  async function drain(){await Promise.resolve();await Promise.resolve();await Promise.resolve();}
  const event=(link=url,expires=60)=>JSON.stringify({event:'device_authorization',verification_uri_complete:link,expires_in:expires,device_code:'PRIVATE-DEVICE',other:'PRIVATE-DETAIL'})+'\n';
  return {child,resolve,status,launch,start,drain,event};
}
afterEach(()=>{vi.useRealTimers();});
describe('official CLI device authorization',()=>{
  it('returns the current user connection or installation guidance without spawning login',async()=>{
    const f=fixture();f.resolve.mockReturnValueOnce(null);
    expect(await f.start()).toEqual({message:expect.stringContaining('安装')});expect(f.status).not.toHaveBeenCalled();
    f.status.mockResolvedValueOnce({installed:true,authorized:true,message:'已连接'});
    expect(await f.start()).toEqual({message:'已连接'});expect(f.launch).not.toHaveBeenCalled();
  });
  it('shares one pending device poll, including split output, and verifies status on the next click after exit',async()=>{
    const f=fixture();const first=f.start(),second=f.start();expect(first).toBe(second);await f.drain();
    expect(f.launch).toHaveBeenCalledTimes(1);const event=f.event();f.child.stdout.write(event.slice(0,40));f.child.stdout.write(event.slice(40));
    expect(await first).toEqual({authorizationUrl:url,message:expect.stringMatching(/飞书官方/)});
    expect(await f.start()).toEqual(await second);expect(f.child.kill).not.toHaveBeenCalled();
    f.child.stdout.write('{"event":"authorized","access_token":"PRIVATE-TOKEN"}\n');
    f.child.emit('close',0);
    f.status.mockResolvedValueOnce({installed:true,authorized:true,message:'已连接'});
    expect(await f.start()).toEqual({message:'已连接'});expect(f.launch).toHaveBeenCalledTimes(1);
  });
  it.each(['http://accounts.feishu.cn/verify','https://feishu.cn.invalid/verify','https://feishu.cn@invalid.example/verify','https://user:pass@accounts.feishu.cn/verify','https://accounts.feishu.cn:444/verify','https://accounts.feishu.cn/verify?device_code=PRIVATE','https://accounts.feishu.cn/verify#fragment'])('rejects unexpected verification URL %s',async link=>{
    const f=fixture();const pending=f.start();await f.drain();f.child.stdout.write(f.event(link));
    const result=await pending;expect(Object.keys(result)).toEqual(['message']);expect(result.message).not.toContain('PRIVATE');expect(f.child.kill).toHaveBeenCalledTimes(1);
  });
  it('ignores URLs in stderr, reports missing app configuration and permits a fresh attempt',async()=>{
    const f=fixture();const pending=f.start();await f.drain();
    f.child.stderr.write(JSON.stringify({error:{type:'configuration',message:'PRIVATE-APP-SECRET',hint:url}}));f.child.emit('close',1);
    expect(await pending).toEqual({setupUrl:'https://open.feishu.cn/app',message:expect.stringContaining('飞书应用设置')});
    const again=f.start();await f.drain();f.child.emit('error',Error('PRIVATE-SECRET'));
    const result=await again;expect(f.launch).toHaveBeenCalledTimes(2);expect(JSON.stringify(result)).not.toContain('PRIVATE');
  });
  it('uses only the fixed app console for setup, never initializes a profile on uncertain configuration',async()=>{
    const f=fixture();const missing=f.start();await f.drain();
    f.child.stdout.write(JSON.stringify({ok:false,error:{subtype:'config_missing',hint:'https://unrelated.example/setup?client_secret=PRIVATE'}}));
    f.child.emit('close',1);
    const result=await missing;expect(result.setupUrl).toBe('https://open.feishu.cn/app');expect(result.authorizationUrl).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
    const uncertain=f.start();await f.drain();f.child.stderr.write('unknown PRIVATE error');f.child.emit('close',1);
    expect(await uncertain).toEqual({message:expect.stringContaining('未能取得')});expect(f.launch).toHaveBeenCalledTimes(2);
  });
  it('terminates a blocked start and expires an unanswered active link',async()=>{
    vi.useFakeTimers();const f=fixture();const blocked=f.start();await f.drain();await vi.advanceTimersByTimeAsync(20_000);
    expect(await blocked).toMatchObject({message:expect.stringContaining('超时')});expect(f.child.kill).toHaveBeenCalledTimes(1);
    const next=f.start();await f.drain();f.child.stdout.write(f.event(url,2));expect(await next).toHaveProperty('authorizationUrl',url);
    await vi.advanceTimersByTimeAsync(2000);expect(f.child.kill).toHaveBeenCalledTimes(2);
    const last=f.start();await f.drain();f.child.emit('close',1);await last;expect(f.launch).toHaveBeenCalledTimes(3);
  });
  it('bounds child diagnostics and never returns raw stdout or stderr',async()=>{
    const f=fixture();const result=f.start();await f.drain();f.child.stdout.write('x'.repeat(33_000));
    expect((await result).message).toMatch(/未能取得/);expect(f.child.kill).toHaveBeenCalledTimes(1);
  });
});
