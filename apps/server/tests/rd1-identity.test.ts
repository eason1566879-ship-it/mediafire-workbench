import {it,expect} from 'vitest';
import {freshTestDb} from './helpers.js';
import {saveResource,resolveIdentity} from '../src/services/rd1-identity.js';
it('separates ID namespaces, preserves leading zeros and requires explicit same-name decision',()=>{
 const {db,cleanup}=freshTestDb();try{
 const a=saveResource(db,{displayName:'同名',accounts:[{platform:'xiaohongshu',namespace:'user_id',platformUserId:'0012',nickname:'A'}],idempotencyKey:'a'});
 expect(a.accounts[0].platformUserId).toBe('0012');
 expect(()=>saveResource(db,{displayName:'同名',idempotencyKey:'b'})).toThrow();
 const b=saveResource(db,{displayName:'同名',confirmDistinct:true,accounts:[{platform:'xiaohongshu',namespace:'pgy_id',platformUserId:'0012',nickname:'B'}],idempotencyKey:'c'});
 expect(b.id).not.toBe(a.id);
 expect(resolveIdentity(db,{platform:'xiaohongshu',namespace:'user_id',platformUserId:'0012'}).matches).toEqual([a.id]);
 expect(()=>saveResource(db,{displayName:'重复',accounts:[{platform:'xiaohongshu',namespace:'user_id',platformUserId:'0012',nickname:'C'}],idempotencyKey:'d'})).toThrow();
 expect((db.prepare('SELECT count(*) n FROM creators').get() as {n:number}).n).toBe(2);
 }finally{cleanup();}
});
it('rejects conflicting ID and URL and stale resource updates without partial writes',()=>{
 const {db,cleanup}=freshTestDb();try{
 const a=saveResource(db,{displayName:'A',accounts:[{platform:'xiaohongshu',namespace:'user_id',platformUserId:'one',nickname:'A'}],idempotencyKey:'a'});
 expect(()=>saveResource(db,{displayName:'B',accounts:[{platform:'xiaohongshu',namespace:'user_id',platformUserId:'two',profileUrl:'https://www.xiaohongshu.com/user/profile/one',nickname:'B'}],idempotencyKey:'b'})).toThrow();
 const edited=saveResource(db,{id:a.id,displayName:'新A',version:a.version,idempotencyKey:'edit'});
 expect(edited.version).toBe(2);
 expect(()=>saveResource(db,{id:a.id,displayName:'旧A',version:a.version,idempotencyKey:'stale'})).toThrow();
 }finally{cleanup();}
});
