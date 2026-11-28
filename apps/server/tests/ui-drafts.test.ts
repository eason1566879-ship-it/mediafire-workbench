import {afterEach,beforeEach,expect,it} from 'vitest';
import {freshTestDb} from './helpers.js';
import {getUiDraft,saveUiDraft} from '../src/services/ui-drafts.js';
import {getAssistantDraft,saveAssistantDraft} from '../src/services/assistant-drafts.js';
import {openDatabase} from '../src/db/connection.js';
import type {AiWorkspaceDraft} from '../src/domain/ui-draft-contracts.js';
let env:ReturnType<typeof freshTestDb>;
beforeEach(()=>{env=freshTestDb();});afterEach(()=>env.cleanup());
const value:AiWorkspaceDraft={chatText:'筛选旅行达人',criteria:'去过加拿大',runName:'内容核验',creatorIds:['creator-a'],projectId:'project-a',sourceQuestion:'筛选旅行达人且去过加拿大',sourceUnresolved:['去过加拿大'],conversationId:'conversation-a',tab:'tagging'};
it('keeps independent assistant drafts, including the empty version after sending',()=>{
 const {db}=env;
 db.prepare('INSERT INTO ai_conversations(id,title,created_at,updated_at) VALUES(?,?,?,?)').run('chat_one','话题','today','today');
 const save=(text:string,version:number)=>saveAssistantDraft(db,'chat_one',{text,version});
 expect(save('',0).version).toBe(0);
 expect(save('  测评',0)).toEqual({text:'  测评',version:1});
 expect(save('  测评',0).version).toBe(1);
 expect(save('',1).version).toBe(2);
 expect(()=>save('来自另一页',1)).toThrow(/另一页面/);
 expect(getAssistantDraft(db,'new-project')).toEqual({text:'',version:0});
 expect(()=>saveAssistantDraft(db,'new-project',{text:'',version:0,consent:true} as any)).toThrow();
 db.prepare('DELETE FROM ai_conversations WHERE id=?').run('chat_one');
 expect(()=>save('过期页面',2)).toThrow(/已删除/);
 expect(()=>getAssistantDraft(db,'ai-workspace')).toThrow();
});
it('keeps unfinished work after reopening the database, without creating business records',()=>{
 expect(getUiDraft(env.db,'ai-workspace')).toMatchObject({value:null,version:0});
 saveUiDraft(env.db,'ai-workspace',{value,version:0});
 const reopened=openDatabase(env.db.name);
 try{expect(getUiDraft(reopened,'ai-workspace')).toMatchObject({value,version:1});expect(reopened.prepare('SELECT COUNT(*) n FROM creators').get()).toEqual({n:0});}finally{reopened.close();}
});
it('does not let a stale page overwrite newer work, and allows retry of an acknowledged save',()=>{
 const first=saveUiDraft(env.db,'ai-workspace',{value,version:0});
 expect(saveUiDraft(env.db,'ai-workspace',{value,version:0})).toEqual(first);
 const changed={...value,chatText:'更新后的需求'};
 saveUiDraft(env.db,'ai-workspace',{value:changed,version:1});
 expect(()=>saveUiDraft(env.db,'ai-workspace',{value,version:1})).toThrow(/更新|冲突/);
 expect(getUiDraft(env.db,'ai-workspace').value?.chatText).toBe('更新后的需求');
});
it('rejects credentials, consent, unsupported drafts and malformed selections before any write',()=>{
 for(const unsafe of [{...value,apiKey:'synthetic-not-a-key'},{...value,consent:true},{...value,creatorIds:['same','same']},{...value,creatorIds:Array.from({length:101},(_,i)=>String(i))},{...value,criteria:'x'.repeat(10001)}])expect(()=>saveUiDraft(env.db,'ai-workspace',{value:unsafe as AiWorkspaceDraft,version:0})).toThrow();
 expect(()=>saveUiDraft(env.db,'arbitrary',{value,version:0})).toThrow();
 expect(()=>saveUiDraft(env.db,'ai-workspace',{value,version:-1})).toThrow();
 expect(getUiDraft(env.db,'ai-workspace').version).toBe(0);
});
