import {renderToStaticMarkup} from 'react-dom/server';
import {describe,expect,it} from 'vitest';
import type {TagAccount,TagItem,TagRun} from '../../../../server/src/domain/tagging-contracts';
import {TagBrowserConnection,TagFailureResult,TaggingBackgroundTasks,TagPublicationResult,TagReadAuthorization,TagReadEvidence,TagSingleDetailLabel,checkedTaggingPreview,expectedTagAccounts,restoreScopedTagAccounts,taggingRosterScope,tagReadConsent} from './tagging-dialog';

describe('新打标任务绑定当前勾选的达人',()=>{
 const account=(creatorId:string,accountId:string):TagAccount=>({creatorId,accountId,accountName:accountId,creatorName:creatorId,profileUrl:'https://www.xiaohongshu.com/user/profile/'+accountId});
 const accounts=[account('one','x1'),account('two','x2')];
 it('同人数换人或换项目均是新名单，翻页引起的排序、重复 ID 不改变范围',()=>{
  const scope=taggingRosterScope(['one','two'],'p');
  expect(taggingRosterScope(['two','one','one'],'p')).toBe(scope);
  expect(taggingRosterScope(['one','three'],'p')).not.toBe(scope);
  expect(taggingRosterScope(['one','two'],'other')).not.toBe(scope);
 });
 it('预览不接收旧名单的账号或无法判定唯一归属的账号',()=>{
  expect(checkedTaggingPreview(accounts,['one','two'])).toEqual(accounts);
  expect(checkedTaggingPreview([accounts[0]],['one','two'])).toEqual([accounts[0]]);
  expect(()=>checkedTaggingPreview(accounts,['two','three'])).toThrow('达人归属');
  expect(()=>checkedTaggingPreview([accounts[0],account('two','x1')],['one','two'])).toThrow('达人归属');
 });
 it('只恢复属于相同完整名单的账号选择，带交集的旧草稿和无范围旧链接回到当前名单默认值',()=>{
  const scope=taggingRosterScope(['one','two']);
  const saved=new URLSearchParams({tagAccounts:'["x1"]',tagScope:scope});
  expect(restoreScopedTagAccounts(saved,scope,accounts)).toEqual(['x1']);
  const swapped=[accounts[0],account('three','x3')];
  expect(restoreScopedTagAccounts(saved,taggingRosterScope(['one','three']),swapped)).toEqual(['x1','x3']);
  saved.delete('tagScope');
  expect(restoreScopedTagAccounts(saved,scope,accounts)).toEqual(['x1','x2']);
  saved.set('tagScope',scope);saved.set('tagAccounts','[]');
  expect(restoreScopedTagAccounts(saved,scope,accounts)).toEqual([]);
 });
 it('提交快照只使用本次账号并保留服务返回的原始主页值，缺失、无效、同人双账号不能提交',()=>{
  const original={...accounts[0],profileUrl:accounts[0].profileUrl+'?source=fixture'};
  expect(expectedTagAccounts(['x1'],[original,accounts[1]])).toEqual([{accountId:'x1',creatorId:'one',profileUrl:original.profileUrl}]);
  expect(expectedTagAccounts(['x1','missing'],accounts)).toBeNull();
  expect(expectedTagAccounts(['x1'],[{...accounts[0],profileUrl:null}])).toBeNull();
  expect(expectedTagAccounts(['x1','x3'],[accounts[0],account('one','x3')])).toBeNull();
 });
});

describe('专用窗口连接提示',()=>{
 const base={busy:false,readonly:false,opening:false,launchError:'打开失败，旧的扫码提示',onOpen:()=>{}};
 const browser={available:true,running:false,message:'请打开窗口'};
 it('shows the current open failure while disconnected',()=>{
  const html=renderToStaticMarkup(<TagBrowserConnection {...base} browser={browser}/>);
  expect(html).toContain('打开失败，旧的扫码提示');
  expect(html).toContain('role="alert"');
  expect(html).toContain('打开登录窗口');
  expect(html).not.toContain(browser.message);
 });
 it('removes obsolete prompts when the window connects and leaves login for the user to verify',()=>{
  const html=renderToStaticMarkup(<TagBrowserConnection {...base} browser={{...browser,running:true}}/>);
  expect(html).toContain('登录窗口已连接');
  expect(html).toContain('可切回');
  expect(html).toContain('可最小化');expect(html).toContain('保持窗口打开');
  expect(html).toContain('若页面要求登录');
  expect(html).not.toMatch(/旧的扫码提示|role="alert"|<button|已登录小红书/);
 });
});

