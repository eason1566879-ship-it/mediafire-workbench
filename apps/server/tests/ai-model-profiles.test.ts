import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { listAiProfiles, loadConfig, saveAiProfile, saveConfig, setDefaultAiProfile } from '../src/services/ai-config-store.js';
import { captureAiTaskModel, requestAiJsonWithMetadata, testStructuredAi } from '../src/services/ai-model.js';
import { freshTestDb } from './helpers.js';
import { createCreator } from '../src/services/creator-service.js';
import { addReviewNote, beginReviewAnalysis, createReviewTask, executeReviewAnalysis, getReviewTask } from '../src/services/content-review.js';

let dir: string, file: string;
const first = { label: '日常找人', endpoint: 'https://first.example/v1', model: 'first', apiKey: 'synthetic-first' };
const second = { label: '深度复核', endpoint: 'https://second.example/v1', model: 'second', apiKey: 'synthetic-second' };
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'cd-model-profiles-'));
  file = path.join(dir, 'ai-config.json');
  vi.stubEnv('CREATORDESK_AI_CONFIG_PATH', file);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});
function completion(data: unknown, metadata = {}) {
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(data) } }], ...metadata }));
}

describe('saved AI models', () => {
  it('opens a legacy configuration read-only, then preserves its credentials when adding and switching models', () => {
    const legacy = JSON.stringify({ baseUrl: first.endpoint, model: first.model, apiKey: first.apiKey, enabled: true, updatedAt: null });
    writeFileSync(file, legacy);
    const initial = listAiProfiles();
    expect(initial.profiles).toHaveLength(1);
    expect(readFileSync(file, 'utf8')).toBe(legacy);
    const added = saveAiProfile(second);
    expect(added.defaultId).toBe(initial.defaultId);
    const other = added.profiles[1];
    setDefaultAiProfile(other.id);
    expect(loadConfig()).toMatchObject({ model: second.model, apiKey: second.apiKey });
    saveAiProfile({ ...first, id: initial.defaultId, apiKey: undefined, model: 'new-first' });
    setDefaultAiProfile(initial.defaultId);
    expect(loadConfig()).toMatchObject({ model: 'new-first', apiKey: first.apiKey });
    expect(JSON.stringify(listAiProfiles())).not.toMatch(/synthetic-|apiKey/);
  });

  it('does not reuse a credential when the endpoint changes, including through the legacy editor', () => {
    const {defaultId} = saveAiProfile(first);
    expect(() => saveConfig({baseUrl: second.endpoint})).toThrow(/密钥/);
    expect(() => saveAiProfile({...first, id: defaultId, endpoint: second.endpoint, apiKey: undefined})).toThrow(/密钥/);
    expect(loadConfig().baseUrl).toBe(first.endpoint);
    saveAiProfile({...first, id: defaultId, endpoint: second.endpoint, clearKey: true, apiKey: undefined});
    expect(loadConfig().apiKey).toBe('');
    expect(listAiProfiles().profiles[0].hasKey).toBe(false);
  });

  it('verifies a nondefault profile in place and preserves exact measured usage, including zero', async () => {
    saveAiProfile(first);
    const listed = saveAiProfile({...second, contextWindow: 16000});
    const profileId = listed.profiles[1].id;
    const fetchImpl: typeof fetch = async (url, init) => {
      expect(String(url)).toBe(second.endpoint + '/chat/completions');
      expect(JSON.parse(String(init?.body)).model).toBe(second.model);
      return completion({ok: true}, {model:'second-revision', usage:{prompt_tokens:17, completion_tokens:0}});
    };
    await testStructuredAi({profileId, fetchImpl});
    expect(await requestAiJsonWithMetadata('test', {}, {profileId, fetchImpl})).toEqual({
      data: {ok:true}, model:'second-revision', profileId, usage:{inputTokens:17,outputTokens:0}, contextWindow:16000,
    });
    expect(listAiProfiles().defaultId).toBe(listed.profiles[0].id);
    for (const usage of [undefined, {prompt_tokens:15}, {prompt_tokens:-1,completion_tokens:5}]) {
      const result=await requestAiJsonWithMetadata('test',{}, {profileId,fetchImpl:async()=>completion({ok:true},{usage})});
      expect(result.usage).toBeUndefined();
    }
    expect(() => saveAiProfile({...second, id:profileId, contextWindow:-1})).toThrow();
    await expect(requestAiJsonWithMetadata('test',{}, {profileId:'missing',fetchImpl})).rejects.toThrow(/不存在/);
  });

  it('retains the consented model for a submitted multi-note task and stops if its endpoint is replaced', async () => {
    const {defaultId} = saveAiProfile(first);
    const binding = captureAiTaskModel();
    const db = freshTestDb();
    try {
      const creator = createCreator(db.db, {displayName:'合成测试',accounts:[{platform:'xiaohongshu',nickname:'示例',profileUrl:'https://www.xiaohongshu.com/user/profile/abc'}]});
      let task = createReviewTask(db.db, {name:'合成笔记复核',accountIds:[creator.accounts[0].id],criteria:['测评'],idempotencyKey:'model-pin'},new Date('2026-11-29T00:00:00Z'));
      for (const id of ['a','b']) {
        task=addReviewNote(db.db,task.id,{version:task.version,accountId:task.accounts[0].accountId,url:'https://www.xiaohongshu.com/explore/'+id,publishedAt:'2026-11-28',title:'示例',text:'这是一条合成笔记',mediaType:'text_image',evidenceKind:'text'});
      }
      beginReviewAnalysis(db.db,task.id,task.version,true,binding);
      expect(JSON.stringify(getReviewTask(db.db,task.id))).not.toMatch(/synthetic-first|first\.example/);
      const added=saveAiProfile(second);
      setDefaultAiProfile(added.profiles[1].id);
      saveAiProfile({...first,id:defaultId,model:'changed',apiKey:undefined});
      const calls:string[]=[];
      vi.stubGlobal('fetch', async (url:string,init:RequestInit) => {
        calls.push(url+' '+JSON.parse(String(init.body)).model);
        saveAiProfile({...second,id:defaultId});
        return completion({results:[]});
      });
      await executeReviewAnalysis(db.db,task.id);
      expect(calls).toEqual([first.endpoint+'/chat/completions first']);
      expect(getReviewTask(db.db,task.id).notes.map(n=>n.status)).toEqual(['ready','error']);
    } finally { db.cleanup(); }
  });
});
