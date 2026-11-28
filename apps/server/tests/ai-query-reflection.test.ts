import {expect,it} from 'vitest';
import {reflectOnEmptyQuery} from '../src/services/ai-query-reflection.js';
const query={dataset:'cooperation' as const,creatorIds:['private-id'],filters:[{field:'projectName',op:'eq' as const,value:'演示项目'}]};
it('asks about a real constraint after seeing an empty result, without sending identities',async()=>{
 const result=await reflectOnEmptyQuery('查这个项目',query,[],async(_system,input)=>{
  expect(input).toMatchObject({matchedRows:0,limitedToRoster:true,constraints:[{label:'projectName',value:'演示项目'}]});
  expect(JSON.stringify(input)).not.toContain('private-id');
  return {question:'需要核对项目名称，还是继续在当前名单里找？'};
 });
 expect(result).toContain('项目名称');
});
it('keeps the observed answer if reflection fails or suggests unverified numbers',async()=>{
 expect(await reflectOnEmptyQuery('查询',query,[],async()=>{throw Error('offline');})).toBeUndefined();
 expect(await reflectOnEmptyQuery('查询',query,[],async()=>({question:'要换到有 75 人的项目吗？'}))).toBeUndefined();
});
