import test from 'node:test';
import {proto} from 'baileys';
import {EventEmitter} from 'node:events';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WhatsApp } from '../src/whatsapp.js';

test('real Baileys SQLite auth initializes offline without generating QR or connecting',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'status-auth-'));
 const wa=new WhatsApp({},directory,false);
 try{await wa.init();assert.equal(wa.view.state,'disconnected');assert.equal(wa.sock,undefined);}
 finally{await wa.close();rmSync(directory,{recursive:true,force:true});}
});
test('status adapter uses only status broadcast and explicit audience (mock socket)',async()=>{
 const wa=new WhatsApp({},'/private/data',false);wa.view.state='connected';let call;
 const ws=new EventEmitter();const own='201000000009@s.whatsapp.net';
 wa.sock={ws,user:{id:own},sendMessage:async(...args)=>{call=args;ws.emit('CB:ack,class:message',{attrs:{from:'status@broadcast',id:args[2].messageId}});return{key:{id:args[2].messageId}};}};
 const audience=['201000000000@s.whatsapp.net'];
 const receipt=await wa.publish({image:'one.jpg',caption:'daily',audience});assert.equal(receipt.acknowledged,true);
 assert.equal(call[0],'status@broadcast');assert.deepEqual(call[1],{image:{url:'/private/data/images/one.jpg'},caption:'daily'});assert.deepEqual(call[2].statusJidList,[...audience,own]);assert.equal(ws.listenerCount('CB:ack,class:message'),0);

});
test('starting a pairing session returns immediately while waiting for the user scan',async()=>{
 const fake={ev:{on(){}},connect:()=>new Promise(()=>{}),destroy:async()=>{}};
 const wa=new WhatsApp({},'/tmp',false,()=>fake);
 wa.auth={state:{creds:{registered:false},keys:{get:async()=>({}),set:async()=>{}}},saveCreds:async()=>{},close:()=>{}};
 const result=await Promise.race([wa.connect().then(()=>true),new Promise(resolve=>{const timer=setTimeout(()=>resolve(false),200);timer.unref();})]);
 assert.equal(result,true);assert.equal(wa.view.state,'connecting');await wa.close();
});

test('status adapter rejects a server negative acknowledgement and cleans its listener',async()=>{
 const wa=new WhatsApp({},'/tmp',false),ws=new EventEmitter();wa.view.state='connected';wa.sock={ws,user:{id:'201000000009@s.whatsapp.net'},sendMessage:async(jid,content,options)=>{ws.emit('CB:ack,class:message',{attrs:{from:jid,id:options.messageId,error:'479'}});return{key:{id:options.messageId}};}};
 await assert.rejects(()=>wa.publish({image:'one.jpg',caption:'',audience:['201000000000@s.whatsapp.net']}),e=>e.code==='WA_REJECTED'&&e.waCode==='479');assert.equal(ws.listenerCount('CB:ack,class:message'),0);
});

test('mixed status addressing is refused before sending',async()=>{
 const wa=new WhatsApp({},'/tmp',false);wa.view.state='connected';let sent=0;wa.sock={user:{id:'201000000009@s.whatsapp.net'},sendMessage:async()=>{sent++;}};await assert.rejects(()=>wa.publish({image:'one.jpg',caption:'',audience:['123456789012345@lid']}),/Mixed status/);assert.equal(sent,0);
});

