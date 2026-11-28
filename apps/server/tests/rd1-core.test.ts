import {it,expect} from 'vitest';
import {freshTestDb} from './helpers.js';
import {command} from '../src/services/rd1-core.js';
it('replays only identical requests and rolls back business and receipt together',()=>{
 const {db,cleanup}=freshTestDb();
 try {
   const work=()=>{db.prepare("INSERT INTO seed_meta VALUES('command-test','one','today')").run();return {ok:1};};
   expect(command(db,'test-key',{a:1,b:2},work)).toEqual({ok:1});
   expect(command(db,'test-key',{b:2,a:1},work)).toEqual({ok:1});
   expect(()=>command(db,'test-key',{a:2},work)).toThrow();
   expect(()=>command(db,'fail-key',{},()=>{db.prepare("INSERT INTO seed_meta VALUES('rolled','one','today')").run();throw Error('fault');})).toThrow('fault');
   expect(db.prepare("SELECT * FROM seed_meta WHERE key='rolled'").get()).toBeUndefined();
   expect(db.prepare("SELECT * FROM rd1_receipts WHERE key='fail-key'").get()).toBeUndefined();
 } finally {cleanup();}
});
