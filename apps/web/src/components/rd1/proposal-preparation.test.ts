import {describe,it,expect} from 'vitest';
import {prepareProposal,proposalScopeItems,proposalSaveIssue,safeProjectReturn,restoreProposalScopes,proposalPreparationUrl,approvedScopes,adoptedScopeGroups,confirmationLink,quoteUsable,feedbackTerms} from './proposal-preparation';
import type {Cooperation} from '@/lib/rd1-api';

const coop=(id:string,creatorId:string,scopes:string[],archived=false)=>({id,creatorId,creatorName:`达人${creatorId}`,sequence:1,title:id,archived,deliverables:scopes.map(id=>({id,cancelled:false}))}) as Cooperation;
describe('proposal preparation',()=>{
 it('keeps every selected creator visible, including missing scopes and missing records',()=>{
  const rows=prepareProposal([coop('a1','a',['d1']),coop('b1','b',[]),coop('x1','x',['dx'])],['b','a','missing','a']);
  expect(rows.map(r=>r.creatorId)).toEqual(['b','a','missing']);
  expect(rows.map(r=>r.ready.length)).toEqual([0,1,0]);
  expect(rows[0].cooperations.map(c=>c.id)).toEqual(['b1']);
  expect(prepareProposal([coop('a1','a',['d1'])],[])).toEqual([]);
 });
 it('does not select a cooperation or delivery scope on behalf of the user',()=>{
  const coops=[coop('a1','a',['d1']),coop('a2','a',['d2']),coop('b1','b',['db'],true)];
  expect(prepareProposal(coops,['a','b']).map(r=>r.ready.length)).toEqual([2,0]);
  expect(proposalScopeItems(coops,{})).toEqual([]);
  expect(proposalScopeItems(coops,{a2:['d2'],b1:['db'],foreign:['evil'],a1:['foreign']})).toEqual([{cooperationId:'a2',deliverableIds:['d2'],price:'',tax:'unknown',zero:''}]);
 });
 it('explains missing selections and rejects overlapping or cancelled scopes before save',()=>{
  const coops=[coop('a1','a',['d1'])];
  expect(proposalSaveIssue('名单',[],coops)).toContain('选择');
  const items=proposalScopeItems(coops,{a1:['d1']});
  expect(proposalSaveIssue('名单',items,coops)).toBe('');
  expect(proposalSaveIssue('',items,coops)).toContain('名称');
  expect(proposalSaveIssue('名单',[...items,...items],coops)).toContain('重复');
  expect(proposalSaveIssue('名单',items,[coop('a1','a',[])])).toContain('已变化');
 });
 it('retains project query context only for the exact current project',()=>{
  const target='/projects/p1?tab=commerce&prepare=1&selectedCreators=%5B%22a%22%5D&reviewBatch=b';
  expect(safeProjectReturn(target,'p1')).toBe(target);
  for(const path of ['https://evil.test/projects/p1','//evil.test/projects/p1','/projects/p2','/projects/p1/evil','/\\evil.test/projects/p1','/settings'])expect(safeProjectReturn(path,'p1')).toBe('/projects/p1');
 });
 it('restores only explicit valid scopes after a supplement round trip',()=>{
  const coops=[coop('a1','a',['d1']),coop('b1','b',['d2'],true)];
  coops[0].deliverables.push({id:'cancelled',cancelled:true} as Cooperation['deliverables'][number]);
  expect(restoreProposalScopes('{"a1":["d1","cancelled","foreign","d1"],"b1":["d2"],"foreign":["d1"]}',coops)).toEqual({a1:['d1']});
  expect(restoreProposalScopes('invalid',coops)).toEqual({});
  expect(restoreProposalScopes('{"a1":"d1"}',coops)).toEqual({});
  expect(restoreProposalScopes('{"a1":["d1"]}',[])).toEqual({});
 });
 it('keeps all-project preparation distinct from the 100-person roster selection during round trips',()=>{
  const coops=Array.from({length:125},(_,i)=>coop(`c${i}`,`creator${i}`,[`d${i}`]));
  const rows=prepareProposal(coops);
  expect(rows).toHaveLength(125);
  const original='/projects/p1?tab=commerce&reviewBatch=old&selectedCreators=%5B%22creator0%22%5D';
  const target=new URL(proposalPreparationUrl('p1',original,undefined,proposalScopeItems(coops,{c124:['d124']})),'http://local');
  expect(target.searchParams.get('prepare')).toBe('all');
  expect(target.searchParams.get('selectedCreators')).toBe('["creator0"]');
  expect(target.searchParams.get('reviewBatch')).toBe('old');
  expect(restoreProposalScopes(target.searchParams.get('proposalScopes'),coops)).toEqual({c124:['d124']});
  expect(prepareProposal(coops,target.searchParams.get('prepare')==='all'?undefined:[])).toHaveLength(125);
 });
});

