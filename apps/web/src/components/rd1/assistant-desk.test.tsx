import {describe, expect, it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {MemoryRouter} from 'react-router-dom';
import type {AiChatMessage, AiConversation} from '../../../../server/src/domain/ai-workspace-contracts';
import type {LibraryQuery, LibraryResult} from '../../../../server/src/domain/library-contracts';
import {readDeskScope} from './assistant-scope';
import {AssistantDesk, answerText} from './assistant-desk';
import {clearReturnedConversation,deskResourceReturn,returnWithDeskReply} from './assistant-return';
import {FinderMessage} from './library-find';
import {appliesToTable,savedReplyScope} from './finder-replies';

const plan:LibraryQuery={dataset:'creators',creatorIds:[],q:'器材',filters:[{field:'aiCurrentTags',op:'contains',value:'测评'}],match:'all',sort:{field:'displayName',direction:'asc'}};
const result:LibraryResult={
  page:1,pageSize:30,total:45,totalBeforeFilter:100,sources:[],grain:'达人',
  columns:[{key:'aiCurrentTags',label:'最新 AI 标签',origin:'standard',type:'text',defaultVisible:true}],
  items:[
    {id:'row1',creatorId:'c1',values:{displayName:'合成甲',aiCurrentTags:['测评']}},
    {id:'row2',values:{displayName:'身份待查乙'}},
  ],
};
function renderDesk(entry:{pathname:string;search:string;state?:Record<string,string>}, message?:AiChatMessage | AiChatMessage[]) {
  const qc=new QueryClient({defaultOptions:{queries:{retry:false}}});
  qc.setQueryData(['assistant-desk','history'],[]);
  qc.setQueryData(['assistant-desk','models'],{defaultId:'a',profiles:[
    {id:'a',label:'默认模型',model:'a',hasKey:true,enabled:true}, {id:'b',label:'复核模型',model:'b',hasKey:true,enabled:true},
  ]});
  if(message){
    const chat:AiConversation & {profileId:string;projectId:string}={id:'one',createdAt:'now',updatedAt:'now',title:'保存的查询',messages:Array.isArray(message)?message:[message],profileId:'b',projectId:'saved'};
    qc.setQueryData(['assistant-desk','chat','one'],{pages:[chat],pageParams:['']});
    qc.setQueryData(['assistant-desk','target','saved'],{id:'saved',name:'原项目'});
  }
  return renderToStaticMarkup(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[entry]}><AssistantDesk/></MemoryRouter></QueryClientProvider>);
}
describe('独立 AI 工作台的范围与历史',()=>{
  it('retains the complete entry query, including an empty creator scope and a pinned source row',()=>{
    expect(readDeskScope(new URLSearchParams({query:JSON.stringify(plan)}))).toEqual(plan);
    const row={dataset:'feishu',feishuSheetId:'a',feishuRowKey:'r',creatorId:'c'};
    expect(readDeskScope(new URLSearchParams({dataset:'feishu',feishuSheetId:'a',query:JSON.stringify(row)}))).toEqual(row);
    expect(readDeskScope(new URLSearchParams())).toBeUndefined();
  });
  it('rejects damaged or conflicting links without widening to the entire library',()=>{
    const cases:Record<string,string>[]=[{query:'broken'}, {query:'{"dataset":"source"}'}, {query:'{"dataset":"creators","creatorIds":false}'},
      {dataset:'creators',feishuSheetId:'s'}, {dataset:'feishu',query:JSON.stringify(plan)}, {query:'{"dataset":"feishu","feishuSheetId":"a"}',feishuSheetId:'b'}];
    for(const params of cases) expect(()=>readDeskScope(new URLSearchParams(params))).toThrow('范围');
  });
  it('renders a general conversation and readable rich text with both tools off by default',()=>{
    const html=renderDesk({pathname:'/assistant',search:'?conversation=one'},{
      id:'a',role:'assistant',replyKind:'answer',createdAt:'now',text:'**两种做法**\n\n- 先问清目的\n- 比较 `成本`',result,
      plan:{query:plan,explanation:'既有查询',unresolved:[],action:'prepare_tagging',taggingCreatorIds:['c1']},
    });
    expect(html).toContain('aria-label="工具"');expect(html).toContain('aria-label="消息"');
    expect(html).toContain('<strong>两种做法</strong>');expect(html).toContain('<li>比较 <code>成本</code></li>');
    for(const hidden of ['aria-label="查找范围"','核对打标账号','选择 合成甲','查看这次结果'])expect(html).not.toContain(hidden);
  });
  it('opens the quick finder draft and model with a single explicit send action',()=>{
    const html=renderDesk({pathname:'/assistant',search:'',state:{finderDraft:'待继续的问题',profileId:'b'}});
    expect(html).toContain('待继续的问题');expect(html).toContain('value="b" selected');
    expect(html).not.toMatch(/aria-label="发送问题"[^>]*disabled/);
    expect(html).toContain('发送范围与模型');expect(html).not.toContain('同意本次发送');
    expect(html).toContain('value="auto" selected');
  });
  it('keeps automatic mode when the previous answer happened to query a single Feishu sheet',()=>{
    const html=renderDesk({pathname:'/assistant',search:'?conversation=one'},[
      {id:'u',role:'user',createdAt:'now',text:'找一下资料',searchScope:null,businessEnabled:true},
      {id:'a',role:'assistant',createdAt:'now',text:'找到了',plan:{query:{dataset:'feishu',feishuSheetId:'s'},explanation:'核对',unresolved:[]}},
    ]);
    expect(html).toContain('value="auto" selected');
  });
  it('recovers the historical model, target project, constraints, usage and identity-linked result selection',()=>{
    const html=renderDesk({pathname:'/assistant',search:'?conversation=one&projectId=other&dataTool=1&tagTool=1'},{
      id:'answer',role:'assistant',createdAt:'now',text:'历史说明。共 45 条记录。',model:'模型乙',historyMessageCount:4,contextWindow:10000,usage:{inputTokens:500,outputTokens:60},
      result,plan:{query:plan,explanation:'按测评标签匹配。',unresolved:['样品试用情况']},
    });
    for(const s of ['原项目','指定 0 位达人','找到 45 条记录。','合成甲','选择 合成甲','查询说明 · 1 项待核实','5%','4 条历史消息','按当前资料查看下一页','value="b" selected'])expect(html).toContain(s);
    expect(html).not.toContain('历史说明。共');expect(html).toMatch(/<details class="ad-reply-info"><summary>查询说明/);
    expect(html).not.toContain('选择 身份待查乙');expect(html).not.toContain('/projects/other');
  });
  it('keeps actionable target clarification in the response and exposes a direct account check only for a unique, verified result',()=>{
    const message:AiChatMessage={id:'tag',role:'assistant',text:'请勾选同名达人。',createdAt:'now',result,plan:{
      query:plan,taggingScope:{dataset:'creators'},explanation:'请勾选同名达人。',unresolved:[],
    }};
    expect(answerText(message)).toBe('请勾选同名达人。');
    const route={pathname:'/assistant',search:'?conversation=one&tagTool=1'};
    expect(renderDesk(route,message)).not.toContain('核对打标账号');
    const single:AiChatMessage={...message,plan:{...message.plan!,action:'prepare_tagging',taggingCreatorIds:['c1']}};
    expect(renderDesk(route,single)).toContain('核对打标账号');
    const batch={...message,plan:{...message.plan!,action:'prepare_tagging' as const,taggingCreatorIds:['c1','off-page']}};
    expect(renderDesk(route,batch)).toContain('已核对 2 位达人');
    expect(renderDesk(route,{...single,result:{...result,items:[],total:0}})).not.toContain('核对打标账号');
  });
  it('keeps an unknown usage report distinct from zero tokens on older records',()=>{
    const html=renderDesk({pathname:'/assistant',search:'?conversation=one'},{id:'m',role:'assistant',createdAt:'now',text:'旧回复'});
    expect(html).toContain('未返回本轮用量');expect(html).not.toContain('输入 0 tokens');
  });
  it('shows the exact evidence-based answer in both conversations and reports context usage for a single model call',()=>{
    const msg:AiChatMessage={id:'answer',role:'assistant',replyKind:'answer',createdAt:'now',
      text:'2 个账号在报价上相近。\n第一位的参考依据是最近一条已确认报价。',plan:{query:plan,explanation:'已比较报价',unresolved:[]},result,
      model:'模型甲',modelCalls:2,lastInputTokens:470,contextWindow:10000,usage:{inputTokens:980,outputTokens:120}};
    const route={pathname:'/assistant',search:'?conversation=one'};
    const desk=renderDesk(route,msg);
    const quick=renderToStaticMarkup(<FinderMessage item={msg} active disabled={false} columns={[]} onOpen={()=>{}} onTag={()=>{}}/>);
    for(const html of [desk,quick]){
      expect(html).toContain(msg.text);expect(html).toContain('2 次模型调用合计');expect(html).not.toContain('找到 45 条记录');
    }
    expect(desk).toContain('4.7%');expect(desk).not.toContain('9.8%');
    expect(renderDesk(route,{...msg,lastInputTokens:undefined})).not.toContain('占配置窗口');
    expect(appliesToTable(msg)).toBe(true);
    const local={...msg,modelCalls:0,model:undefined,usage:undefined,lastInputTokens:undefined};
    const localQuick=renderToStaticMarkup(<FinderMessage item={local} active disabled={false} columns={[]} onOpen={()=>{}} onTag={()=>{}}/>);
    for(const html of [renderDesk(route,local),localQuick]){
      expect(html).toContain('本轮通过本机查询完成');expect(html).not.toContain('未返回');
    }
  });
  it('restores the clarification scope, keeps the current table and holds previous target actions behind their historical reply',()=>{
    const scope:LibraryQuery={dataset:'feishu',feishuSheetId:'only',feishuRowKey:'row',creatorIds:[],q:'原筛选'};
    const proposal={...plan,q:'尚未确认的条件'};
    const past:AiChatMessage={id:'old',role:'assistant',createdAt:'now',text:'旧名单',result,
      plan:{query:plan,action:'prepare_tagging',taggingScope:plan,taggingCreatorIds:['c1'],explanation:'之前核对的目标',unresolved:[]}};
    const question:AiChatMessage={id:'ask',role:'assistant',createdAt:'now',replyKind:'clarification',
      text:'想比较最近一次提报，还是所有历史提报？',clarification:{scope,options:[{label:'最近一次',query:proposal}]},
      result:{...result,items:[],total:0},plan:{query:proposal,explanation:'尚未确认',unresolved:[]}};
    const before='/resources?'+new URLSearchParams({view:'feishu',state:JSON.stringify({query:scope,columns:['original:达人']}),
      selectedCreators:'["c1"]',resourceTool:'find'});
    const back=new URL(returnWithDeskReply(before,'one',question)!,'http://localhost').searchParams;
    expect(back.get('state')).toEqual(new URL(before,'http://localhost').searchParams.get('state'));
    expect([back.get('findConversation'),back.get('findMessage'),back.get('selectedCreators')]).toEqual(['one','ask','["c1"]']);
    expect(appliesToTable(question)).toBe(false);expect(savedReplyScope(question)).toEqual(scope);
    const html=renderDesk({pathname:'/assistant',search:'?conversation=one&dataTool=1'},[past,question]);
    expect(html).toContain('回答上面的问题');expect(html).toContain('指定原表行');expect(html).toContain('原筛选');
    expect(html).not.toContain('核对打标账号');
    const quick=renderToStaticMarkup(<FinderMessage item={question} active disabled={false} applied={proposal} columns={[]} onOpen={()=>{}} onTag={()=>{}}/>);
    for(const output of [html,quick]){
      expect(output).toContain(question.text);
      for(const bad of ['没有符合条件的记录','参考查询匹配了 0','准备打标','尚未确认的条件'])expect(output).not.toContain(bad);
    }
    const noPlan={...question,plan:undefined,result:undefined};
    expect(answerText(noPlan)).toEqual(question.text);expect(savedReplyScope(noPlan)).toEqual(scope);
  });
  it('returns to the source view with the accepted query and linked chat, retaining the same-sheet layout',()=>{
    const old=new URLSearchParams({view:'creators',resourceTool:'find',projectId:'p',state:JSON.stringify({query:{dataset:'creators'},columns:['displayName']}),selectedCreators:'["c"]'});
    const raw='/resources?'+old;
    expect(deskResourceReturn(raw)).toBe(raw);
    const reply:AiChatMessage={id:'response',role:'assistant',text:'',createdAt:'now',plan:{query:plan,explanation:'test',unresolved:[]}};
    const back=new URL(returnWithDeskReply(raw,'chat',reply)!,'http://localhost').searchParams;
    const tagging={...reply,plan:{...reply.plan!,taggingScope:{dataset:'creators' as const},query:{dataset:'creators' as const,creatorIds:['target']}}};
    const afterTag=new URL(returnWithDeskReply(raw,'chat',tagging)!,'http://localhost').searchParams;
    expect(afterTag.get('state')).toBe(old.get('state'));
    expect(afterTag.get('findMessage')).toBe(tagging.id);
    expect(JSON.parse(back.get('state')!)).toEqual({query:plan,columns:['displayName']});
    expect([back.get('findConversation'),back.get('findMessage'),back.get('selectedCreators'),back.get('projectId')]).toEqual(['chat','response','["c"]','p']);
    const cleared=new URL(clearReturnedConversation('/resources?'+back,'chat')!,'http://localhost').searchParams;
    expect([cleared.get('findConversation'),cleared.get('findMessage'),cleared.get('state')]).toEqual([null,null,back.get('state')]);
    for(const url of ['/assistant','//remote.example/resources','/resources/ai','/projects/other'])expect(deskResourceReturn(url)).toBeNull();
  });
});
