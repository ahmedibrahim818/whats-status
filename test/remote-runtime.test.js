import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {Ledger} from '../cloudflare/ledger.js';
import {Bridge,RemoteStore} from '../src/remote-store.js';
import {remoteAuth} from '../src/remote-auth.js';

async function fixture(t){
 const db=new DatabaseSync(':memory:');const sql={exec(q,...args){const stmt=db.prepare(q);const a=args.map(v=>v instanceof ArrayBuffer?new Uint8Array(v):v);if(stmt.columns().length)return{toArray:()=>stmt.all(...a)};stmt.run(...a);return{toArray:()=>[]};}};
 const ledger=new Ledger(sql,fn=>{db.exec('BEGIN');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}});
 ledger.putDoc('epoch','test-runtime');
 const server=createServer(async(req,res)=>{
  if(req.headers['x-state-epoch']!=='test-runtime'){res.writeHead(409).end();return;}
  try{
   const chunks=[];for await(const b of req)chunks.push(b);const bytes=Buffer.concat(chunks);
   if(req.url==='/rpc'){const {method,args}=JSON.parse(bytes);const result=ledger.dispatch(method,args,'test-runtime');res.setHeader('Content-Type','application/json');res.end(JSON.stringify(result??null));return;}
   const name=req.url.slice('/images/'.length);
   if(req.method==='PUT'){ledger.putImage(name,bytes);res.end('{}');}
   else if(req.method==='GET'){const data=ledger.getImage(name);if(!data)res.writeHead(404).end();else res.end(data);}
   else{ledger.deleteImage(name);res.end('{}');}
  }catch(e){res.writeHead(e.message==='CONFLICT'?409:500).end();}
 });
 server.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 t.after(async()=>{await new Promise(r=>server.close(r));db.close();});
 const base='http://127.0.0.1:'+server.address().port;return{ledger,bridge:new Bridge(base,'test-runtime'),base};
}
test('remote store keeps config, image and run claims when runtime adapters are recreated',async t=>{
 const f=await fixture(t);const first=new RemoteStore(f.bridge);await first.init();const config=await first.settings();
 await first.putImage('one.jpg',Buffer.from('image-storage-round-trip'));
 await first.upsertPost({id:'one',title:'one',caption:'',enabled:false,image:'one.jpg',times:['10:00']},0);
 const id=await first.claim('one-slot','2026-12-24T08:00:00Z');
 const second=new RemoteStore(f.bridge);await second.init();assert.equal((await second.settings()).posts[0].image,'one.jpg');assert.equal((await second.getImage('one.jpg')).toString(),'image-storage-round-trip');assert.equal(await second.claim('one-slot','2026-12-24T08:00:00Z'),null);await second.finish(id,'simulated','test');assert.equal((await first.runs())[0].state,'simulated');
});
test('stale runtime generations cannot read or write durable state',async t=>{const f=await fixture(t);await assert.rejects(()=>new Bridge(f.base,'old-runtime').call('config'),/CONFLICT/);});
test('Baileys auth serialization survives a reconstructed runtime using remote state',async t=>{
 const f=await fixture(t);const first=await remoteAuth(f.bridge);const publicKey=Buffer.from(first.state.creds.noiseKey.public);
 await first.saveCreds();await first.state.keys.set({'storage-test':{'one':{payload:Buffer.from([1,2,3])}}});
 const second=await remoteAuth(f.bridge);assert.deepEqual(Buffer.from(second.state.creds.noiseKey.public),publicKey);
 const result=await second.state.keys.get('storage-test',['one']);assert.deepEqual(Buffer.from(result.one.payload),Buffer.from([1,2,3]));
 await second.state.keys.set({'storage-test':{'one':null}});assert.deepEqual(await first.state.keys.get('storage-test',['one']),{});
});

test('remote auth list uses bounded pages with unchanged serialized values',async t=>{
 const f=await fixture(t),auth=await remoteAuth(f.bridge);await auth.state.keys.set({'storage-test':{a:{x:1},b:{x:2}}});const values=[];for await(const pair of auth.state.keys.list('storage-test'))values.push(pair);assert.deepEqual(values,[['a',{x:1}],['b',{x:2}]]);
});
