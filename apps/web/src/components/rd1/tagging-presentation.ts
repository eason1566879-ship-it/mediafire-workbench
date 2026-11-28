import type {QueryClient} from '@tanstack/react-query';
import {noPublicationLabel,type TaggingStatus,type TagRun,type TagItem,type TagActivitySummary,type TagVersion,type TagBrowserStatus,type TagAccount,type TagReadSettings} from '../../../../server/src/domain/tagging-contracts';
import {reviewWindow} from '../../../../server/src/domain/review-window';

export const tagStatusKey=['rd1','tagging-status'] as const;
export async function acceptOpenedBrowser(cache:QueryClient,browser:TagBrowserStatus){
 // A GET already in flight may still describe the window before it opened.
 await cache.cancelQueries({queryKey:tagStatusKey,exact:true});
 cache.setQueryData<TaggingStatus>(tagStatusKey,previous=>previous?{...previous,browser}:undefined);
}

type InputQuery={data:unknown;isError:boolean};
export function taggingInputBlocker(accounts:InputQuery|null,pace:InputQuery|null,editingPace:boolean){
 if(accounts?.isError)return '账号名单未能载入，请重新读取。';
 if(accounts&&accounts.data===undefined)return '正在读取达人账号…';
 if(pace?.isError)return '读取设置未能载入，请重新读取。';
 if(pace&&pace.data===undefined)return '正在读取设置…';
 if(editingPace)return '请先保存或取消读取设置。';
 return '';
}

export function taggingConsentScope(settings:TagReadSettings|undefined,accountIds:readonly string[],choices:readonly TagAccount[]){
 const byId=new Map(choices.map(account=>[account.accountId,account]));
 return JSON.stringify([settings?.mode,settings?.intervalSeconds,[...accountIds].sort().map(id=>{
  const account=byId.get(id);
  return [id,account?.creatorId,account?.profileUrl,account?.creatorName,account?.accountName];
 })]);
}

export function verifyTagAccountsBeforeStart(cache:QueryClient,key:readonly string[],settings:TagReadSettings,selected:readonly string[],approvedScope:string):string|Promise<string>{
 const query=cache.getQueryCache().find<TagAccount[]>({queryKey:key,exact:true});
 const failure='未能核对最新账号名单。本次尚未开始，请重新读取并确认名单。';
 function compare(rows:TagAccount[]|undefined){
  return rows&&taggingConsentScope(settings,selected,rows)===approvedScope?'':'所选账号或主页已变化。本次尚未开始，请核对名单并重新勾选同意。';
 }
 if(!query||query.state.status==='error'||query.state.fetchStatus==='paused')return failure;
 if(query.state.fetchStatus==='fetching'){
  const pending=query.promise;
  return pending?pending.then(compare,()=>failure):failure;
 }
 return compare(query.state.data);
}

export type TaggingOperation=''|'opening'|'starting'|'retrying'|'cancelling'|'savingSettings'|'advancing';
export function taggingActionBlocker({status,statusError=false,selectedCount,consent,readonly=false,operation=''}:{status?:TaggingStatus;statusError?:boolean;selectedCount:number;consent:boolean;readonly?:boolean;operation?:TaggingOperation}){
 if(readonly)return '当前项目只读，恢复项目后才能打标。';
 if(operation==='opening')return '正在打开登录窗口，请稍候。';
 if(operation)return '正在处理，请稍候。';
 if(!selectedCount)return '请先选择有有效主页链接的账号。';
 if(statusError)return '连接状态读取失败，请刷新后再试。';
 if(!status)return '正在检查 AI 与浏览器连接…';
 if(!status.modelReady)return '请先配置 AI，再返回本次名单。';
 if(!status.browser.available)return '浏览器暂不可用，请查看连接说明后重试。';
 if(!status.browser.running)return '请先打开登录窗口，查看小红书页面是否可访问。';
 if(!consent)return '请勾选同意读取并发送本次内容。';
 return '';
}

export function summarizeTagRun(run:TagRun){
 const ready=run.items.filter(i=>i.status==='ready').length;
 const noted=run.items.filter(i=>i.status==='noted').length;
 const failed=run.items.filter(i=>i.status==='error').length;
 const cancelled=run.items.filter(i=>i.status==='cancelled').length;
 const pending=run.items.length-ready-noted-failed-cancelled;
 const retryable=run.items.length-ready-noted,active=['queued','running'].includes(run.status);
 const title=run.status==='queued'?'等待开始':run.status==='running'?'正在处理':run.status==='cancelled'?'任务已取消':run.status==='interrupted'?'任务已中断':retryable?'处理结束 · 有账号未完成':noted?'本次处理完成':'本次打标完成';
 return {ready,noted,failed,retryable,pending,cancelled,total:run.items.length,active,title};
}

