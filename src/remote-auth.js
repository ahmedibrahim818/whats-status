// Implements Baileys' documented AuthenticationState storage contract.
// All encoding and protocol key handling remain in the established Baileys library.
import {authWriter} from './auth-writer.js';
import { initAuthCreds, BufferJSON, proto } from 'baileys';
export async function remoteAuth(bridge){
  const saved=await bridge.call('authGet','creds',['main']);
  const creds=saved.main?JSON.parse(saved.main,BufferJSON.reviver):initAuthCreds();
  const decode=(type,value)=>{let result=JSON.parse(value,BufferJSON.reviver);if(type==='app-state-sync-key'&&result)result=proto.Message.AppStateSyncKeyData.fromObject(result);return result;};
  const writer=authWriter(rows=>bridge.call('authSet',rows));
  const state={creds,keys:{
    get:async(type,ids)=>{await writer.wait();const rows=await bridge.call('authGet',type,ids);return Object.fromEntries(Object.entries(rows).map(([id,v])=>[id,decode(type,v)]));},
    set:async data=>{const rows=[];for(const [type,bucket] of Object.entries(data))for(const[id,value]of Object.entries(bucket||{}))rows.push({type,id,value:value===null?null:JSON.stringify(value,BufferJSON.replacer)});await writer.rows(rows);},
    clear:()=>writer.operation(()=>bridge.call('authClear')),
    list:async function*(type){await writer.wait();let cursor='';do{const page=await bridge.call('authListPage',type,cursor);for(const row of page.rows)yield[row.id,decode(type,row.value)];cursor=page.next;}while(cursor);},
    listIds:async function*(type){await writer.wait();let cursor='';do{const page=await bridge.call('authListPage',type,cursor);for(const row of page.rows)yield row.id;cursor=page.next;}while(cursor);},
  }};
  return{state,saveCreds:()=>{const value=JSON.stringify(creds,BufferJSON.replacer);return writer.operation(async()=>{await bridge.call('authSet',[{type:'creds',id:'main',value}]);await bridge.call('linked',!!(creds.registered||creds.me?.id));});},close:()=>writer.wait()};
}
