import {expect,it} from 'vitest';
import {freshTestDb} from './helpers.js';
import {abortTagReadSession,allowNextTagNote,createTagReadSession,getNextTagNote,getTagReadSettings,saveTagReadSettings} from '../src/services/tag-read-settings.js';

it('keeps a validated workspace preference and checks the setting shown when consent was given',()=>{
 const env=freshTestDb();
 try{
  const original=getTagReadSettings(env.db);
  expect(original).toEqual({mode:'interval',intervalSeconds:60});
  for(const value of [null,{mode:'interval',intervalSeconds:0},{mode:'manual',intervalSeconds:3601},{mode:'manual',intervalSeconds:'60'},{mode:'other',intervalSeconds:60}])
   expect(()=>saveTagReadSettings(env.db,value)).toThrow();
  const saved=saveTagReadSettings(env.db,{mode:'manual',intervalSeconds:75});
  expect(getTagReadSettings(env.db,saved)).toEqual(saved);
  expect(()=>getTagReadSettings(env.db,original)).toThrow(/另一窗口/);
 }finally{env.cleanup();}
});

it('requires a fresh click for each next note, including when the account changes, and releases a cancelled wait',async()=>{
 const run='manual-test',s=createTagReadSession(run,{mode:'manual',intervalSeconds:60});
 try{
  await s.beforeDetail('first');
  const second=s.beforeDetail('second');
  const ticket=getNextTagNote(run)!;
  expect(ticket.accountId).toBe('second');
  expect(()=>allowNextTagNote(run,'stale')).toThrow();
  allowNextTagNote(run,ticket.requestId);
  await second;
  const third=s.beforeDetail('second');const rejected=expect(third).rejects.toThrow();
  expect(()=>allowNextTagNote(run,ticket.requestId)).toThrow();
  abortTagReadSession(run);
  await rejected;
  expect(getNextTagNote(run)).toBeUndefined();
 }finally{s.close();}
});

it('honours the next interval across sessions, and aborts a long wait without opening a page',async()=>{
 const first=createTagReadSession('previous',{mode:'manual',intervalSeconds:3});
 await first.beforeDetail('a');const started=performance.now();first.close();
 const second=createTagReadSession('following',{mode:'interval',intervalSeconds:3});
 try{
  await second.beforeDetail('b');
  expect(performance.now()-started).toBeGreaterThanOrEqual(2995);
  const pending=second.beforeDetail('b');const stopped=expect(pending).rejects.toThrow();
  second.close();await stopped;
 }finally{second.close();}
});
