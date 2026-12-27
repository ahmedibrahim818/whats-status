import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {createApp} from '../src/server.js';

test('multi-picture HTTP workflow: isolated edits, toggles, previews, archive, restore and simulated publish',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'status-api-')),service=await createApp({directory,password:'test-password-123456',demo:true,production:false});
 const server=service.app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const base='http://127.0.0.1:'+server.address().port;let cookie='';
 const call=(url,options={})=>fetch(base+url,{...options,headers:{Cookie:cookie,'X-Requested-With':'StatusApp',...options.headers}});
 const json=(path,body)=>call(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const image=await sharp({create:{width:25,height:25,channels:3,background:'#146c55'}}).png().toBuffer();
 const upload=(config,bytes=image)=>{const form=new FormData();form.set('config',JSON.stringify(config));if(bytes)form.set('image',new Blob([bytes],{type:'image/png'}),'photo.png');return call('/api/posts',{method:'POST',body:form});};
 try{
  assert.equal((await call('/api/state')).status,401);
  assert.equal((await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:'test-password-123456'})})).status,403);
  assert.equal((await json('/api/login',{password:'bad'})).status,401);
  const login=await json('/api/login',{password:'test-password-123456'});assert.equal(login.status,200);cookie=login.headers.get('set-cookie').split(';')[0];assert.match(login.headers.get('set-cookie'),/HttpOnly/);
  assert.equal((await call('/api/pause',{method:'POST',headers:{Origin:'https://attacker.invalid'}})).status,403);
  assert.equal((await json('/api/audience',{audience:['201000000000'],revision:0})).status,200);
  const first={id:randomUUID(),revision:0,title:'الصورة الأولى',times:['10:00','20:00'],caption:'الدعم',enabled:true};
  const second={id:randomUUID(),revision:0,title:'الصورة الثانية',times:['12:00'],caption:'المواعيد',enabled:false};
  let r=await upload(first);assert.equal(r.status,200);const firstPost=(await r.json()).post;
  r=await upload(second);assert.equal(r.status,200);const secondPost=(await r.json()).post;
  const state=await(await call('/api/state')).json();assert.equal(state.config.schemaVersion,2);assert.equal(state.config.posts.length,2);assert.equal(state.config.posts[0].enabled,true);assert.equal(state.config.posts[1].enabled,false);
  const preview=await call(`/api/posts/${first.id}/image`);assert.equal(preview.status,200);assert.match(preview.headers.get('content-type'),/image\/jpeg/);
  assert.equal((await upload({...first,revision:1},Buffer.from('not-an-image'))).status,400);
  // A duplicate create cannot create a second schedule or discard the saved image.
  assert.equal((await upload(first)).status,409);assert.equal(service.store.settings().posts.length,2);assert.equal(service.store.rows('SELECT count(*) AS n FROM images')[0].n,2);
  r=await upload({...second,revision:secondPost.revision,title:'الصورة الثانية المعدلة',times:['14:00']},null);assert.equal(r.status,200);let edited=(await r.json()).post;
  assert.deepEqual(service.store.settings().posts[0],firstPost);
  assert.equal((await json(`/api/posts/${first.id}/toggle`,{revision:firstPost.revision,enabled:false})).status,200);
  assert.equal(service.store.settings().posts[1].title,'الصورة الثانية المعدلة');
  r=await json(`/api/posts/${second.id}/archive`,{revision:edited.revision,archived:true});assert.equal(r.status,200);edited=(await r.json()).post;
  assert.equal((await json('/api/publish',{postId:second.id})).status,409);
  r=await json(`/api/posts/${second.id}/archive`,{revision:edited.revision,archived:false});assert.equal(r.status,200);edited=(await r.json()).post;assert.equal(edited.enabled,false);
  assert.equal((await json('/api/publish',{postId:first.id})).status,200);assert.match(service.store.runs()[0].detail,/الصورة الأولى/);assert.equal(service.store.runs()[0].state,'simulated');
  assert.equal((await json(`/api/posts/${second.id}/toggle`,{revision:edited.revision,enabled:true})).status,200);
  assert.equal((await call('/api/pause',{method:'POST'})).status,200);assert.ok(service.store.settings().posts.every(p=>!p.enabled));
  assert.equal((await json('/api/config',{})).status,409);
  await call('/api/logout',{method:'POST'});assert.equal((await call('/api/state')).status,401);
 }finally{await new Promise(r=>server.close(r));await service.close();rmSync(directory,{recursive:true,force:true});}
});
test('production requires strong password and HTTPS origin',async()=>{await assert.rejects(()=>createApp({password:'short'}));await assert.rejects(()=>createApp({password:'a-long-password-for-test',production:true,origin:'http://example.test'}));});
