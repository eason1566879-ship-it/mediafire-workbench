import {describe,it,expect} from 'vitest';
import {rosterStatusParams,proposalParams,rosterStatusCounts,addedRosterIds,rosterBulkSelection,clearRosterFilters,rosterResourceSearch} from './roster-navigation';
import type {ProjectRosterItem} from '../../../../server/src/domain/tagging-contracts';

describe('roster working context',()=>{
 it('keeps the receipt subset through status switches and never widens malformed input',()=>{
  const params=new URLSearchParams({addedCreators:'["a","b"]',addedCount:'1',existingCount:'1'});
  expect([...addedRosterIds(rosterStatusParams(params,'submitted').get('addedCreators'))!]).toEqual(['a','b']);
  expect(addedRosterIds(rosterStatusParams(params,'all',true).get('addedCreators'))).toBeNull();
  expect(addedRosterIds('bad')?.size).toBe(0);
 });
 it('clears just the roster conditions and searches the resource library without enlarging or selecting the project list',()=>{
  const before=new URLSearchParams({tab:'roster',rosterStatus:'submitted',addedCreators:'["a","b"]',addedCount:'1',existingCount:'1',selectedCreators:'["b"]',
   rosterQ:'人名 + 示例',rosterTag:'好物',rosterActivity:'发布日期待核实',taggedBefore:'2026-11-16',untagged:'1',unsubmitted:'1'});
  const cleared=clearRosterFilters(before);
  expect(Object.fromEntries(cleared)).toEqual({tab:'roster',addedCreators:'["a","b"]',addedCount:'1',existingCount:'1',selectedCreators:'["b"]'});
  const href=new URL(rosterResourceSearch('p',before,' 人名 + 示例 '),'http://local');
  expect(href.pathname).toBe('/resources');
  expect(Object.fromEntries(href.searchParams)).toEqual({projectId:'p',view:'creators',q:'人名 + 示例',returnTo:'/projects/p?'+before});
  const confirmation=new URL(rosterResourceSearch('p',before,'人名 + 示例','person-x'),'http://local');
  expect(Object.fromEntries(confirmation.searchParams)).toEqual({...Object.fromEntries(href.searchParams),projectCreator:'person-x'});
  expect(rosterStatusParams(before,'pending').get('rosterTag')).toBe('好物');
  expect(rosterStatusParams(before,'pending',true).has('rosterActivity')).toBe(false);
 });
 it('can unselect a capped batch while retaining selections outside the filter',()=>{
  const visible=Array.from({length:101},(_,i)=>String(i));
  const first=rosterBulkSelection(['outside'],visible);
  expect(first.available).toBe(99);
  const filled=rosterBulkSelection(first.next,visible);
  expect(filled.mixed).toBe(true);
  expect(filled.next).toEqual(['outside']);
 });
 it('removes retired intake parameters while keeping current selection and filters',()=>{
  const before=new URLSearchParams({batchId:'b1',intake:'new',rosterQ:'留学',untagged:'1',selectedCreators:'["c1"]'});
  const after=rosterStatusParams(before,'submitted');
  expect(after.get('rosterStatus')).toBe('submitted');
  for(const key of ['batchId','intake'])expect(after.has(key)).toBe(false);
  for(const key of ['rosterQ','untagged','selectedCreators'])expect(after.get(key)).toBe(before.get(key));
  expect(before.has('rosterStatus')).toBe(false);
 });
 it('only explicit whole-project navigation clears the working filters',()=>{
  const before=new URLSearchParams({batchId:'b1',rosterQ:'留学',taggedBefore:'2026-11-01',intake:'new',untagged:'1',selectedCreators:'["c1"]'});
  const after=rosterStatusParams(before,'confirmed',true);
  for(const key of ['batchId','rosterQ','taggedBefore','intake','untagged'])expect(after.has(key)).toBe(false);
  expect(after.get('selectedCreators')).toBe('["c1"]');
 });
 it('carries selection and range into preparation, clearing only unrelated tagging state',()=>{
  const next=proposalParams(new URLSearchParams({batchId:'b1',rosterQ:'abc',selectedCreators:'["c1"]',tagging:'1',tagRun:'r1',tagAccounts:'["a1"]'}));
  expect(Object.fromEntries(next)).toEqual({rosterQ:'abc',selectedCreators:'["c1"]',tab:'commerce',prepare:'1'});
 });
 it('counts status tabs within other filters and allows submitted/confirmed overlap',()=>{
  const row=(creatorId:string,submitted:boolean,confirmed:boolean,tags:string[]):ProjectRosterItem=>({creatorId,creatorName:creatorId,opportunityId:creatorId,cooperationIds:[],intake:'new',originalTags:[],aiTags:tags,lastTaggedAt:null,firstImportedAt:null,batchIds:[],submitted,confirmed});
  const rows=[row('a',false,false,[]),row('b',true,true,[]),row('c',true,false,['健身'])];
  expect(rosterStatusCounts(rows,{status:'pending',search:'',untagged:true,unsubmitted:false})).toEqual({all:2,pending:1,submitted:1,confirmed:1});
 });
});
