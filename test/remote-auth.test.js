import test from 'node:test';
import assert from 'node:assert/strict';
import {remoteAuth} from '../src/remote-auth.js';

test('saving a linked-device identity keeps unattended scheduling alive when registered is false',async()=>{
 const calls=[];
 const bridge={call:async(method,...args)=>{
  calls.push([method,...args]);
  if(method==='authGet')return {main:JSON.stringify({registered:false,me:{id:'201000000000@s.whatsapp.net'}})};
 }};
 const auth=await remoteAuth(bridge);
 await auth.saveCreds();
 assert.deepEqual(calls.at(-1),['linked',true]);
 await auth.close();
});

test('saving unpaired credentials does not mark a device linked',async()=>{
 const calls=[];
 const bridge={call:async(method,...args)=>{
  calls.push([method,...args]);
  if(method==='authGet')return {main:JSON.stringify({registered:false})};
 }};
 const auth=await remoteAuth(bridge);
 await auth.saveCreds();
 assert.deepEqual(calls.at(-1),['linked',false]);
 await auth.close();
});
