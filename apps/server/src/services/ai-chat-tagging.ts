import type {Db} from '../db/connection.js';
import type {AiChatPlan} from '../domain/ai-workspace-contracts.js';
import type {LibraryQuery} from '../domain/library-contracts.js';
import {queryLibrary} from './rd1-library.js';
import {resolveResourceRedirect} from './rd1-merge.js';
import {tagAccounts,hasTaggableProfile} from './creator-tagging.js';

type TaggingRequest={kind:'selected'|'unspecified'|'previous'}|{kind:'name';name:string};
// A demonstrative group refers to people in the conversation. Explicit checkbox
// language keeps its original meaning even if the previous answer also named people.
export function discussedGroup(text:string):{count?:number;earlierList?:true}|undefined{
 if(!taggingRequest(text,{}))return;
 const verb=tagVerb.exec(text.normalize('NFKC'));
 if(!verb)return;
 const target=parseTarget(verb.input.slice(0,verb.index));
 const reference: {earlierList?:true} = /推荐|列出|提到/u.test(target)?{earlierList:true}:{};
 if(/(?:勾选|选中|所选)/u.test(target))return;
 if(/^(?:他们|她们|它们|这些|这批|这几|上述|上面|(?:刚才|刚刚|上面|前面|之前)?(?:你)?(?:推荐|提到|列出|说)(?:给我)?的)(?:的|个|位|人|达人|博主|账号|名单|候选|全部|都)*$/u.test(target))return reference;
 const quantity=target.match(/^(?:(?:刚才|刚刚|上面|之前)?(?:你)?(?:推荐|提到|列出)的)?(?:这|那)?([\d一二两三四五六七八九十百]+)(?:个|位|名)?(?:人|达人|博主|账号)$/u);
 if(!quantity)return;
 const n=quantity[1].replace('两','二');
 const digits='零一二三四五六七八九';
 const tens=n.split('十');
 const count=/^\d+$/u.test(n)?Number(n):n==='一百'?100:tens.length===2?(tens[0]?digits.indexOf(tens[0]):1)*10+(tens[1]?digits.indexOf(tens[1]):0):digits.indexOf(n);
 return count>0?{count,...reference}:undefined;
}
const tagVerb=/(?:打(?:一下|一次|一遍|一轮|一个|个|下|上)?\s*(?:AI\s*)?(?:标签|标)|(?:更新|刷新|生成|重做|重跑)(?:一下|一次|个|下)?(?:\s*(?:AI|风格|账号|内容)\s*)*(?:标签|打标))/iu;
const notAnOrder=/(?:别|不要|不必|不用|不需要|不想|取消|停止|暂缓|不能|能否|能不能|可否|可不可以|是否|如何|怎么|为什么|什么是|哪些|哪几个|有没有|有无|帮我查|帮我找|查一下|吗[？?。！!]*$|[?？])/u;
const historicalOrConditional=/(?:已(?:经)?|刚刚|之前|以前|上次|尚未|还没|没有|从未)\s*(?:打标|打过|打了|打标签)|(?:如果|假如|假设|例如|比如|当作|这句话|这段话).*?(?:打标|打过|打了|打标签)|(?:打标|打标签)(?:的)?(?:任务|记录|结果|状态|历史|时间|规则|次数|情况|之后|之前|以后|的话|达人)/u;
const selectedWords=/^(?:(?:我|刚才|刚刚|刚|已经|已|当前|本次|本轮|这里|所有|上面|上述|一并|全部)\s*)*(?:选中|选择|所选|勾选|选好|选的|这几|这两|这些|这批|他们|她们|它们)(?:的|了|中|所有|全部|几|个|几位|位|达人|账号|人|们|名单|对象|候选|结果)*$/u;
const ambiguousWords=/^(?:他|她|它|这个|那个|该|这位|那位|这些|全部|所有|剩下|上面|上次|当前|全库|符合|名单|结果|选中)/u;
const trimMarkup=(text:string)=>text.trim().replace(/^[\s「『“"'《@：:,，]+|[\s」』”"'》,，。！!]+$/gu,'').trim();
function parseTarget(text:string){
 return trimMarkup(text.replace(/^(?:(?:麻烦你|麻烦|辛苦|请问|请你|请|帮我|帮忙|帮|我想要|我想|我要|现在|再帮我|重新|再次|直接|批量|统一|为|给|把|针对|对|将|让|名为|昵称是|昵称为)\s*)+/u,'')
  .replace(/(?:\s*(?:重新|再来|再次|再|批量|统一|也|都|进行|做一次|做个|AI))+\s*$/iu,'')
  .replace(/(?:这(?:个|位)|那(?:个|位))(?:达人|博主|账号|人)\s*$/u,''));
}
export function taggingRequest(text:string,proposal:Record<string,unknown>):TaggingRequest|undefined{
 const normalized=text.normalize('NFKC').trim();
 const verb=tagVerb.exec(normalized);
 if(!verb||notAnOrder.test(normalized)||historicalOrConditional.test(normalized))return;
 const prefix=normalized.slice(0,verb.index);
 if(prefix&&!/(?:给|为|对|把|将|替|帮|麻烦|请|重新|再次|统一|批量|需要|我要|我想|准备|开始|再)$/u.test(prefix)&&!/^(?:请|麻烦|辛苦|给|把|对|为|将|帮|我想|我要|重新|再次|再|批量|统一)/u.test(prefix)&&!selectedWords.test(prefix))return;
 const before=parseTarget(prefix);
 const after=parseTarget(normalized.slice(verb.index+verb[0].length).replace(/^(?:一下|一次|一遍|一轮|下|吧|哦|啊|哈)/u,'').replace(/(?:一下|一次|一遍|吧|哦|啊|哈|谢谢|。|！|!)+$/u,''));
 // parseTarget strips “这位达人” as an honorific after a name. A standalone reference is the subject itself.
 const target=before||after;
 const singular=/^(?:(?:刚才|上面|前面)(?:说的|提到的|聊的)?)?(?:他|她|它|这位|那位|这个|那个|该)(?:达人|博主|账号|人)?$/u;
 if((!before||!after)&&singular.test(target)||
  (!target&&/(?:这|那)(?:个|位)(?:达人|博主|账号|人)\s*$/u.test(prefix)))return {kind:'previous'};
 if(selectedWords.test(target))return {kind:'selected'};
 // A model-proposed name must occur literally in the user's own request. Reject vague/group references.
 const named=proposal.intent==='prepare_tagging'&&typeof proposal.targetName==='string'?trimMarkup(proposal.targetName):'';
 const useModelName=named&&normalized.includes(named)&&(!target||target===named);
 const name=useModelName?named:target;
 if(name&&name.length<=100&&!ambiguousWords.test(name))return {kind:'name',name};
 return {kind:'unspecified'};
}
function hardScope(context:LibraryQuery|undefined,lockDataset:boolean):LibraryQuery{
 return {dataset:context&&(lockDataset||context.feishuSheetId)?context.dataset:'creators',
  ...(context?.creatorId?{creatorId:context.creatorId}:{}),...(context?.creatorIds!==undefined?{creatorIds:context.creatorIds}:{}),
  ...(context?.feishuSheetId?{feishuSheetId:context.feishuSheetId}:{}),...(context?.feishuRowKey?{feishuRowKey:context.feishuRowKey}:{})};
}
function intersect(first:string[]|undefined,second:string[]):string[]{
 if(!first)return second;
 const allowed=new Set(first);
 return second.filter(id=>allowed.has(id));
}
export function taggingEligibility(db:Db,subject:string|undefined,context:LibraryQuery|undefined,locked:boolean){
 if(!subject)return {replyKind:'clarification' as const,text:'你想核对哪位达人的打标条件？告诉我昵称就可以。'};
 const verified=targetedTaggingReply(db,{kind:'previous'},context,locked,[],subject);
 const id=verified.plan.taggingCreatorIds?.[0];
 if(!id)return {replyKind:'clarification' as const,text:verified.plan.explanation};
 const accounts=tagAccounts(db,[id]);
 const ready=accounts.filter(a=>hasTaggableProfile(a.profileUrl));
 const name=db.prepare('SELECT display_name FROM creators WHERE id=?').pluck().get(id);
 return {replyKind:'answer' as const,localFacts:{dataset:'creators' as const,creatorId:id,fields:['profileUrl']},
  text:ready.length?`可以为「${name}」准备打标。已登记 ${ready.length} 个带有效小红书主页链接的账号。你可以直接说“给他打标”，再核对账号并确认开始。`:
   `「${name}」${accounts.length?'的小红书账号还缺少可用的主页链接':'还没有登记小红书账号'}，补齐后就可以准备打标。`};
}
function targetIds(db:Db,request:TaggingRequest,scope:LibraryQuery,selected:string[],previousId?:string){
 if(request.kind==='unspecified')return [];
 const canonical=(id:string)=>resolveResourceRedirect(db,id);
 let ids=scope.creatorIds?.map(canonical);
 if(scope.creatorId)ids=intersect(ids,[canonical(scope.creatorId)]);
 if(request.kind==='selected')ids=intersect(ids,[...new Set(selected.map(canonical))]);
 if(request.kind==='previous')ids=intersect(ids,previousId?[canonical(previousId)]:[]);
 if(ids&&!ids.length)return [];
 const byName=request.kind==='name'?`AND (c.display_name=@name COLLATE NOCASE OR EXISTS
  (SELECT 1 FROM json_each(CASE WHEN json_valid(c.aliases) THEN c.aliases ELSE '[]' END) a WHERE a.type='text' AND a.value=@name COLLATE NOCASE) OR EXISTS
  (SELECT 1 FROM platform_accounts a WHERE a.creator_id=c.id AND (a.nickname=@name COLLATE NOCASE OR a.platform_user_id=@name COLLATE NOCASE)))`:'';
 const lookup=db.prepare(`SELECT c.id FROM creators c WHERE c.archived=0
  AND NOT EXISTS (SELECT 1 FROM merge_redirects r WHERE r.entity_type='creator' AND r.old_id=c.id)
  AND (@ids IS NULL OR c.id IN (SELECT value FROM json_each(@ids))) ${byName} ORDER BY c.id LIMIT 101`).pluck();
 const list=ids?JSON.stringify(ids):null;
 if(request.kind!=='name')return lookup.all({ids:list}) as string[];
 const exact=lookup.all({ids:list,name:request.name}) as string[];
 // Prefer a literal nickname such as “达人说”. Only try the form of address when that literal has no match.
 const withoutTitle=trimMarkup(request.name.replace(/^(?:达人|博主|账号|昵称)\s*/u,''));
 return exact.length||!withoutTitle||withoutTitle===request.name?exact:lookup.all({ids:list,name:withoutTitle}) as string[];
}
export function targetedTaggingReply(db:Db,request:TaggingRequest,context:LibraryQuery|undefined,lockDataset:boolean,selected:string[],previousId?:string,fromDiscussion=false){
 const scope={...hardScope(context,lockDataset),...(fromDiscussion&&context?{filters:context.filters,match:context.match,q:context.q}:{})};
 const ids=targetIds(db,request,scope,selected,previousId);
 const query:LibraryQuery={...scope,creatorIds:ids.length>100?[]:ids,page:1,pageSize:30};
 const result=queryLibrary(db,query);
 const found=new Set<string>();
 let preview=result;
 while(preview.items.length){
  const count=found.size;
  for(const row of preview.items)if(row.creatorId)found.add(row.creatorId);
  if(found.size===count||found.size===ids.length||preview.items.length===preview.total)break;
  // Rows may represent many past collaborations for one person. Once seen, exclude that person from further reads.
  const unchecked=ids.filter(id=>!found.has(id));
  preview=queryLibrary(db,{...query,creatorIds:unchecked,pageSize:100});
 }
 let prompt='';
 if(request.kind==='unspecified')prompt='请告诉我达人姓名，或先勾选达人，再说“给选中的人打标”。';
 else if(request.kind==='selected'&&!selected.length)prompt='请先勾选要打标的达人。';
 else if(ids.length>100)prompt='同名结果较多，请提供具体账号或先勾选达人。';
 else if(!found.size)prompt=request.kind==='name'?`当前范围没有找到「${request.name}」。请核对昵称或账号。`:'当前范围没有匹配到所选达人。请检查查找范围或重新勾选。';
 else if(request.kind==='name'&&found.size>1)prompt=`找到 ${found.size} 位同名达人。请勾选要打标的人，再说“给选中的人打标”。`;
 else if(request.kind==='selected'&&found.size!==new Set(selected.map(id=>resolveResourceRedirect(db,id))).size)prompt='部分已选达人已不在当前范围。请核对名单后重新勾选。';
 if(request.kind==='previous'&&!found.size)prompt=previousId?'当前范围里找不到刚才那位达人，请核对查找范围。':'你想给哪位达人打标？可以告诉我昵称或账号。';
 const label=request.kind==='previous'&&found.size?db.prepare('SELECT display_name FROM creators WHERE id=?').pluck().get([...found][0]):undefined;
 const explanation=prompt||(request.kind==='previous'?`已为「${label}」准备好打标名单。核对账号和读取范围后，就可以开始打标。`:request.kind==='name'?`已找到「${request.name}」，可以核对账号并准备打标。`:`已找到${fromDiscussion?'刚才讨论':'勾选'}的 ${found.size} 位达人，可以核对账号并准备打标。`);
 // Persist only the people actually present in the requested source, even when a matching name exists elsewhere.
 const ordered=fromDiscussion?[...new Set(selected.map(id=>resolveResourceRedirect(db,id)))].filter(id=>found.has(id)):[...found];
 const plan:AiChatPlan={query:{...query,creatorIds:ordered},taggingScope:scope,explanation,unresolved:[],
  ...(!prompt?{action:'prepare_tagging',taggingCreatorIds:ordered}:{})};
 return {plan,result};
}
