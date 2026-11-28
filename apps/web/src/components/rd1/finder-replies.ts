import type {AiChatMessage,AiChatPlan} from '../../../../server/src/domain/ai-workspace-contracts';

export function answerText(message:AiChatMessage) {
  if(message.error)return message.error;
  if(message.role==='user' || message.replyKind || !message.plan)return message.text;
  if(message.plan.taggingScope || message.plan.action==='prepare_tagging')return message.plan.explanation || message.text;
  const count=message.result?.total ?? Number(message.text.match(/共\s*(\d+)\s*条记录/)?.[1] ?? NaN);
  if(Number.isFinite(count))return count?'找到 '+count.toLocaleString('zh-CN')+' 条记录。':'没有找到符合条件的记录。';
  const summary=message.text.match(/^找到\s*[\d,]+\s*条记录。|^当前条件下没有匹配记录。?/);
  return summary?.[0] ?? '查询结果已保存。';
}

export function hasResultPlan(message?:AiChatMessage):message is AiChatMessage & {plan:AiChatPlan} {
  return !!message && message.role==='assistant' && !message.error && !!message.plan && message.replyKind!=='clarification';
}
export function appliesToTable(message?:AiChatMessage):message is AiChatMessage & {plan:AiChatPlan} {
  return hasResultPlan(message) && !message.plan.taggingScope && message.plan.action!=='prepare_tagging';
}
export function savedReplyScope(message:AiChatMessage) {
  if(message.role!=='assistant' || message.error)return;
  if(message.replyKind==='clarification')return message.clarification?.scope;
  return message.plan?.taggingScope ?? message.plan?.query;
}
