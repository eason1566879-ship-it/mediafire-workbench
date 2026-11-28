import {afterEach,expect,it,vi} from 'vitest';
import {rd1} from './rd1-api';

afterEach(()=>vi.unstubAllGlobals());

it('keeps account queries and login-window actions from refreshing their own workspace queries',async()=>{
 const window=new EventTarget(),changed=vi.fn();
 window.addEventListener('rd1-data-changed',changed);
 vi.stubGlobal('window',window);
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({data:{ok:true}})));
 for(const path of ['/library/filter-values','/library/query','/tagging/accounts','/content-review/accounts','/tagging/browser/open']){
  await rd1(path,{});
 }
 await rd1('/tagging/status');
 expect(changed).not.toHaveBeenCalled();
 await rd1('/tagging/runs',{});
 expect(changed).toHaveBeenCalledTimes(1);
});