test('full sync uses actual history event and retains aliases without promoting chat names to saved contacts',async()=>{
 const handlers={},saved=[],fake={ev:{on:(name,fn)=>{handlers[name]=fn;}},connect:async()=>{},destroy:async()=>{}};let options;
 const wa=new WhatsApp({addContacts:async rows=>saved.push(...rows)},'/tmp',false,opts=>{options=opts;return fake;});wa.auth={state:{creds:{registered:false},keys:{}},saveCreds:async()=>{},close:async()=>{}};await wa.connect();
 assert.equal(options.syncFullHistory,false);assert.equal(options.shouldSyncHistoryMessage({syncType:proto.HistorySync.HistorySyncType.FULL}),false);assert.equal(options.shouldSyncHistoryMessage({syncType:proto.HistorySync.HistorySyncType.INITIAL_BOOTSTRAP}),true);assert.equal(typeof handlers['messaging-history.set'],'function');
 handlers['messaging-history.set']({contacts:[{id:'201000000001@s.whatsapp.net',name:'Chat name'}],lidPnMappings:[{pn:'201000000001@s.whatsapp.net',lid:'123456789012345@lid'}]});await wa.contactWrites;
 assert.equal(saved[0].saved,null);assert.equal(saved[1].lid,'123456789012345@lid');assert.equal(saved[1].saved,null);await wa.close();
});

test('whole-send timeout stops hung transport, removes ack listener and requires recovery',async()=>{
 const wa=new WhatsApp({},'/tmp',false),ws=new EventEmitter();let destroyed=0;wa.sendTimeoutMs=20;wa.view.state='connected';wa.sock={ws,user:{id:'201000000009@s.whatsapp.net'},destroy:async()=>{destroyed++;},sendMessage:async()=>new Promise(()=>{})};
 await assert.rejects(()=>wa.publish({image:'one.jpg',caption:'',audience:['201000000000@s.whatsapp.net']}),e=>e.code==='WA_SEND_TIMEOUT');await new Promise(r=>setImmediate(r));assert.equal(destroyed,1);assert.equal(wa.sock,null);assert.equal(wa.connected(),false);assert.equal(wa.view.restartRequired,true);assert.equal(ws.listenerCount('CB:ack,class:message'),0);
});

test('positive server acknowledgement remains success if library return stalls afterwards',async()=>{
 const wa=new WhatsApp({},'/tmp',false),ws=new EventEmitter();wa.sendTimeoutMs=20;wa.view.state='connected';wa.sock={ws,user:{id:'201000000009@s.whatsapp.net'},destroy:async()=>{},sendMessage:async(jid,content,options)=>{ws.emit('CB:ack,class:message',{attrs:{from:jid,id:options.messageId}});return new Promise(()=>{});}};
 const receipt=await wa.publish({image:'one.jpg',caption:'',audience:['201000000000@s.whatsapp.net']});assert.equal(receipt.acknowledged,true);assert.equal(wa.view.restartRequired,true);assert.equal(ws.listenerCount('CB:ack,class:message'),0);
});

test('saved linked account reconnects after restart when registered flag is false',async()=>{
 let connects=0;const fake={ev:{on(){}},connect:async()=>{connects++;},destroy:async()=>{}};
 const store={remote:true,bridge:{call:async(method)=>{if(method==='authGet')return{main:JSON.stringify({registered:false,me:{id:'201000000009@s.whatsapp.net'}})};return true;}}};
 const wa=new WhatsApp(store,'/tmp',false,()=>fake);await wa.init();assert.equal(connects,1);assert.equal(wa.view.state,'connecting');await wa.close();
});

test('status-only socket ignores private and group chats while keeping status/system traffic and bounded own-status retries',async()=>{
 let options;const fake={ev:{on(){}},connect:async()=>{},destroy:async()=>{}};const wa=new WhatsApp({},'/tmp',false,opts=>{options=opts;return fake;});wa.auth={state:{creds:{registered:false},keys:{}},saveCreds:async()=>{},close:async()=>{}};await wa.connect();assert.equal(options.shouldIgnoreJid('201000000001@s.whatsapp.net'),true);assert.equal(options.shouldIgnoreJid('123456789012345@lid'),true);assert.equal(options.shouldIgnoreJid('123456@g.us'),true);assert.equal(options.shouldIgnoreJid('status@broadcast'),false);assert.equal(options.shouldIgnoreJid('s.whatsapp.net'),false);assert.equal(options.emitOwnEvents,false);assert.equal(await options.getMessage({}),undefined);assert.deepEqual(options.recentMessageCache,{maxMessages:4,ttlMs:300000});await wa.close();
});