const item:TagItem={
 creatorId:'creator',creatorName:'示例达人',accountId:'account',accountName:'示例账号',
 profileUrl:'https://www.xiaohongshu.com/user/profile/example',status:'error',
 error:null,tags:[],versionId:null,noteCount:0,coverage:''
};
describe('重新进入打标时展示服务已保存的进度与最近失败',()=>{
 const run:TagRun={id:'run',createdAt:'2026-11-28',updatedAt:'2026-11-28',projectId:'project',status:'running',
  readSettings:{mode:'manual',intervalSeconds:12},windowStart:'2026-10-30',windowEnd:'2026-11-28',
  items:[{...item,status:'analyzing',noteCount:4,analyzedCount:2}]};
 it('任务概览提供查看入口，保留手动模式及确实已完成的逐篇进度',()=>{
  const html=renderToStaticMarkup(<TaggingBackgroundTasks active={[run]} busy={false} onView={()=>{}}/>);
  for(const label of ['后台打标任务','示例达人','手动模式','已分析 2 / 4 篇','查看进度'])expect(html).toContain(label);
  expect(html).not.toMatch(/取消未完成部分|读取下一篇|等待手动读取/);
 });
 it('最近一次失败从概览直达结果，展示保存在账号上的失败原因',()=>{
  const issue={...run,status:'completed' as const,items:[{...item,error:'AI 引用无法对应笔记原文，本次未更新标签。'}]};
  const html=renderToStaticMarkup(<TaggingBackgroundTasks active={[]} issue={issue} busy={false} onView={()=>{}}/>);
  expect(html).toContain('最近一次打标有未完成账号');expect(html).toContain('示例达人');expect(html).toContain('AI 引用无法对应笔记原文');expect(html).toContain('查看处理结果');
  expect(html).not.toContain('后台打标任务');expect(renderToStaticMarkup(<TaggingBackgroundTasks active={[]} busy={false} onView={()=>{}}/>)).toBe('');
 });
});
describe('开始与重试前的读取授权',()=>{
 const base={windowStart:'2025-01-01',windowEnd:'2025-01-30',consent:false,disabled:false,scopeDisabled:false,onSampleChange:()=>{},onConsent:()=>{}};
 it('开始和重试共用的新授权区分近期详情核对与允许抽样',()=>{
  expect(tagReadConsent(false)).toEqual({consent:true,sampleConsent:false,readingScope:'recent_details'});
  expect(tagReadConsent(true)).toEqual({consent:true,sampleConsent:true,readingScope:'recent_or_sample'});
 });
 it.each([false,true])('近30天模式允许打开详情核对未知日期，但只发送确认在区间内的本人正文（重试 %s）',retry=>{
  const html=renderToStaticMarkup(<TagReadAuthorization {...base} allowSample={false} retry={retry}/>);
  expect(html).toContain(retry?'重新读取未完成账号':'读取所选账号');
  expect(html).toContain('2025-01-01 至 2025-01-30');
  expect(html).toContain('蒲公英标签字典（2026-11）的博主类目、擅长内容和博主人设');
  expect(html).toContain('博主人设须有本人自述或直接说明其身份的证据');
  expect(html).toContain('主页未标日期时，打开详情核实作者和发布日期');
  expect(html).toContain('确认普通笔记早于区间起始日，或无法核实发布日期是否在区间内时，停止读取该账号');
  expect(html).toContain('置顶笔记的日期不用于判断后续笔记');
  expect(html).toContain('允许打开可能已超期的普通笔记核对日期');
  expect(html).toContain('仅将已核实属于该账号且在区间内的正文发送');
  expect(html).not.toContain('样本');
 });
 it('明确选择抽样时，另行说明可发送旧笔记或日期不明笔记的样本正文',()=>{
  const html=renderToStaticMarkup(<TagReadAuthorization {...base} allowSample retry={false}/>);
  expect(html).toContain('抽取 3 至 5 篇非置顶笔记');
  expect(html).toContain('样本可能较早或发布日期不明');
  expect(html).toContain('允许将近期笔记或上述抽样笔记的正文发送');
 });
 it('单篇实测重试固定为近30天核对，没有抽样入口',()=>{
  const html=renderToStaticMarkup(<TagReadAuthorization {...base} allowSample={false} retry singleDetail/>);
  expect(html).toContain('本次最多打开 1 篇详情');expect(html).toContain('重新读取未完成账号');
  expect(html).not.toMatch(/<select|抽样|样本/);
 });
});
function render(error:string|null,overrides:Partial<TagItem>={}){
 return renderToStaticMarkup(<TagFailureResult item={{...item,error,...overrides}}/>);
}

