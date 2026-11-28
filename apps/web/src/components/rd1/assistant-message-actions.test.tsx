import {expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {conversationMarkdown,AssistantMessageActions} from './assistant-message-actions';
import type {AiChatMessage,AiConversation} from '../../../../server/src/domain/ai-workspace-contracts';

const answer:AiChatMessage={id:'a',role:'assistant',createdAt:'2026-11-29T00:01:02Z',replyKind:'answer',model:'合成模型',modelCalls:1,text:'第一段\n\n- **结论**\n- '+('细节'.repeat(4000))};
it('exports multiline user and assistant text in conversation order without cutting long replies or serializing internal data',()=>{
 const chat:AiConversation={id:'one',title:'对话',createdAt:'2026',updatedAt:'2026',messages:[
   {id:'u',role:'user',createdAt:'2026-11-29T00:01:00Z',text:'第一问\n第二行'}, {...answer,discussedCreators:[{id:'internal-only',name:'本机隐藏资料'}]},
 ]};
 const output=conversationMarkdown(chat);
 expect(output.indexOf('## 我')).toBeLessThan(output.indexOf('## AI'));
 expect(output).toContain('第一问\n第二行');expect(output).toContain(answer.text);expect(output).toContain(answer.model);
 expect(output).not.toContain('internal-only');expect(output).not.toContain('本机隐藏资料');
});
it('distinguishes missing model usage from a local reply, and only exposes retry when provided',()=>{
 const model=renderToStaticMarkup(<AssistantMessageActions message={answer} onRetry={()=>{}}/>);
 expect(model).toContain('用量未返回');expect(model).toContain('重新回答');
 const local=renderToStaticMarkup(<AssistantMessageActions message={{...answer,modelCalls:0}}/>);
 expect(local).toContain('复制回复');expect(local).not.toContain('重新回答');expect(local).not.toContain('查看本轮用量');
});
