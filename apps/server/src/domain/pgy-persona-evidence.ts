import {isPgyPersonaTag} from './pgy-tag-dictionary.js';

// The model still judges meaning. This guard requires a first-person assertion in the evidence supplied for a persona.
const subject='(?:我(?:们|本人|自己)?|本人)';
const firstPerson='(?:^|[\\s，,：:、。；;！!]|因为|其实|事实上)'+subject;
const timing='(?:(?:目前|现在|本身|自己|正在|一直|已经|还是|也是|刚刚|刚|也|还|就|都|主要)){0,3}';
const modifier='(?:(?:一名|一位|一个|两个|一对|一组|名|位|个|资深|独立|专业|执业|临床|注册|全职|兼职|实习|新手|自由职业|职业|普通)){0,4}';
const boundary='(?=$|[\\s，,。；;：:、！!（）()…]|工作|一职|多年|已有|已经|出身|出道|[一二三四五六七八九十0-9]+年)';
const uncertainty=/假如|如果|倘若|要是|假设|假装|冒充|扮演|误以为|我以为|不是|并非|从未|未曾|不曾|并不|不再|没当过|没做过|其实没有|我想成为|我想当|想象|希望成为|将来要当|梦想是|据说|台词|对话示例|角色设定|虚构故事|小说片段|剧本|[吗？?]/;
const attribution=/(?:他说|她说|他们说|她们说|对我说|告诉我|朋友说|对方说|受访者说|留言说|留言称|回复说|写道|转述|表示)[：:\s，,]*|[^\s，,。；;]{1,12}(?:说|称|回答)[：:]/;

function sentences(text:string):string[]{
 // A character speaking inside quoted dialogue is not necessarily the author.
 return text.replace(/“[^”]*(?:”|$)|「[^」]*(?:」|$)|『[^』]*(?:』|$)|"[^"\n]*(?:"|$)/g,' ').replace(/([：:])[ \t]*\r?\n\s*/g,'$1')
  .match(/[^。！？!?；;\n]+[。！？!?；;]?/g)?.map(sentence=>sentence.trim()).filter(Boolean)??[];
}

function identityStatement(tag:string,clause:string):boolean{
 const label=tag.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
 const role=modifier+label+boundary;
 if(new RegExp(firstPerson+timing+'(?:是|担任|当|从事|做|成为|就是|的职业是|的身份是|自称为|自认是)'+role).test(clause))return true;
 if(new RegExp('(?:作为|身为)'+role+'[，,\\s]*'+subject).test(clause))return true;
 if(tag.endsWith('爱好者')){
  const interest=tag.slice(0,-3);
  return new RegExp(firstPerson+timing+'(?:很|非常|特别)?(?:爱好|热爱|喜欢|痴迷)'+interest+boundary).test(clause);
 }
 if(tag==='留学背景')return new RegExp(firstPerson+'(?:曾经|曾|目前|以前|正在|现在|已)?(?:(?:在|赴|去|来)[\\p{Script=Han}A-Za-z]{1,10})?(?:留过学|留学过|留学时|留学期间|留学了|留学'+boundary+'|是(?:一名|个)?留学生)','u').test(clause)
  &&!/申请|准备|计划|打算|讨论|咨询|采访|介绍|报道|朋友|家人|推荐|帮助|他|她/.test(clause);
 if(tag.endsWith('过来人'))return new RegExp(firstPerson+'(?:曾经|已经|之前|当年|曾|也)?(?:参加过|经历过|通过了|考过|完成了)'+tag.slice(0,-3)+boundary).test(clause);
 if(tag==='独居人群')return new RegExp(firstPerson+timing+'(?:独居|一个人住)'+boundary).test(clause);
 if(tag==='备孕中'||tag==='孕期中'||tag==='孕妈')return new RegExp(firstPerson+timing+'(?:在|处于)?'+(tag==='备孕中'?'备孕':'(?:怀孕|孕期)')+'(?:中|了|第?[一二三四五六七八九十0-9]+(?:周|个月))?'+boundary).test(clause);
 return false;
}

export function hasPgyPersonaEvidence(tag:string,quote:string,source=quote):boolean{
 if(!isPgyPersonaTag(tag))return true;
 if(!quote.trim()||!source.includes(quote))return false;
 const context=sentences(source);
 return sentences(quote).some(excerpt=>identityStatement(tag,excerpt)&&context.some(sentence=>
  sentence.includes(excerpt)&&identityStatement(tag,sentence)&&!uncertainty.test(sentence)&&!attribution.test(sentence)
 ));
}
