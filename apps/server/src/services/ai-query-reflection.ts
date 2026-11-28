import type {AiJsonCaller} from '../domain/ai-workspace-contracts.js';
import type {LibraryColumn,LibraryQuery} from '../domain/library-contracts.js';
import {redactAiText} from './ai-model.js';

/** The planner has already run a valid query. A second pass can ask about
 * one of its constraints without receiving result rows or changing the query. */
export async function reflectOnEmptyQuery(
 question:string,query:LibraryQuery,columns:LibraryColumn[],call:AiJsonCaller
):Promise<string|undefined>{
 const labels=new Map(columns.map(column=>[column.key,column.label]));
 const constraints=(query.filters??[]).map(filter=>({
  label:labels.get(filter.field)??filter.field,operator:filter.op,
  ...(filter.value===undefined?{}:{value:redactAiText(filter.value)})
 }));
 const observation={
  question:redactAiText(question),dataset:query.dataset,matchedRows:0,
  constraints,match:query.match??'all',keyword:query.q?redactAiText(query.q):undefined,
  limitedToRoster:query.creatorId!==undefined||query.creatorIds!==undefined,
  limitedToSheet:!!query.feishuSheetId,limitedToRow:!!query.feishuRowKey
 };
 try{
  const reply=await call(
   '本地查询刚返回零条匹配。根据本轮问题和实际执行的条件，找出最值得向用户确认的一处歧义。'+
   '输出 {"question":"一个简短直接的中文追问？"}。如果没有有价值的问题，question 为空。'+
   '可以询问用户希望按哪个条件或字词继续。只问一个问题，不假定零结果的原因，不断言库里的内容、人数、权限或用户意图，不承诺执行操作。',
   observation
  );
  if(typeof reply.question!=='string')return;
  const followup=reply.question.trim();
  // This is a question to the user. Factual statements come from local evidence.
  if(followup.length<3||followup.length>140||!/^([^。！？!?\n]+)[?？]$/u.test(followup))return;
  if(/(?:https?:|<|>|因为|原因是|没有权限|权限不足|已删除|已经执行|已重新|已经查到)/iu.test(followup))return;
  const knownNumbers=new Set(JSON.stringify(observation).match(/\d+(?:\.\d+)?/g)??[]);
  if((followup.match(/\d+(?:\.\d+)?/g)??[]).some(value=>!knownNumbers.has(value)))return;
  return followup;
 }catch{
  // The observed result is still usable even if the follow-up request fails.
  return;
 }
}
