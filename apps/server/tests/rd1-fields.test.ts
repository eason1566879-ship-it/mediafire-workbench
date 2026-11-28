import {it,expect} from 'vitest';
import {freshTestDb} from './helpers.js';
import {createDefinition} from '../src/services/custom-field-service.js';
import {saveResource} from '../src/services/rd1-identity.js';
import {createProject,addCandidates} from '../src/services/rd1-projects.js';
import {getEntityFields,saveEntityFields} from '../src/services/rd1-fields.js';
it('shares opportunity fields across cooperations, checks version and rolls back invalid mixed fields',()=>{
 const f=freshTestDb();try{const c=saveResource(f.db,{displayName:'字段验收',idempotencyKey:'c'}),p=createProject(f.db,{name:'字段项目',idempotencyKey:'p'}),[coop]=addCandidates(f.db,p.id,{creatorIds:[c.id],idempotencyKey:'candidate'});
 const text=createDefinition(f.db,{entityType:'opportunity',displayName:'项目备注',fieldType:'text'}),number=createDefinition(f.db,{entityType:'opportunity',displayName:'优先序号',fieldType:'number'});
 const current=getEntityFields(f.db,'opportunity',coop.opportunityId),body={version:current.version,values:[{fieldId:text.id,value:'本项目适用'},{fieldId:number.id,value:'不合法数字'}],idempotencyKey:'invalid'};
 expect(()=>saveEntityFields(f.db,'opportunity',coop.opportunityId,body)).toThrow();expect(getEntityFields(f.db,'opportunity',coop.opportunityId).fields.every(x=>x.value===null)).toBe(true);
 const valid={...body,values:[{fieldId:text.id,value:'本项目适用'}],idempotencyKey:'save'};const result=saveEntityFields(f.db,'opportunity',coop.opportunityId,valid);expect(result.fields[0].value).toBe('本项目适用');expect(saveEntityFields(f.db,'opportunity',coop.opportunityId,valid)).toEqual(result);
 expect(()=>saveEntityFields(f.db,'opportunity',coop.opportunityId,{...valid,idempotencyKey:'stale'})).toThrow(/已更新/);
 f.db.prepare("UPDATE projects SET status='archived' WHERE id=?").run(p.id);expect(getEntityFields(f.db,'opportunity',coop.opportunityId).readonly).toBe(true);expect(()=>saveEntityFields(f.db,'opportunity',coop.opportunityId,{version:result.version,values:[],idempotencyKey:'archived'})).toThrow(/归档/);
 }finally{f.cleanup();}
});
