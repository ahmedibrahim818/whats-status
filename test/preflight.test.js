import test from'node:test';import assert from'node:assert/strict';
import{Store}from'../src/store.js';import{WhatsApp}from'../src/whatsapp.js';import{Scheduler}from'../src/scheduler.js';
function fixture(t){const store=new Store(':memory:');t.after(()=>store.close());store.putImage('a.jpg',new Uint8Array([1,2]));const pn='201000000001@s.whatsapp.net',lid='123456789012345@lid';store.addContacts([{jid:pn,pn,lid,name:'Contact',saved:1}]);store.savePrivacy({mode:'contacts',selected:[]},0);const post=store.upsertPost({id:'one',title:'one',image:'a.jpg',caption:'',times:['10:00'],enabled:false},0);const wa=new WhatsApp(store,'/tmp',false);wa.view.state='connected';wa.sock={user:{id:'201000000009@s.whatsapp.net'},fetchBlocklist:async()=>[],signalRepository:{lidMapping:{getPNForLID:async()=>pn}}};wa.auth={state:{creds:{me:{id:'201000000009@s.whatsapp.net'}}}};return{store,wa,post,pn,lid};}
test('publication resolves latest saved policy, blocks aliases and never sends empty audience',async t=>{const f=fixture(t);let sent=0;f.wa.sock.fetchBlocklist=async()=>[f.lid];f.wa.publish=async()=>{sent++;return{id:'unexpected'};};await assert.rejects(()=>new Scheduler(f.store,f.wa).manual(f.post.id),/لا توجد جهات/);assert.equal(sent,0);assert.equal(f.store.runs()[0].state,'blocked');});
test('blocklist fetch failure fails before any status transport',async t=>{const f=fixture(t);let sent=0;f.wa.sock.fetchBlocklist=async()=>{throw new Error('network');};f.wa.publish=async()=>{sent++;return{id:'unexpected'};};await assert.rejects(()=>new Scheduler(f.store,f.wa).manual(f.post.id),/قائمة الحظر/);assert.equal(sent,0);});
test('allowed publication uses canonical current contact once',async t=>{const f=fixture(t);let sent;f.wa.publish=async config=>{sent=config.audience;return{id:'mock'};};await new Scheduler(f.store,f.wa).manual(f.post.id);assert.deepEqual(sent,[f.pn]);});

test('unknown blocked LID resolves candidate PNs forward and excludes blocked aliases',async t=>{
 const f=fixture(t);const other='201000000002@s.whatsapp.net',blocked='999999999999999@lid';f.store.addContacts([{jid:other,pn:other,name:'Other',saved:1}]);
 f.wa.sock.fetchBlocklist=async()=>[blocked];f.wa.sock.signalRepository.lidMapping={getPNForLID:async()=>null,getLIDsForPNs:async()=>[{pn:other,lid:blocked}]};
 let sent;f.wa.publish=async c=>{sent=c.audience;return{id:'mock'};};await new Scheduler(f.store,f.wa).manual(f.post.id);assert.deepEqual(sent,[f.pn]);
});
test('unresolved candidate PNs are omitted when blocked identities cannot be matched',async t=>{
 const f=fixture(t),other='201000000002@s.whatsapp.net';f.store.addContacts([{jid:other,pn:other,name:'Other',saved:1}]);f.wa.sock.fetchBlocklist=async()=>['999999999999999@lid'];f.wa.sock.signalRepository.lidMapping={getPNForLID:async()=>null,getLIDsForPNs:async()=>null};
 let sent;f.wa.publish=async c=>{sent=c.audience;return{id:'mock'};};await new Scheduler(f.store,f.wa).manual(f.post.id);assert.deepEqual(sent,[f.pn]);
});

test('LID account maps audience to LID and selects own LID before status transport',async t=>{
 const f=fixture(t);f.wa.auth.state.creds.me.lid='888888888888888@lid';f.wa.sock.signalRepository.lidMapping.getLIDsForPNs=async()=>[{pn:f.pn,lid:f.lid}];let sent;f.wa.publish=async c=>{sent=c;return{id:'mock'};};await new Scheduler(f.store,f.wa).manual(f.post.id);assert.deepEqual(sent.audience,[f.lid]);assert.equal(sent.statusOwn,'888888888888888@lid');
});
test('mobile match verifies WhatsApp registration, removes stale contacts and enables only after valid phone settings',async t=>{
 const f=fixture(t),unknown='201000000003@s.whatsapp.net';f.store.setPhonePrivacy({mode:2});f.wa.syncContacts=async()=>{};let queried;
 f.wa.sock.onWhatsApp=async(...ids)=>{queried=ids;return ids.map(jid=>({jid,exists:jid===f.pn}));};
 const result=await f.wa.verifyPhonebook([{jid:f.pn,pn:f.pn,name:'Mobile',saved:1},{jid:unknown,pn:unknown,name:'No WA',saved:1}]);
 assert.deepEqual(queried,[f.pn,unknown]);assert.equal(result.ready,true);assert.equal(result.activated,1);assert.equal(result.report.notOnWhatsApp,1);assert.deepEqual(f.store.config().audience,[f.pn]);
});
test('normal daily scheduler uses approved synchronized phone audience without the trial flag',async t=>{
 const {DateTime}=await import('luxon');const f=fixture(t);f.store.followPhonePrivacy(f.store.config().audienceRevision);f.store.setPhonePrivacy({mode:2});f.store.enableSyncedScheduling(f.store.config().audienceRevision);f.wa.syncContacts=async()=>{};let sent;
 f.wa.publish=async config=>{sent=config;return{id:'mock',acknowledged:true};};const due=DateTime.utc().setZone('Africa/Cairo').plus({days:1}).set({hour:10,minute:0,second:5,millisecond:0});await new Scheduler(f.store,f.wa).tick(due);assert.deepEqual(sent.audience,[f.pn]);assert.equal(sent.trialSyncedAudience,false);assert.equal(f.store.runs()[0].state,'acknowledged');
});
