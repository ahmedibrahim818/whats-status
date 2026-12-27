import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {normalizeVideo} from '../src/video.js';
import {mediaResponse} from '../cloudflare/media.js';
import {createApp} from '../src/server.js';
import {WhatsApp} from '../src/whatsapp.js';
import {EventEmitter} from 'node:events';
const require=createRequire(import.meta.url),ffmpeg=require.resolve('@defrex/ffmpeg-linux-x64/ffmpeg'),ffprobe=require.resolve('@ffprobe-installer/linux-x64/ffprobe');
function fixture(dir,name,duration,codec='mpeg4'){
 const path=join(dir,name+'.mp4');execFileSync(ffmpeg,['-v','error','-y','-f','lavfi','-i','color=c=blue:s=160x90:r=5','-t',String(duration),'-threads','1','-c:v',codec,'-pix_fmt','yuv420p',path]);return readFileSync(path);
}
test('MP4 validation and real compression, rejects invalid or overlong videos',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'video-test-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const input=fixture(dir,'input',1),out=await normalizeVideo(input);assert.ok(out.length>0&&out.length<10485760);
 const info=JSON.parse(execFileSync(ffprobe,['-v','error','-show_entries','stream=codec_name','-of','json','-i','pipe:0'],{input:out}).toString());assert.equal(info.streams[0].codec_name,'h264');
 await assert.rejects(()=>normalizeVideo(fixture(dir,'long',31)),/30 ثانية/);await assert.rejects(()=>normalizeVideo(Buffer.from('bad file')),/MP4/);
});
test('video media supports range previews and rejects invalid ranges',async()=>{
 const bytes=Uint8Array.from([1,2,3,4,5]);let r=mediaResponse(bytes,'a.mp4','bytes=1-3');assert.equal(r.status,206);assert.equal(r.headers.get('Content-Type'),'video/mp4');assert.equal(r.headers.get('Content-Range'),'bytes 1-3/5');assert.deepEqual([...new Uint8Array(await r.arrayBuffer())],[2,3,4]);assert.equal(mediaResponse(bytes,'a.mp4','bytes=6-').status,416);assert.equal(mediaResponse(bytes,'a.jpg',null).headers.get('Content-Type'),'image/jpeg');
});
test('save a video with weekly schedule, authenticated preview, edit without reupload, demo publish',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'video-api-'));const service=await createApp({directory:dir,password:'test-password-123456',demo:true,production:false});
 const server=service.app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 t.after(async()=>{server.close();await service.close();rmSync(dir,{recursive:true,force:true});});const base='http://127.0.0.1:'+server.address().port;let cookie='';
 const call=(url,options={})=>fetch(base+url,{...options,headers:{Cookie:cookie,'X-Requested-With':'StatusApp',...options.headers}});
 const json=(path,body)=>call(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const login=await json('/api/login',{password:'test-password-123456'});cookie=login.headers.get('set-cookie').split(';')[0];assert.equal((await json('/api/audience',{audience:['201000000000'],revision:0})).status,200);
 const id=randomUUID(),config={id,revision:0,title:'Video',times:['10:00'],caption:'',enabled:true,scheduleMode:'weekly',scheduleDate:'2027-01-03'};const video=fixture(dir,'upload',1);
 const upload=async(c,bytes)=>{const form=new FormData();form.set('config',JSON.stringify(c));if(bytes)form.set('image',new Blob([bytes],{type:'video/mp4'}),'video.mp4');return call('/api/posts',{method:'POST',body:form});};
 const saved=await upload(config,video);assert.equal(saved.status,200);const post=(await saved.json()).post;assert.match(post.image,/\.mp4$/);assert.equal(post.scheduleMode,'weekly');
 const preview=await call('/api/posts/'+id+'/image',{headers:{Range:'bytes=0-15'}});assert.equal(preview.status,206);assert.equal(preview.headers.get('content-type'),'video/mp4');
 assert.equal((await fetch(base+'/api/posts/'+id+'/image')).status,401);
 const edited=await upload({...config,revision:post.revision,caption:'edit'});assert.equal(edited.status,200);assert.equal((await edited.json()).post.image,post.image);
 assert.equal((await json('/api/publish',{postId:id})).status,200);
});
test('WhatsApp adapter sends actual video payload only to mock status broadcast',async()=>{
 const wa=new WhatsApp({},'/private/data',false);wa.view.state='connected';let call;const ws=new EventEmitter();
 wa.sock={ws,user:{id:'201000000009@s.whatsapp.net'},sendMessage:async(...args)=>{call=args;ws.emit('CB:ack,class:message',{attrs:{from:'status@broadcast',id:args[2].messageId}});return{key:{id:args[2].messageId}};}};
 await wa.publish({image:'one.mp4',caption:'video',audience:['201000000000@s.whatsapp.net']});assert.equal(call[0],'status@broadcast');assert.deepEqual(call[1],{video:{url:'/private/data/images/one.mp4'},mimetype:'video/mp4',caption:'video'});
});
