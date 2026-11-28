import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { CooperationSource, quoteFromSource, sourceFormat, type CooperationDetail, type SourceRecord } from './cooperation-source';

const source:SourceRecord={id:'row',kind:'cooperation',accountId:'acct',accountName:'合成账号',projectName:'项目一',
  priceCents:0,period:'2026-11',sheet:'合作记录',rowNo:3,format:'报备图文',rebate:null};
const c:CooperationDetail={id:'c',projectId:'p',opportunityId:'o',creatorId:'person',creatorName:'合成达人',sequence:1,
  title:'第1次合作',communicationStatus:'to_contact',primaryContactId:null,archived:false,version:1,nextAction:null,
  deliverables:[{id:'d',cooperationId:'c',accountId:'acct',contentType:'image_text',quantity:1,intendedSchedule:null,conditions:null,locked:false,cancelled:false}],
  sourceContext:{matches:[source],recent:[],suggestedId:source.id}};

describe('cooperation source drafts',()=>{
  it('prefills only the same account, known format and single-unit scope, including zero',()=>{
    expect(quoteFromSource(c,c.deliverables)?.price).toBe('0');
    const d=c.deliverables[0];
    for(const scope of [[],[d,d],[{...d,accountId:'other'}],[{...d,quantity:2}],[{...d,contentType:'video' as const}]]){
      expect(quoteFromSource(c,scope)).toBeUndefined();
    }
    expect(sourceFormat('短视频或图文')).toBeUndefined();
  });
  it('shows historical submission prices without turning them into purchase prices',()=>{
    const proposal:SourceRecord={...source,kind:'submission',sheet:'提报记录',priceCents:30000};
    const same={...c,sourceContext:{matches:[proposal],recent:[],suggestedId:proposal.id}};
    expect(quoteFromSource(same,same.deliverables)).toBeUndefined();
    const historical={...c,sourceContext:{matches:[],recent:[proposal],suggestedId:null}};
    expect(renderToStaticMarkup(<CooperationSource cooperation={historical} onUse={()=>{}}/>)).toContain('用此记录填写合作范围');
    expect(quoteFromSource(historical,c.deliverables)).toBeUndefined();
  });
});
