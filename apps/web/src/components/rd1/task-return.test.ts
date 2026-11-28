import {describe,expect,it} from 'vitest';
import {safeTaskReturn} from './task-return';
describe('settings task return',()=>{
 it('returns only to exact resource finder and analysis paths with their query context',()=>{
  for(const path of ['/projects/p_123?tab=roster&tagging=1&tagRun=tag_1','/resources','/resources?projectId=p&state=%7B%7D','/resources/ai?tab=tagging','/resources/content-review?taskId=task'])expect(safeTaskReturn(path)).toBe(path);
  for(const path of ['/projects/../settings','/projects/a/b','//other.test','https://other.test','/resources/other','/resources#x','/resources\\evil','/resources\n','/resources?x=\n','/resources/../settings'])expect(safeTaskReturn(path)).toBeNull();
 });
});
