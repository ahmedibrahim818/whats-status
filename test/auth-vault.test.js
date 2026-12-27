import test from 'node:test';import assert from 'node:assert/strict';import {Store} from '../src/store.js';import {AuthVault} from '../cloudflare/auth-vault.js';
const secret=Buffer.alloc(32,7).toString('base64');
function fixture(t){const ledger=new Store(':memory:');t.after(()=>ledger.close());return{ledger,vault:new AuthVault(ledger,secret,'tenant-one')};}
test('vault stores ciphertext while preserving auth values and null deletion',async t=>{
 const{ledger,vault}=fixture(t);await vault.set([{type:'creds',id:'main',value:'private-session-value'}]);assert.ok(ledger.authGet('creds',['main']).main.startsWith('enc:v1:'));assert.ok(!ledger.authGet('creds',['main']).main.includes('private-session-value'));assert.deepEqual(await vault.get('creds',['main']),{main:'private-session-value'});await vault.set([{type:'creds',id:'main',value:null}]);assert.deepEqual(await vault.get('creds',['main']),{});
});
test('tenant or record substitution and ciphertext tampering fail closed',async t=>{
 const{ledger,vault}=fixture(t);const cipher=await vault.encrypt('session','one','private');await assert.rejects(()=>new AuthVault(ledger,secret,'tenant-two').decrypt('session','one',cipher));await assert.rejects(()=>vault.decrypt('session','two',cipher));const parts=cipher.split(':');const bytes=Buffer.from(parts[3],'base64');bytes[0]^=1;parts[3]=bytes.toString('base64');await assert.rejects(()=>vault.decrypt('session','one',parts.join(':')));
});
test('vault migrates legacy auth without disconnecting and list returns original values',async t=>{
 const{ledger,vault}=fixture(t);ledger.authSet([{type:'session',id:'one',value:'legacy'},{type:'session',id:'two',value:'legacy2'}]);assert.deepEqual(await vault.get('session',['one']),{one:'legacy'});const r=await vault.migrate(1000);assert.equal(r.done,true);assert.ok(ledger.authList('session').every(row=>row.value.startsWith('enc:v1:')));assert.deepEqual(await vault.list('session'),[{id:'one',value:'legacy'},{id:'two',value:'legacy2'}]);
});
test('migration compare-and-set cannot overwrite a newer durable auth write',async t=>{
 const{ledger,vault}=fixture(t);ledger.authSet([{type:'session',id:'one',value:'old'}]);const encrypt=vault.encrypt.bind(vault);let release;vault.encrypt=async(...args)=>{const result=await encrypt(...args);await new Promise(r=>release=r);return result;};const migration=vault.migrate(1);while(!release)await new Promise(r=>setImmediate(r));ledger.authSet([{type:'session',id:'one',value:'newer'}]);release();await migration;assert.equal(ledger.authGet('session',['one']).one,'newer');
});

test('encrypted auth records page safely without duplicates or omissions',async t=>{
 const{vault}=fixture(t);await vault.set(Array.from({length:7},(_,i)=>({type:'session',id:String(i),value:'v'+i})));const values=[];let cursor='';do{const page=await vault.page('session',cursor,3);values.push(...page.rows);cursor=page.next;}while(cursor);assert.deepEqual(values.map(x=>x.value),['v0','v1','v2','v3','v4','v5','v6']);
});

test('after migration completes vault rejects newly introduced plaintext records',async t=>{
 const{ledger,vault}=fixture(t);await vault.set([{type:'session',id:'one',value:'safe'}]);await vault.migrate();ledger.authSet([{type:'session',id:'one',value:'unexpected plaintext'}]);await assert.rejects(()=>vault.get('session',['one']),/Unencrypted auth record rejected/);assert.equal((await vault.migrate()).migrated,0);
});

test('auth vault refuses chat/message record namespaces and message bodies in protocol secret records',async t=>{
 const{vault,ledger}=fixture(t);await assert.rejects(()=>vault.set([{type:'messages',id:'one',value:'chat body'}]),/Unsupported auth record/);await assert.rejects(()=>vault.get('chats',['one']),/Unsupported auth record/);await assert.rejects(()=>vault.set([{type:'message-secret',id:'one',value:JSON.stringify({secret:[],text:'chat text'})}]),/Message content storage is forbidden/);assert.equal(ledger.rows('SELECT COUNT(*) AS n FROM auth')[0].n,0);
});
test('legitimate status protocol secret records remain usable',async t=>{
 const{vault}=fixture(t);const value=JSON.stringify({secret:Buffer.alloc(32,1).toJSON(),timestampS:1798158000,expiresAtS:1798244400});await vault.set([{type:'message-secret',id:'status@broadcast_self_test',value}]);assert.equal((await vault.get('message-secret',['status@broadcast_self_test']))['status@broadcast_self_test'],value);
});
