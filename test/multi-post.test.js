import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/store.js';
import {Ledger} from '../cloudflare/ledger.js';
import {Scheduler} from '../src/scheduler.js';
import {DateTime} from 'luxon';
function setup(t){const store=new Store(':memory:');t.after(()=>store.close());store.putImage('a.jpg',new Uint8Array([1,2,3]));store.saveAudience(['201000000000@s.whatsapp.net'],0);return store;}
const body=(id,changes={})=>({id,title:id,image:'a.jpg',caption:'',times:['10:00'],enabled:false,...changes});
test('legacy migration preserves schedule ID, timestamp, audience, auth and previous run claim',t=>{
 const store=setup(t),legacy={id:'legacy-id',revision:4,enabled:true,image:'legacy.jpg',caption:'old',times:['10:00'],audience:['201000000000@s.whatsapp.net'],timezone:'Africa/Cairo',updatedAt:'2026-12-24T07:00:00Z'};
 store.authSet([{type:'creds',id:'main',value:'saved-auth'}]);store.putDoc('config',legacy);const claim=store.claim('legacy-id:2026-12-24:10:00','2026-12-24T08:00:00Z','submitted');
 const migrated=new Ledger(store.sql,store.transaction),config=migrated.config();assert.equal(config.schemaVersion,2);assert.equal(config.posts.length,1);assert.equal(config.posts[0].id,legacy.id);assert.equal(config.posts[0].updatedAt,legacy.updatedAt);assert.equal(config.posts[0].enabled,true);assert.deepEqual(config.audience,legacy.audience);assert.equal(migrated.authGet('creds',['main']).main,'saved-auth');assert.equal(migrated.runs()[0].id,claim);assert.deepEqual(migrated.doc('config:v1-backup'),legacy);
 const second=new Ledger(store.sql,store.transaction);assert.deepEqual(second.config(),config);
});
test('editing one post cannot overwrite a different post edited concurrently',t=>{
 const store=setup(t),a=store.upsertPost(body('a'),0),b=store.upsertPost(body('b'),0);
 store.upsertPost({...a,title:'updated a'},a.revision);store.upsertPost({...b,title:'updated b'},b.revision);
 assert.deepEqual(store.settings().posts.map(p=>p.title),['updated a','updated b']);assert.throws(()=>store.upsertPost({...a,title:'stale'},a.revision),/CONFLICT/);
});
test('archiving pauses only one picture; restoring keeps it paused',t=>{
 const store=setup(t),a=store.upsertPost(body('a',{enabled:true}),0);store.upsertPost(body('b',{enabled:true}),0);
 const archived=store.changePost('a',a.revision,'archived',true);assert.equal(archived.enabled,false);assert.equal(store.settings().posts[1].enabled,true);
 const restored=store.changePost('a',archived.revision,'archived',false);assert.equal(restored.archived,false);assert.equal(restored.enabled,false);
});
test('disconnect pauses all pictures and clears only account audience, preserving pictures',t=>{
 const store=setup(t);store.upsertPost(body('a',{enabled:true}),0);store.upsertPost(body('b',{enabled:true}),0);store.disableAccount();assert.equal(store.settings().posts.length,2);assert.ok(store.settings().posts.every(p=>!p.enabled));assert.deepEqual(store.settings().audience,[]);assert.ok(store.getImage('a.jpg'));
});
test('two images at one minute both send once, in sequence, across repeated ticks',async t=>{
 const store=setup(t);store.upsertPost(body('a',{enabled:true}),0);store.upsertPost(body('b',{enabled:true}),0);
 store.save({...store.settings(),audienceUpdatedAt:'2026-12-24T07:00:00Z',posts:store.settings().posts.map(p=>({...p,updatedAt:'2026-12-24T07:00:00Z'}))});
 const sent=[],connector={connected:()=>true,publish:async p=>{sent.push(p.id);return{id:p.id};}};const scheduler=new Scheduler(store,connector),now=DateTime.fromISO('2026-12-24T08:00:20Z');
 await scheduler.tick(now);await new Scheduler(store,connector).tick(now.plus({seconds:10}));assert.deepEqual(sent,['a','b']);assert.equal(store.runs().length,2);
});
test('an edit to the second image during the first send does not skip a third image',async t=>{
 const store=setup(t);for(const id of ['a','b','c'])store.upsertPost(body(id,{enabled:true}),0);
 store.save({...store.settings(),audienceUpdatedAt:'2026-12-24T07:00:00Z',posts:store.settings().posts.map(p=>({...p,updatedAt:'2026-12-24T07:00:00Z'}))});
 const sent=[],connector={connected:()=>true,publish:async p=>{sent.push(p.id);if(p.id==='a'){const b=store.settings().posts.find(p=>p.id==='b');store.upsertPost({...b,times:['12:00']},b.revision);}return{id:p.id};}};
 await new Scheduler(store,connector).tick(DateTime.fromISO('2026-12-24T08:00:20Z'));assert.deepEqual(sent,['a','c']);
});
test('legacy full-config writes are rejected after migration',t=>{const store=setup(t);assert.throws(()=>store.save({...store.settings(),image:'old.jpg'}),/UPGRADE_REQUIRED/);});