describe('本次任务的发布核对和零篇结果',()=>{
 function result(activity:TagItem['activity'],overrides:Partial<TagItem>={}){
  return renderToStaticMarkup(<TagPublicationResult item={{...item,status:'noted',scope:'recent',activity,...overrides}} windowStart="2025-01-01" windowEnd="2025-01-30"/>);
 }
 it('仅显示任务记录明确保存的单篇上限',()=>{
  expect(renderToStaticMarkup(<TagSingleDetailLabel limit={1}/>)).toContain('单篇实测 · 最多打开 1 篇');
  for(const limit of [undefined,0,2])expect(renderToStaticMarkup(<TagSingleDetailLabel limit={limit}/>)).toBe('');
 });
 it('窗外详情已核实日期、可用正文为零时仍分别展示，旧记录不推测发布日期',()=>{
  const period={windowStart:'2025-01-01',windowEnd:'2025-01-30'};
  const dated={...item,status:'noted',scope:'recent',activity:'unknown',checkedPublishedAt:'2024-12-12'} as const;
  const checked=renderToStaticMarkup(<><TagPublicationResult {...period} item={dated}/><TagReadEvidence {...period} item={dated}/></>);
  expect(checked).toContain('本次核实到的发布日期');expect(checked).toContain('2024-12-12');
  expect(checked).toContain('早于核对区间');expect(checked).toContain('范围不足以判断该账号在核对期内是否有公开发布');
  expect(checked).toContain('近期发布情况待核实');expect(checked).not.toMatch(/发布日期待核实|发布日期无法核实|30天无发布/);
  expect(checked).toContain('可用于判断风格的正文 0 篇');
  const historical=renderToStaticMarkup(<TagReadEvidence {...period} item={{...item,status:'noted',checkedAt:'2025-01-30'}}/>);
  expect(historical).not.toContain('本次核实到的发布日期');expect(historical).not.toContain('2025-01-30');
 });
 it('区分核实无发布、日期未知，以及有发布但正文不足三种零篇原因',()=>{
  const none=result('no_recent'),unknown=result('unknown'),recent=result('recent');
  expect(none).toContain('截至 2025-01-30 的30天无发布');expect(none).toContain('0 篇');
  expect(unknown).toContain('发布日期待核实');expect(unknown).not.toContain('无发布');
  expect(recent).toContain('已核实近期有发布，正文不足');expect(recent).toContain('0 篇');expect(recent).not.toContain('发布日期待核实');
  for(const html of [none,unknown,recent])expect(html).toContain('本次未生成新的风格标签');
 });
 it('抽样、先前失败和仍在读取的任务都不能被当作已证实无发布',()=>{
  const sample=result('sample_no_recent',{scope:'sample',noteCount:2});
  expect(sample).toContain('本次抽样');expect(sample).not.toContain('无发布');
  for(const status of ['error','cancelled','reading'] as const)expect(result('no_recent',{status})).toBe('');
 });
 it('严格模式按当次日志解释零次打开，仅在有记录时归因于主页日期，保留过去任务事实',()=>{
  const coverage='主页发现 30 个笔记链接，已尝试打开 0 篇，0 篇有可核实的作者与正文。';
  const strict=result('unknown',{coverage});
  expect(strict).toContain('当次记录显示已尝试打开 0 篇详情');expect(strict).not.toMatch(/当次主页卡片|下次|抽样/);
  const dated=result('unknown',{coverage:coverage+'主页未提供可核实日期的笔记卡片，本次无法确认近期发布情况。'});
  expect(dated).toContain('当次主页卡片未提供可核实的发布日期');expect(dated).not.toContain('下次');
  for(const other of [coverage.replace('打开 0 篇','打开 10 篇'),'未取得可用正文']){
   expect(result('unknown',{coverage:other})).not.toContain('已尝试打开 0 篇');
  }
  const allowed=renderToStaticMarkup(<TagPublicationResult item={{...item,status:'noted',activity:'unknown',scope:'recent',coverage}} windowStart="2025-01-01" windowEnd="2025-01-30" allowSample/>);
  expect(allowed).not.toContain('当次记录显示已尝试打开 0 篇详情');
 });
});

