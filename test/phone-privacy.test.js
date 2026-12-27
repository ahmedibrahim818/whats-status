import test from 'node:test';import assert from 'node:assert/strict';
import {Store} from '../src/store.js';
import {phonePrivacyPolicy,resolveAudience} from '../cloudflare/privacy.js';
const a='201000000001@s.whatsapp.net',b='201000000002@s.whatsapp.net';
test('phone allow list uses explicit WhatsApp audience without legacy or saved-contact fallback',()=>{
 const p=phonePrivacyPolicy({mode:0,userJid:[a]});assert.deepEqual(resolveAudience(p,[{jid:b,saved:1}]).recipients,[a]);
});
test('phone all-contacts and deny modes block incomplete phonebook',()=>{
 for(const mode of [1,2])assert.throws(()=>phonePrivacyPolicy({mode,userJid:[a]}),/PHONE_CONTACTS_INCOMPLETE/);
});
test('phone deny list respects exclusions against imported full contact list',()=>{
 const p=phonePrivacyPolicy({mode:1,userJid:[a]},{completeContacts:true});assert.deepEqual(resolveAudience(p,[{jid:a,saved:1},{jid:b,saved:1}]).recipients,[b]);
});
test('phone unknown/missing/ambiguous settings fail closed',()=>{
 for(const input of [null,{}, {mode:99},{mode:0,userJid:['invalid']},{mode:4,customLists:[]},{mode:2,modes:[0,2]}])assert.throws(()=>phonePrivacyPolicy(input));
});
test('phone custom list requires exactly one unambiguous list',()=>{
 assert.deepEqual(phonePrivacyPolicy({mode:'CUSTOM_LIST',customLists:[{isSelected:true,userJid:[a]}]}).selected,[a]);
});

test('following phone removes legacy fallback, reflects updates and does not retain another linked phone settings',t=>{
 const store=new Store(':memory:');t.after(()=>store.close());store.saveAudience([b],0);store.followPhonePrivacy(store.config().audienceRevision);assert.deepEqual(store.config().audience,[]);assert.equal(store.config().phonePrivacyInfo.ready,false);
 store.setPhonePrivacy({mode:0,userJid:[a]});assert.deepEqual(store.config().audience,[a]);assert.equal(store.config().privacy.source,'phone');assert.throws(()=>store.savePrivacy({mode:'only',selected:[b]},store.config().audienceRevision),/PHONE_PRIVACY_LOCKED/);
 store.setPhonePrivacy({mode:2});assert.deepEqual(store.config().audience,[]);assert.match(store.config().phonePrivacyInfo.reason,/الكاملة/);store.disableAccount();assert.equal(store.doc('phonePrivacy'),null);
});

test('authoritative mobile snapshot replaces stale saved entries and enables future schedules only when phone privacy is ready',t=>{
 const store=new Store(':memory:');t.after(()=>store.close());store.addContacts([{jid:b,pn:b,saved:1,name:'old'}]);store.saveAudience([b],0);store.putImage('one.jpg',new Uint8Array([1]));store.upsertPost({id:'one',title:'one',image:'one.jpg',caption:'',times:['10:00'],enabled:false},0);store.followPhonePrivacy(store.config().audienceRevision);store.setPhonePrivacy({mode:2});
 const r=store.approvePhonebook([{jid:a,pn:a,name:'mobile'}],store.config().audienceRevision,{mobileNumberCount:1,whatsappNumberCount:1,missingBefore:1,extraBefore:1});assert.equal(r.ready,true);assert.equal(r.activated,1);assert.deepEqual(store.config().audience,[a]);assert.equal(store.contacts().find(c=>c.jid===b).saved,0);assert.equal(store.config().posts[0].enabled,true);
});
test('mobile verification never enables schedules with unknown phone privacy',t=>{
 const store=new Store(':memory:');t.after(()=>store.close());const r=store.approvePhonebook([{jid:a,pn:a,name:'mobile'}],0,{whatsappNumberCount:1});assert.equal(r.ready,false);assert.equal(r.activated,0);
});

test('one-off synced audience trial preserves phone exclusions and does not certify completeness or enable schedules',t=>{
 const store=new Store(':memory:');t.after(()=>store.close());store.addContacts([{jid:a,pn:a,saved:1},{jid:b,pn:b,saved:1}]);store.followPhonePrivacy(0);store.setPhonePrivacy({mode:1,userJid:[b]});const trial=store.trialConfig();assert.deepEqual(trial.audience,[a]);assert.equal(trial.trialSyncedAudience,true);assert.equal(store.config().phonePrivacyInfo.ready,false);assert.equal(store.doc('contactsImportedAt'),null);assert.equal(store.config().enabled,false);
});
test('synced audience trial never falls back when phone privacy is missing or unsupported',t=>{
 const store=new Store(':memory:');t.after(()=>store.close());store.followPhonePrivacy(0);assert.throws(()=>store.trialConfig(),/PHONE_PRIVACY_MISSING/);store.setPhonePrivacy({mode:99});assert.throws(()=>store.trialConfig(),/PHONE_PRIVACY_UNSUPPORTED/);
});

test('explicit approval makes scheduled publication use the successful trial audience without claiming completeness',t=>{
 const store=new Store(':memory:');t.after(()=>store.close());store.addContacts([{jid:a,pn:a,saved:1},{jid:b,pn:b,saved:1}]);store.putImage('one.jpg',new Uint8Array([1]));store.upsertPost({id:'one',title:'one',caption:'',image:'one.jpg',enabled:false,times:['10:00']},0);store.followPhonePrivacy(0);store.setPhonePrivacy({mode:1,userJid:[b]});const trial=store.trialConfig();
 const result=store.enableSyncedScheduling(store.config().audienceRevision);assert.deepEqual(result.audience,trial.audience);assert.equal(result.posts[0].enabled,true);assert.equal(result.phonePrivacyInfo.ready,true);assert.equal(result.phonePrivacyInfo.completenessVerified,false);assert.equal(store.doc('contactsImportedAt'),null);assert.equal(result.allowSyncedPhoneContacts,true);
 store.setPhonePrivacy({mode:0,userJid:[b]});assert.deepEqual(store.config().audience,[b]);store.setPhonePrivacy({mode:99});assert.equal(store.config().phonePrivacyInfo.ready,false);store.disableAccount();assert.equal(store.config().allowSyncedPhoneContacts,false);
});
