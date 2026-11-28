import {describe,expect,it,vi} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {ApiError} from '@/lib/api/client';
import {FeishuConnectionCard,FeishuCredentials,FeishuSheetReceipt,emptyConfirmation,generationConflict,officialAuthorizationUrl,type FeishuSourceStatus} from './feishu-source';

const plainSource:FeishuSourceStatus={
  configured:false,credentialSource:'none',url:'',headerRow:1,nameColumn:'',profileColumn:'',
  syncedUrl:null,syncedAt:null,title:null,headers:[],generation:0,receipt:null,
};
const available={available:true,connected:false,status:'未连接'};
function card(source:FeishuSourceStatus,pending:{message:string;authorizationUrl?:string;setupUrl?:string}|null=null,error=''){
  const onConnect=vi.fn(),onCheck=vi.fn();
  const html=renderToStaticMarkup(<FeishuConnectionCard source={source} pending={pending} busy={false} checking={false} error={error} onConnect={onConnect} onCheck={onCheck}/>);
  expect(onConnect).not.toHaveBeenCalled();
  expect(onCheck).not.toHaveBeenCalled();
  return html;
}

describe('飞书连接卡',()=>{
  it('整份同步回执列出每张工作表的实际行数，保留空表与隐藏页',()=>{
    const html=renderToStaticMarkup(<FeishuSheetReceipt sheets={[
      {sheetId:'a',title:'达人',total:7,hidden:false},{sheetId:'b',title:'旧记录',total:0,hidden:true}
    ]}/>);
    expect(html).toContain('各工作表行数（2 张）');
    expect(html).toContain('达人');expect(html).toContain('7 行');
    expect(html).toContain('旧记录（隐藏页）');expect(html).toContain('0 行');
    expect(renderToStaticMarkup(<FeishuSheetReceipt sheets={[]}/>)).toBe('');
  });
  it('已有自建应用仍可发起账号授权',()=>{
    const html=card({...plainSource,configured:true,credentialSource:'local',connector:available});
    expect(html).toContain('未连接');expect(html).toContain('连接飞书');expect(html).not.toContain('bg-emerald-500');
  });
  it('已验证的用户授权可独立显示连接成功',()=>{
    const html=card({...plainSource,connector:{...available,connected:true,status:'已连接'}});
    expect(html).toContain('bg-emerald-500');expect(html).toContain('已连接');expect(html).not.toContain('连接飞书');expect(html).toContain('检查连接');
  });
  it('已发起授权只显示等待，链接由用户打开，原有连接读取失败时可重新检查',()=>{
    const pending={message:'已连接',authorizationUrl:'https://accounts.feishu.cn/fixture'};
    const html=card({...plainSource,connector:available},pending);
    expect(html).toContain('等待授权');expect(html).toContain('href="https://accounts.feishu.cn/fixture"');
    expect(html).toContain('rel="noreferrer"');expect(html).not.toContain('bg-emerald-500');expect(html).not.toContain('已连接');
    const failed=card({...plainSource,connector:{...available,connected:true,status:'已连接'}},null,'连接检查失败');
    expect(failed).toContain('连接状态待核对');expect(failed).toContain('连接检查失败');expect(failed).not.toContain('bg-emerald-500');
  });
  it('旧服务和不可用的授权客户端没有无效连接按钮',()=>{
    expect(card(plainSource)).toContain('可在高级设置中使用应用凭据');
    const missing=card({...plainSource,connector:{available:false,connected:false,status:'未找到飞书客户端'}});
    expect(missing).toContain('未找到飞书客户端');expect(missing).not.toContain('连接飞书');
  });
  it('缺少 CLI 应用绑定时只显示官方设置，完成配置后可连接',()=>{
    const pending={setupUrl:'https://open.feishu.cn/app',message:'完成本机应用配置后，回来连接。'};
    const html=card({...plainSource,connector:available},pending);
    expect(html).toContain('需配置应用');expect(html).toContain('打开飞书应用设置');
    expect(html).toContain('href="https://open.feishu.cn/app"');expect(html).toContain('连接飞书');
    expect(html).toContain(pending.message);expect(html).not.toContain('等待授权');expect(html).not.toContain('打开飞书授权页');
    const connected=card({...plainSource,connector:{...available,connected:true,status:'已连接'}},pending);
    expect(connected).toContain('bg-emerald-500');expect(connected).not.toContain('打开飞书应用设置');
  });
  it('只接受唯一应用设置地址',()=>{
    for(const setupUrl of ['https://open.feishu.cn/app?redirect=foo','http://open.feishu.cn/app','https://accounts.feishu.cn/app','https://open.feishu.cn/app/other']){
      const html=card({...plainSource,connector:available},{setupUrl,message:'检查配置'});
      expect(html).not.toContain('href=');expect(html).not.toContain('等待授权');expect(html).not.toContain('打开飞书应用设置');
    }
  });
  it('授权地址限定飞书官方 HTTPS 域名和子域',()=>{
    for(const host of ['feishu.cn','accounts.feishu.cn','larksuite.com','open.larksuite.com']){
      const url='https://'+host+'/fixture';expect(officialAuthorizationUrl(url)).toBe(url);
    }
    for(const bad of ['http://feishu.cn','https://feishu.cn.invalid','https://notfeishu.cn','https://bad@feishu.cn','https://feishu.cn:998','javascript:void(0)',undefined]){
      expect(officialAuthorizationUrl(bad)).toBeUndefined();
    }
    expect(card({...plainSource,connector:available},{message:'等待',authorizationUrl:'https://feishu.cn.invalid'})).not.toContain('href=');
  });
});

describe('飞书来源首次授权',()=>{
  it('高级设置默认折叠，包含两个空密码框和企业应用授权步骤',()=>{
    const html=renderToStaticMarkup(<FeishuCredentials source="none" appId={null} secret={null}/>);
    expect(html).toContain('<details');expect(html).not.toContain(' open=""');
    expect(html.match(/type="password"/g)).toHaveLength(2);
    expect(html).not.toContain('value=');
    expect(html).toContain('企业自建应用');
    expect(html).toContain('读取知识库节点');
    expect(html).toContain('目标文档的阅读权限');
  });
  it('环境配置隐藏编辑控件，本机凭据可以展开更换',()=>{
    const env=renderToStaticMarkup(<FeishuCredentials source="environment" appId={null} secret={null}/>);
    expect(env).not.toContain('<input');
    expect(env).toContain('环境变量');
    expect(renderToStaticMarkup(<FeishuCredentials source="local" appId={null} secret={null}/>)).toContain('<details');
  });
  it('仅专属错误码或确切兼容文案能进入清空确认',()=>{
    expect(emptyConfirmation(new ApiError('FEISHU_EMPTY_REQUIRES_CONFIRMATION','核对空表',409))).toBe(true);
    expect(emptyConfirmation(new ApiError('INTERNAL','本次工作表没有数据行。请核对来源并确认是否清空飞书来源名单。',409))).toBe(true);
    expect(emptyConfirmation(new ApiError('STATE_CONFLICT','操作失败，无法清空飞书来源名单。',409))).toBe(false);
  });
  it('保留授权失败和凭据保护失败的原始提示',()=>{
    for(const message of ['本机凭据保护不可用，请重新配置飞书应用或使用环境变量','请先配置飞书应用凭据，并授予目标工作表读取权限','飞书数据正在更新，请稍后查看结果']){
      expect(generationConflict(new ApiError('STATE_CONFLICT',message,409))).toBe(false);
    }
    expect(generationConflict(new ApiError('STATE_CONFLICT','来源设置已更新，请刷新后重新核对',409))).toBe(true);
  });
});