describe('打标结果的账号失败记录',()=>{
 it.each([
  '没有读到作者、发布日期和正文均可核实的近30天笔记。请检查登录和主页访问状态后重试；原标签保持不变',
  '未读取到有明确发布日期的近30天笔记正文，本次未更新标签；请检查账号登录或重试'
 ])('旧任务的零条正文保留为未知原因',reason=>{
  const html=render(reason);
  expect(html).toContain('本次未取得可核实的近 30 天笔记');
  expect(html).toContain('这条记录未区分');
  expect(html).toContain('查看近期笔记');
  expect(html).not.toMatch(/要求登录|检查登录|没有发布|格式已变/);
 });
 it('在首层展示保存的发现、打开和排除依据',()=>{
  const reason='没有读到可核实的近期笔记正文。';
  const coverage='主页发现 12 个笔记链接，已打开 11 篇，0 篇有可核实的近期正文。日期无法核实 4 篇，超出时间范围 7 篇。尚有 1 个链接未打开。';
  const html=render(reason+coverage,{coverage});
  expect(html).toContain(reason);
  expect(html).toContain(coverage);
  expect(html.split(coverage)).toHaveLength(2);
  expect(html).toContain('从名单发起新任务');
  expect(html).not.toContain('<details');
  expect(html).toContain('复制本次主页链接');
 });
 it.each(['小红书需要登录，读取已停止。请在专用浏览器自行登录后重试','小红书要求安全验证，读取已停止。请在专用浏览器完成验证后重试','本地标签保存失败，旧标签保留，请重试。'])('显示已记录的具体原因及下一步',reason=>{
  expect(render(reason)).toContain(reason);
 });
 it('推断不出具体步骤的旧浏览器失败也不要求重新登录',()=>{
  const html=render('近期笔记读取失败，请检查专用浏览器的登录和验证状态后重试；旧标签保留。');
  expect(html).toContain('未保存失败的具体步骤');
  expect(html).not.toContain('登录');
 });
 it('模型验证失败时保留已读计数和具体错误',()=>{
  const reason='AI 引用无法对应笔记原文，本次未更新标签';
  const html=render(reason,{noteCount:4});
  expect(html).toContain(reason);
  expect(html).toContain('已取得 4 篇笔记文字');
  expect(html).toContain('重试未完成账号');
  expect(html).not.toContain('登录');
 });
 it('无错误文本或无有效主页时仍能查看已有读取记录',()=>{
  const html=render(null,{coverage:'主页发现 3 个笔记链接',profileUrl:'https://example.com/test'});
  expect(html).toContain('未记录具体失败原因');
  expect(html).toContain('主页发现 3 个笔记链接');
  expect(html).not.toContain('复制本次主页链接');
 });
});