describe('project confirmation handoff',()=>{
 it('keeps only approved and still open items belonging to this cooperation',()=>{
  const c=coop('c1','a',['d1','d2','cancel','confirmed']);
  c.deliverables[2].cancelled=true;c.deliverables[3].locked=true;
  const item={deliverableIds:['d1','d2','cancel','confirmed','foreign'],perDeliverable:{
   d1:{feedback:'approved'},d2:{feedback:'pending'},cancel:{feedback:'approved'},confirmed:{feedback:'approved'},foreign:{feedback:'approved'}
  }};
  expect(approvedScopes(item,c)).toEqual(['d1']);
 });
 it('encodes the source item and return list without treating a project intake batch as feedback',()=>{
  const back='/projects/p?tab=confirm&batchId=intake&selectedCreators=%5B%22a%22%5D';
  const url=new URL(confirmationLink('c',back,'client-batch','feedback-item'),'http://local');
  expect(url.pathname).toBe('/cooperations/c');
  expect(Object.fromEntries(url.searchParams)).toEqual({tab:'commerce',fromBatch:'client-batch',fromItem:'feedback-item',returnTo:back});
 });
 it('requires an adopted, unexpired package covering exactly the available package, permits single-scope itemized prices',()=>{
  const q={id:'q1',status:'valid',taxBasis:'inclusive' as const,validUntil:'2026-11-27',deliverableIds:['i','v'],adoptedDeliverableIds:['i','v'],pricingMode:'package' as const};
  const today='2026-11-27';
  expect(adoptedScopeGroups([q],['i'],today)).toEqual([]);
  expect(adoptedScopeGroups([q],['i','v'],today)).toEqual([{quoteId:'q1',deliverableIds:['i','v']}]);
  expect(adoptedScopeGroups([{...q,pricingMode:'itemized'}],['v','other'],today)).toEqual([{quoteId:'q1',deliverableIds:['v']}]);
  expect(adoptedScopeGroups([{...q,adoptedDeliverableIds:[]}],['i','v'],today)).toEqual([]);
  for(const patch of [{status:'draft'},{validUntil:'2026-11-26'},{taxBasis:'unknown' as const}])
   expect(quoteUsable({...q,...patch},today)).toBe(false);
 });
 it('never transfers a package total or its previous approval to a partial scope',()=>{
  const item={id:'i',deliverableIds:['a','b'],perDeliverable:{a:{feedback:'approved'},b:{feedback:'approved'}},clientPriceCents:600000,clientTaxBasis:'inclusive' as const};
  expect(feedbackTerms('batch',item,['a','b'])).toEqual({price:'6000',tax:'inclusive',feedbackRef:'batch|i'});
  expect(feedbackTerms('batch',item,['a'])).toEqual({price:'',tax:'unknown',feedbackRef:''});
  item.perDeliverable.b.feedback='adjustment';
  expect(feedbackTerms('batch',item,['a','b']).feedbackRef).toBe('');
 });
});
