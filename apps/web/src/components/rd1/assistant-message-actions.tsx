import {useState} from 'react';
import {Check,Copy,Database,RotateCcw} from 'lucide-react';
import {Popover,PopoverContent,PopoverTrigger} from '@/components/ui/popover';
import type {AiChatMessage,AiConversation} from '../../../../server/src/domain/ai-workspace-contracts';
import {answerText} from './finder-replies';
import {formatCacheHitPercent,formatExactTokens,formatTokens} from './dsh/token-format';
import {formatMessageClock} from './dsh/message-chrome';

const tokenLocale=(key:'number.thousand'|'number.million'|'number.groupSeparator',params?:{value:string})=>key==='number.groupSeparator'?',':(params?.value??'')+(key==='number.thousand'?'K':'M');
const exact=(n:number)=>formatExactTokens(n,tokenLocale)+' tok';

export function conversationMarkdown(conversation:AiConversation):string {
  return '# '+conversation.title+'\n\n'+(conversation.messages??[]).map(message=>
    '## '+(message.role==='user'?'我':'AI')+'\n\n'+(message.role==='user'?message.text:answerText(message))+'\n\n'+
    (message.role==='assistant'&&message.model?'模型：'+message.model+' · ':'')+message.createdAt
  ).join('\n\n---\n\n')+'\n';
}

export function AssistantMessageActions({message,onRetry,disabled=false}:{message:AiChatMessage;onRetry?:()=>void;disabled?:boolean}) {
  const [copied,setCopied]=useState(false),[copyError,setCopyError]=useState('');
  const usage=message.usage;
  const timestamp=Date.parse(message.createdAt);
  const cacheRead=usage?.cacheReadTokens;
  const validCache=usage&&cacheRead!==undefined&&cacheRead<=usage.inputTokens;
  const hit=validCache?formatCacheHitPercent(cacheRead,usage.inputTokens,1):null;
  const lastInput=message.lastInputTokens??((message.modelCalls??1)===1?usage?.inputTokens:undefined);
  async function copy() {
    try {await navigator.clipboard.writeText(answerText(message));setCopied(true);setCopyError('');}
    catch {setCopied(false);setCopyError('复制失败，请选中回复文字复制。');}
  }
  return <div className="ad-message-footer">
    <button type="button" className="ad-message-icon" aria-label={copied?'已复制回复':'复制回复'} title={copied?'已复制':'复制回复'} onClick={()=>void copy()}>{copied?<Check size={15}/>:<Copy size={15}/>}</button>
    {onRetry&&<button type="button" className="ad-message-icon" aria-label="重新回答" title="基于当前对话重新回答上一条问题" disabled={disabled} onClick={onRetry}><RotateCcw size={15}/></button>}
    {message.modelCalls!==0&&<Popover><PopoverTrigger asChild><button type="button" className="ad-token-pill" aria-label="查看本轮用量"><Database size={14}/>{usage?'用量 '+formatTokens(usage.inputTokens+usage.outputTokens,tokenLocale)+' tok':'用量未返回'}</button></PopoverTrigger>
      <PopoverContent side="top" align="start" className="ad-token-panel" aria-label="本轮用量">
        <header><strong>本轮用量</strong><span>{usage?exact(usage.inputTokens+usage.outputTokens):'未返回'}</span></header>
        <dl>{message.model&&<><dt>模型</dt><dd>{message.model}</dd></>}
          {(message.modelCalls??1)>1&&<><dt>模型调用</dt><dd>{message.modelCalls} 次合计</dd></>}
          {usage?<><dt>输入</dt><dd>{exact(usage.inputTokens)}</dd>
            {validCache&&<><dt>缓存命中</dt><dd>{hit===null?'—':hit+'%'}</dd><dt>未缓存输入</dt><dd>{exact(usage.inputTokens-cacheRead)}</dd><dt>缓存读取</dt><dd>{exact(cacheRead)}</dd></>}
            {usage.cacheWriteTokens!==undefined&&<><dt>缓存写入</dt><dd>{exact(usage.cacheWriteTokens)}</dd></>}
            <dt>输出</dt><dd>{exact(usage.outputTokens)}</dd>
            {usage.reasoningTokens!==undefined&&<><dt>其中思考</dt><dd>{exact(usage.reasoningTokens)}</dd></>}
          </>:<p>服务商没有返回这条回复的用量。</p>}
          {lastInput!==undefined&&!!message.contextWindow&&<><dt>上下文占用</dt><dd>{((lastInput/message.contextWindow)*100).toLocaleString('zh-CN',{maximumFractionDigits:1})}%</dd></>}
        </dl>
      </PopoverContent></Popover>}
    {Number.isFinite(timestamp)&&<time dateTime={message.createdAt} title={new Date(timestamp).toLocaleString('zh-CN')}>{formatMessageClock(timestamp,(key,p)=>key==='clock.md'?`${p?.m}月${p?.d}日`:`${p?.y}年${p?.m}月${p?.d}日`)}</time>}
    {copyError&&<span role="alert" className="ad-error">{copyError}</span>}
  </div>;
}
