import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { Scheduler, occurrences, validateConfig, normalizePhone } from '../src/scheduler.js';
const now=DateTime.fromISO('2026-12-24T08:00:20Z'); // Cairo 10:00
function setup(t, {connected=true, fail=false}={}) {
 const dir=mkdtempSync(join(tmpdir(),'status-test-'));const store=new Store(join(dir,'test.db'));
 store.save({...store.settings(),audience:['201000000000@s.whatsapp.net'],audienceUpdatedAt:'2026-12-24T07:00:00Z',posts:[{id:'post-one',title:'صورة أولى',image:'photo.jpg',times:['10:00'],caption:'',enabled:true,archived:false,revision:1,updatedAt:'2026-12-24T07:00:00Z'}]});
 let count=0; const connector={connected:()=>connected,publish:async()=>{count++;if(fail)throw new Error('network');return{id:'message',demo:false};}};
 t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
 return {store,dir,connector,get count(){return count;}};
}
test('daily schedule sends once across ticks and a second scheduler',async t=>{const f=setup(t);await new Scheduler(f.store,f.connector).tick(now);await new Scheduler(f.store,f.connector).tick(now.plus({seconds:15}));assert.equal(f.count,1);assert.equal(f.store.runs()[0].state,'submitted');});
test('claim survives process restart',async t=>{const f=setup(t);await new Scheduler(f.store,f.connector).tick(now);const reopened=new Store(join(f.dir,'test.db'));try{await new Scheduler(reopened,f.connector).tick(now);assert.equal(f.count,1);}finally{reopened.close();}});
test('disconnected defers briefly and misses after grace without sending',async t=>{const f=setup(t,{connected:false});const scheduler=new Scheduler(f.store,f.connector);await scheduler.tick(now);assert.equal(f.store.runs().length,0);await scheduler.tick(now.plus({minutes:11}));assert.equal(f.count,0);assert.equal(f.store.runs()[0].state,'missed');});
test('uncertain transport errors are never automatically retried',async t=>{const f=setup(t,{fail:true});const scheduler=new Scheduler(f.store,f.connector);await scheduler.tick(now);await scheduler.tick(now.plus({seconds:30}));assert.equal(f.count,1);assert.equal(f.store.runs()[0].state,'uncertain');});
test('crashed in-flight claim recovers as uncertain',t=>{const f=setup(t);const id=f.store.claim('crashed',now.toISO());const reopened=new Store(join(f.dir,'test.db'));try{assert.equal(reopened.runs().find(r=>r.id===id).state,'uncertain');}finally{reopened.close();}});
test('overlapping ticks do not duplicate',async t=>{const f=setup(t);let release;let count=0;const connector={connected:()=>true,publish:async()=>{count++;await new Promise(r=>release=r);return{id:'one'};}};const scheduler=new Scheduler(f.store,connector);const first=scheduler.tick(now);await scheduler.tick(now);while(!release)await new Promise(r=>setImmediate(r));release();await first;assert.equal(count,1);});
test('paused and newly saved schedules do not backfill',async t=>{const f=setup(t);f.store.pauseAll();await new Scheduler(f.store,f.connector).tick(now);assert.equal(f.count,0);const cfg={...f.store.settings().posts[0],timezone:'Africa/Cairo',enabled:true,updatedAt:'2026-12-24T08:00:10Z'};assert.equal(occurrences(cfg,now).length,0);});
test('Cairo DST uses local clock; nonexistent spring times skipped',()=>{const config={id:'a',times:['00:30'],timezone:'Africa/Cairo',updatedAt:'2026-04-23T22:00:00Z'};const due=occurrences(config,DateTime.fromISO('2026-04-24T00:00:00Z'));assert.equal(due.length,0);});
test('Cairo summer and winter 10am map to different UTC offsets',()=>{const config={id:'a',times:['10:00'],timezone:'Africa/Cairo',updatedAt:'2026-01-01T00:00:00Z'};assert.equal(occurrences(config,DateTime.fromISO('2026-07-24T07:00:20Z'))[0].due.offset,180);assert.equal(occurrences(config,now)[0].due.offset,120);});
test('validation rejects invalid times, empty or group audience, normalizes Egyptian phone',()=>{const body={times:['10:00'],audience:['+20 1000000000'],caption:'',enabled:true};assert.equal(validateConfig(body).audience[0],'201000000000@s.whatsapp.net');assert.equal(normalizePhone('٢٠١٠٠٠٠٠٠٠٠٠'),'201000000000');assert.throws(()=>validateConfig({...body,times:['25:00']}));assert.throws(()=>validateConfig({...body,audience:[]}));assert.throws(()=>validateConfig({...body,audience:['123@g.us']}));assert.throws(()=>validateConfig({...body,audience:['01000000000']}));});
test('pause during a due batch prevents subsequent posts',async t=>{
 const f=setup(t);f.store.save({...f.store.settings(),posts:f.store.settings().posts.map(p=>({...p,times:['09:59','10:00']}))});let count=0;
 const connector={connected:()=>true,publish:async()=>{count++;f.store.pauseAll();return{id:'one'};}};
 await new Scheduler(f.store,connector).tick(now);assert.equal(count,1);
});
test('random collection publishes one matched image/caption and claim prevents duplicate after restart',async t=>{
 const f=setup(t),base=f.store.settings().posts[0];
 f.store.save({...f.store.settings(),posts:[{...base,randomPostIds:['a','b']},{...base,id:'a',enabled:false,image:'a.jpg',caption:'A'},{...base,id:'b',enabled:false,image:'b.jpg',caption:'B'}]});
 const sent=[],connector={connected:()=>true,publish:async p=>{sent.push(p);return{id:'random',acknowledged:true};}};
 await new Scheduler(f.store,connector).tick(now);await new Scheduler(f.store,connector).tick(now.plus({seconds:15}));
 assert.equal(sent.length,1);assert.equal(sent[0].caption,sent[0].image[0].toUpperCase());
});