export type PublicationCheck=Pick<TagActivitySummary,'activity'|'scope'|'windowStart'|'windowEnd'|'checkedPublishedAt'>;
export function publicationLabel(check:PublicationCheck,now=new Date()){
 const verified=noPublicationLabel(check,now);
 if(verified)return verified;
 const current=check.windowEnd===reviewWindow(now).windowEnd;
 if(check.activity==='recent')return current?'近30天有公开发布':`截至 ${check.windowEnd} 的核对期内有公开发布`;
 if(check.activity==='sample_no_recent')return current?'本次抽样未见近30天发布':`本次抽样未见截至 ${check.windowEnd} 的核对期内发布`;
 if(check.activity==='unknown'&&check.checkedPublishedAt)return '近期发布情况待核实';
 return '发布日期待核实';
}
export function publicationEvidence(check:PublicationCheck){
 if(noPublicationLabel(check))return '核对期内没有公开发布的笔记，近期可用于风格判断的笔记为 0 篇。';
 if(check.activity==='sample_no_recent')return '这次结论仅覆盖已抽查的笔记。';
 if(check.activity==='unknown'&&check.checkedPublishedAt){
  const date=check.checkedPublishedAt;
  const range=date<check.windowStart?'，早于核对区间':date>check.windowEnd?'，晚于核对区间':'';
  return `本次核实到的发布日期 ${date}${range}。本次读取的范围不足以判断该账号在核对期内是否有公开发布。`;
 }
 if(check.activity==='unknown'||check.activity==='no_recent')return '本次记录无法确认笔记是否在核对期内发布。';
 return '';
}
export function pendingManualNote(run:TagRun|undefined){
 if(run?.status!=='running'||run.readSettings?.mode!=='manual'||!run.nextNote?.requestId)return null;
 const account=run.items.find(item=>item.accountId===run.nextNote?.accountId&&item.status==='reading');
 return account?{requestId:run.nextNote.requestId,accountName:account.accountName}:null;
}
export function evidenceDate(publishedAt:string,version:Pick<TagVersion,'scope'|'windowStart'|'windowEnd'>){
 if(!publishedAt)return '发布日期待核实';
 if(version.scope!=='sample')return publishedAt;
 const inWindow=publishedAt>=version.windowStart&&publishedAt<=version.windowEnd;
 return publishedAt+(inWindow?' · 近 30 天内':' · 本次日期范围外');
}

const historicalEmptyReads=new Set([
 '没有读到作者、发布日期和正文均可核实的近30天笔记。请检查登录和主页访问状态后重试；原标签保持不变',
 '未读取到有明确发布日期的近30天笔记正文，本次未更新标签；请检查账号登录或重试'
]);
const inspectProfile='在专用浏览器打开本次账号主页，查看近期笔记是否能打开并显示日期和正文，再重试。';

export function tagFailureHelp(item:Pick<TagItem,'error'|'coverage'>){
 const recorded=item.error?.trim()||'任务未记录具体失败原因。';
 const coverage=item.coverage?.trim();
 // Some readers also append the same counts to their error for callers without a coverage field.
 const reason=coverage&&recorded.endsWith(coverage)?recorded.slice(0,-coverage.length).trim()||recorded:recorded;
 if(historicalEmptyReads.has(reason))return {
  reason:'本次未取得可核实的近 30 天笔记。'+(item.coverage?'':'这条记录未区分主页有无笔记链接，也未记录哪些笔记未通过核对。'),
  next:inspectProfile
 };
 if(reason==='近期笔记读取失败，请检查专用浏览器的登录和验证状态后重试；旧标签保留。')return {
  reason:'近期笔记读取失败。这条记录未保存失败的具体步骤。',next:inspectProfile
 };
 if(reason==='达人主页未正常打开，请检查链接或在专用浏览器登录后重试')return {
  reason:'浏览器未打开本次选定的账号主页。',next:'在专用浏览器核对本次主页链接。若地址已变，请更新达人档案后重新选择账号。'
 };
 if(reason.startsWith('没有读到可核实的近期笔记正文。')||reason.startsWith('本次读取没有取得符合条件的近期笔记正文'))return {
  reason,next:'可在专用浏览器核对笔记的作者、日期和正文。若要分析本次日期范围之后的笔记，请从名单发起新任务。'
 };
 if(/^(AI (引用无法对应笔记原文|未返回有效内容分类)|汇总标签缺少逐篇依据|AI 返回(过大|为空|格式无效))/.test(reason)&&!reason.includes('请重试'))return {
  reason,next:'可重试未完成账号。若同一错误再次出现，可在 AI 设置中验证模型的 JSON 响应。'
 };
 if(reason.startsWith('已分析的笔记均缺少明确内容分类，本次保留旧标签'))return {
  reason,next:'可在有新笔记后重新发起打标。'
 };
 return {reason,next:item.error?null:'可重新读取未完成账号，查看本次的读取记录。'};
}
