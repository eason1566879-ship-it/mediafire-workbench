import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {freshTestDb} from './helpers.js';
import {configureFeishuSource,feishuStatus,syncFeishuSource,withFeishuConnector} from '../src/services/feishu-source.js';
import {getFeishuCliStatus,readFeishuWorkbookWithCli} from '../src/services/feishu-cli.js';
import {readFeishuWorkbook} from '../src/services/feishu-client.js';

vi.mock('../src/services/feishu-cli.js',()=>({getFeishuCliStatus:vi.fn(),readFeishuWorkbookWithCli:vi.fn()}));
vi.mock('../src/services/feishu-client.js',()=>({readFeishuWorkbook:vi.fn()}));
let fixture:ReturnType<typeof freshTestDb>;
const snapshot={spreadsheetToken:'book',title:'合成文档',revision:'3',sheets:[{sheetId:'abc',index:0,hidden:false,rowCount:2,columnCount:1,title:'合成数据',revision:'3',rows:[['序号'],['001']]}]};

beforeEach(()=>{
  vi.resetAllMocks();
  vi.stubEnv('CREATORDESK_FEISHU_APP_ID','');
  vi.stubEnv('CREATORDESK_FEISHU_APP_SECRET','');
  fixture=freshTestDb();
  configureFeishuSource(fixture.db,{generation:0,url:'https://team.feishu.cn/wiki/sheet123?sheet=abc',headerRow:1});
});
afterEach(()=>{fixture.cleanup();vi.unstubAllEnvs();});

it('reuses the connected local user for the selected sheet without app credentials',async()=>{
  vi.mocked(getFeishuCliStatus).mockResolvedValue({installed:true,authorized:true,message:'已连接'});
  vi.mocked(readFeishuWorkbookWithCli).mockResolvedValue(snapshot);
  const status=await withFeishuConnector(feishuStatus(fixture.db));
  expect(status).toMatchObject({configured:false,connector:{available:true,connected:true}});
  const result=await syncFeishuSource(fixture.db,{generation:1});
  expect(result.receipt.total).toBe(1);
  expect(readFeishuWorkbookWithCli).toHaveBeenCalledWith(expect.objectContaining({wikiToken:'sheet123',sheetId:'abc'}));
  expect(readFeishuWorkbook).not.toHaveBeenCalled();
});

it('preserves the previous snapshot on denied CLI access without switching identities',async()=>{
  vi.stubEnv('CREATORDESK_FEISHU_APP_ID','cli_fixture');vi.stubEnv('CREATORDESK_FEISHU_APP_SECRET','fixture-only');
  vi.mocked(getFeishuCliStatus).mockResolvedValue({installed:true,authorized:false,message:'待连接'});
  vi.mocked(readFeishuWorkbook).mockResolvedValue(snapshot);
  const saved=await syncFeishuSource(fixture.db,{generation:1});
  expect(readFeishuWorkbook).toHaveBeenCalledTimes(1);
  vi.mocked(getFeishuCliStatus).mockResolvedValue({installed:true,authorized:true,message:'已连接'});
  vi.mocked(readFeishuWorkbookWithCli).mockRejectedValueOnce(Error('缺少该工作表权限'));
  await expect(syncFeishuSource(fixture.db,{generation:saved.generation})).rejects.toThrow('缺少该工作表权限');
  expect(readFeishuWorkbook).toHaveBeenCalledTimes(1);
  expect(feishuStatus(fixture.db).receipt).toEqual(saved.receipt);
});
