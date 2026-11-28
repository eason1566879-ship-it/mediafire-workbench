import {describe,it,expect} from 'vitest';
import {freshTestDb} from './helpers.js';
import {saveResource,resolveIdentity} from '../src/services/rd1-identity.js';
import {getEntityFields,saveEntityFields} from '../src/services/rd1-fields.js';
import {createDefinition,deactivateDefinition} from '../src/services/custom-field-service.js';
import {previewResourceMerge,mergeResources} from '../src/services/rd1-merge.js';
import {createProject,addCandidates,addDeliverable,getCooperation} from '../src/services/rd1-projects.js';
import {saveQuote,adoptQuote,validateConfirmation,saveBatch,lockBatch,markSubmitted,recordFeedback} from '../src/services/rd1-commerce.js';

describe('independent final RD1 audit',()=>{
 it.each(['identity_old_quote','identity_new_quote_old_consent','nickname_only'] as const)('checks account identity and previous proposal consent: %s',(scenario)=>{
  const f=freshTestDb();try{
   const creator=saveResource(f.db,{displayName:'账号变更验收',accounts:[{platform:'xiaohongshu',namespace:'user_id',platformUserId:'old-account'}],idempotencyKey:'identity'});
   const project=createProject(f.db,{name:'身份同意核对',idempotencyKey:'project'});
   const [co]=addCandidates(f.db,project.id,{creatorIds:[creator.id],idempotencyKey:'candidate'});
   const delivery=addDeliverable(f.db,co.id,{accountId:creator.accounts[0].id,contentType:'video',quantity:1,version:co.version,idempotencyKey:'delivery'});
   const version=()=>getCooperation(f.db,co.id).version;
   let quote=saveQuote(f.db,{cooperationId:co.id,providerName:'验收供应方',pricingMode:'package',deliverableIds:[delivery.id],packageAmountCents:10000,taxBasis:'inclusive',version:version(),idempotencyKey:'quote'});
   adoptQuote(f.db,co.id,{quoteId:quote.id,version:version(),idempotencyKey:'adopt'});
   const batch=saveBatch(f.db,{projectId:project.id,items:[{cooperationId:co.id,deliverableIds:[delivery.id],clientPriceCents:20000,clientTaxBasis:'inclusive'}],idempotencyKey:'batch'});
   lockBatch(f.db,batch.id,{version:batch.version,idempotencyKey:'lock'});
   markSubmitted(f.db,batch.id,{version:batch.version+1,idempotencyKey:'submitted'});
   recordFeedback(f.db,batch.id,{version:batch.version+2,itemId:batch.items[0].id,perDeliverable:{[delivery.id]:{feedback:'approved'}},idempotencyKey:'feedback'});
   saveResource(f.db,{id:creator.id,displayName:creator.displayName,version:creator.version,accounts:[{...creator.accounts[0],platformUserId:scenario==='nickname_only'?'old-account':'different-account',nickname:'新昵称'}],idempotencyKey:'identity-changed'});
   if(scenario==='identity_new_quote_old_consent'){
    quote=saveQuote(f.db,{cooperationId:co.id,providerName:'验收供应方',pricingMode:'package',deliverableIds:[delivery.id],packageAmountCents:10000,taxBasis:'inclusive',version:version(),idempotencyKey:'new-quote'});
    adoptQuote(f.db,co.id,{quoteId:quote.id,version:version(),idempotencyKey:'adopt-new'});
   }
   const basis={time:'2026-10-27T10:00:00+08:00',channel:'电话',summary:'同意该报价及交付范围'};
   const check=validateConfirmation(f.db,{cooperationId:co.id,quoteGroups:[{quoteId:quote.id,deliverableIds:[delivery.id],clientPriceCents:20000,clientTaxBasis:'inclusive',creatorBasis:JSON.stringify(basis),clientBasis:JSON.stringify({...basis,batchId:batch.id,itemId:batch.items[0].id})}],schedule:'双方同意十一月',version:version(),idempotencyKey:'validate'});
   expect(check.valid).toBe(scenario==='nickname_only');
  }finally{f.cleanup();}
 });
 it.each(['2026-02-31','2026-13-01','2025-02-29','2026-02-31T10:00:00+08:00','2025-02-29T00:00:00Z','2026-02-31 10:00:00'])('rejects an impossible custom-field calendar date %s atomically',(date)=>{
  const f=freshTestDb();try{
   const creator=saveResource(f.db,{displayName:'日期验收',idempotencyKey:'creator'});
   const field=createDefinition(f.db,{entityType:'creator',displayName:'观察日期',fieldType:'date'});
   const current=getEntityFields(f.db,'creator',creator.id),before=f.db.serialize();
   expect(()=>saveEntityFields(f.db,'creator',creator.id,{version:current.version,values:[{fieldId:field.id,value:date}],idempotencyKey:'bad-date'})).toThrow();
   expect(f.db.serialize()).toEqual(before);
  }finally{f.cleanup();}
 });
 it('rejects stale definitions and rolls back an invalid second custom field',()=>{
  const f=freshTestDb();try{
   const creator=saveResource(f.db,{displayName:'字段事务',idempotencyKey:'creator'});
   const first=createDefinition(f.db,{entityType:'creator',displayName:'文本',fieldType:'text'});
   const second=createDefinition(f.db,{entityType:'creator',displayName:'数量',fieldType:'number'});
   let current=getEntityFields(f.db,'creator',creator.id),before=f.db.serialize();
   expect(()=>saveEntityFields(f.db,'creator',creator.id,{version:current.version,values:[{fieldId:first.id,value:'不应残留'},{fieldId:second.id,value:'不是数字'}],idempotencyKey:'invalid-second'})).toThrow();
   expect(f.db.serialize()).toEqual(before);
   deactivateDefinition(f.db,first.id);
   expect(()=>saveEntityFields(f.db,'creator',creator.id,{version:current.version,values:[{fieldId:second.id,value:0}],idempotencyKey:'stale-definition'})).toThrow();
   current=getEntityFields(f.db,'creator',creator.id);
   const saved=saveEntityFields(f.db,'creator',creator.id,{version:current.version,values:[{fieldId:second.id,value:0}],idempotencyKey:'valid-zero'});
   expect(saved.fields.find(x=>x.id===second.id)?.value).toBe(0);
  }finally{f.cleanup();}
 });
 it('retains primary and profile identities after a manual merge without letting them create a new resource',()=>{
  const f=freshTestDb();try{
   const source=saveResource(f.db,{displayName:'别名来源',accounts:[{platform:'xiaohongshu',namespace:'pgy_id',platformUserId:'00042',profileUrl:'https://www.xiaohongshu.com/user/profile/account-alias'}],idempotencyKey:'source'});
   const target=saveResource(f.db,{displayName:'保留主体',idempotencyKey:'target'});
   const preview=previewResourceMerge(f.db,{sourceId:source.id,targetId:target.id});
   mergeResources(f.db,{sourceId:source.id,targetId:target.id,sourceVersion:source.version,targetVersion:target.version,previewHash:preview.previewHash,fieldChoices:Object.fromEntries(preview.fields.map(field=>[field.field,'target' as const])),idempotencyKey:'merge'},()=>({id:'test-protective-backup'}));
   expect(resolveIdentity(f.db,{platform:'xiaohongshu',namespace:'pgy_id',platformUserId:'00042'}).matches).toEqual([target.id]);
   expect(resolveIdentity(f.db,{platform:'xiaohongshu',namespace:'user_id',platformUserId:'account-alias'}).matches).toEqual([target.id]);
   expect(()=>saveResource(f.db,{displayName:'不能重复',accounts:[{platform:'xiaohongshu',namespace:'user_id',platformUserId:'account-alias'}],idempotencyKey:'duplicate'})).toThrow();
   expect(f.db.pragma('foreign_key_check')).toEqual([]);
  }finally{f.cleanup();}
 });
});
