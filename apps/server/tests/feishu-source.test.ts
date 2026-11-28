import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import path from 'node:path';
import {readdirSync,readFileSync} from 'node:fs';
import {freshTestDb} from './helpers.js';
import {parseFeishuSource} from '../src/domain/feishu-source.js';
import {configureFeishuSource,feishuStatus,syncFeishuSource} from '../src/services/feishu-source.js';
import {queryLibrary} from '../src/services/rd1-library.js';
import {loadFeishuCredentials} from '../src/services/feishu-credentials.js';

describe('飞书唯一来源及资源库投影',()=>{
  let fixture:ReturnType<typeof freshTestDb>;
  const wiki='https://team.feishu.cn/wiki/demo123?sheet=abc';
  const next='https://team.feishu.cn/sheets/newdoc?sheet=def';
  const config=(url:string,generation:number)=>configureFeishuSource(fixture.db,{url,generation,headerRow:1});
  beforeEach(()=>{
    fixture=freshTestDb();
    vi.stubEnv('CREATORDESK_FEISHU_APP_ID','cli_offline');
    vi.stubEnv('CREATORDESK_FEISHU_APP_SECRET','synthetic-offline');
  });
  afterEach(()=>{vi.unstubAllEnvs();fixture.cleanup();});
  it('keeps exactly one explicit Feishu sheet and strips sharing parameters',()=>{
    expect(parseFeishuSource(wiki+'&from=share#x')).toEqual({url:wiki,wikiToken:'demo123',sheetId:'abc'});
    expect(parseFeishuSource(wiki.split('?')[0]).url).toBe(wiki.split('?')[0]);
    for(const url of ['https://elsewhere.test/wiki/demo123?sheet=abc','http://team.feishu.cn/wiki/demo123?sheet=abc',wiki+'&sheet=def',wiki+'!'])
      expect(()=>parseFeishuSource(url)).toThrow();
  });
  it('reads the cache through normal query, filter, sort and column entry points, including empty columns',async()=>{
    config(wiki,0);
    const result=await syncFeishuSource(fixture.db,{generation:1},async()=>({title:'合成原表',revision:'7',rows:[['编号','金额','空列'],['0001','75'],['0002','120']]}));
    expect(result.receipt).toMatchObject({added:2,total:2});
    const view=queryLibrary(fixture.db,{dataset:'feishu',filters:[{field:'original:金额',op:'gte',value:'100'}]});
    expect(view.items.map(r=>r.values['original:编号'])).toEqual(['0002']);
    expect(view.columns.map(c=>c.label)).toEqual(['编号','金额','空列']);
    expect(view.columns.every(c=>c.origin==='original')).toBe(true);
    expect(JSON.stringify(result)).not.toContain('synthetic-offline');
  });
  it('retains the former source on a failed read and refuses stale or concurrent requests',async()=>{
    config(wiki,0);
    await syncFeishuSource(fixture.db,{generation:1},async()=>({title:'原表',revision:'1',rows:[['编号'],['甲']]}));
    const switched=config(next,2);
    expect(switched).toMatchObject({url:next,syncedUrl:wiki,credentialSource:'environment'});
    await expect(syncFeishuSource(fixture.db,{generation:3},async()=>{throw Error('上游不可读');})).rejects.toThrow();
    expect(feishuStatus(fixture.db).syncedUrl).toBe(wiki);
    let release!:()=>void;
    const slow=syncFeishuSource(fixture.db,{generation:3},async()=>{
      await new Promise<void>(resolve=>{release=resolve;});
      return {title:'过期',revision:'2',rows:[['编号'],['乙']]};
    });
    await expect(syncFeishuSource(fixture.db,{generation:3})).rejects.toThrow(/正在更新/);
    config(wiki,3);release();
    await expect(slow).rejects.toThrow(/重新读取/);
    expect(queryLibrary(fixture.db,{dataset:'feishu'}).items[0].values).toEqual({'original:编号':'甲'});
  });
  it.runIf(process.platform==='win32')('keeps credentials encrypted outside SQLite and retains them when the link changes',()=>{
    vi.stubEnv('CREATORDESK_FEISHU_APP_ID','');vi.stubEnv('CREATORDESK_FEISHU_APP_SECRET','');
    const directory=path.dirname(fixture.db.name);
    vi.stubEnv('LOCALAPPDATA',directory);
    const credentials={appId:'cli_unit_test',appSecret:'offline-only-fixture'};
    const status=configureFeishuSource(fixture.db,{url:wiki,headerRow:1,generation:0,...credentials});
    expect(status.credentialSource).toBe('local');
    expect(config(next,1).credentialSource).toBe('local');
    const ref=fixture.db.prepare('SELECT credential_ref FROM feishu_source').pluck().get() as string;
    const vault=path.join(directory,'CreatorDesk','feishu');
    const bytes=readFileSync(path.join(vault,readdirSync(vault)[0],ref+'.bin'));
    expect(bytes.includes(Buffer.from(credentials.appSecret))).toBe(false);
    expect(fixture.db.serialize().includes(Buffer.from(credentials.appSecret))).toBe(false);
    expect(loadFeishuCredentials(fixture.db.name,ref)).toEqual(credentials);
  });
});
