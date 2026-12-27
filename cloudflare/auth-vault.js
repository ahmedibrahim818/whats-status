import {Buffer} from 'node:buffer';
const encoder=new TextEncoder();
const prefix='enc:v1:';
const authTypes=new Set(['creds','pre-key','session','sender-key','sender-key-memory','app-state-sync-key','app-state-sync-version','lid-mapping','device-list','tctoken','identity-key','message-secret']);
const requireType=type=>{if(!authTypes.has(type))throw new Error('Unsupported auth record type');};
export class AuthVault {
 constructor(ledger,secret,tenant){this.ledger=ledger;this.secret=secret;this.tenant=tenant;this.keyPromise=null;this.migrating=null;}
 async key(){
  if(!this.keyPromise)this.keyPromise=(async()=>{
   const bytes=Buffer.from(this.secret||'','base64');if(bytes.length!==32)throw new Error('Auth vault key unavailable');
   const master=await crypto.subtle.importKey('raw',bytes,'HKDF',false,['deriveKey']);
   return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:encoder.encode('wojod-auth-vault-v1'),info:encoder.encode(this.tenant)},master,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  })();return this.keyPromise;
 }
 aad(type,id){return encoder.encode(JSON.stringify([this.tenant,type,id]));}
 async encrypt(type,id,value){
  const key=await this.key(),iv=crypto.getRandomValues(new Uint8Array(12));
  const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:this.aad(type,id),tagLength:128},key,encoder.encode(value));
  return prefix+Buffer.from(iv).toString('base64')+':'+Buffer.from(data).toString('base64');
 }
 async decrypt(type,id,value){
  if(!value.startsWith(prefix)){if(value.startsWith('enc:'))throw new Error('Unsupported vault record');if(this.ledger.doc('authVaultStatus')?.done)throw new Error('Unencrypted auth record rejected');return value;}
  const parts=value.slice(prefix.length).split(':');if(parts.length!==2)throw new Error('Invalid vault record');
  const iv=Buffer.from(parts[0],'base64'),data=Buffer.from(parts[1],'base64');if(iv.length!==12||data.length<16)throw new Error('Invalid vault record');
  const result=await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:this.aad(type,id),tagLength:128},await this.key(),data);return new TextDecoder().decode(result);
 }
 async get(type,ids){
  requireType(type);
  await this.key();const rows=this.ledger.authGet(type,ids),result={};
  await Promise.all(Object.entries(rows).map(async([id,value])=>{result[id]=await this.decrypt(type,id,value);}));return result;
 }
 async set(rows){
  if(!Array.isArray(rows)||rows.length>2000)throw new Error('Invalid auth batch');
  for(const row of rows){requireType(row.type);if(typeof row.id!=='string'||!row.id||row.id.length>2048||(row.value!==null&&typeof row.value!=='string'))throw new Error('Invalid auth record');if(row.type==='message-secret'&&row.value!==null){const record=JSON.parse(row.value);if(!record||Object.keys(record).some(key=>!['secret','timestampS','expiresAtS'].includes(key)))throw new Error('Message content storage is forbidden');}}
  const encrypted=await Promise.all(rows.map(async row=>({...row,value:row.value===null?null:await this.encrypt(row.type,row.id,row.value)})));
  return this.ledger.authSet(encrypted);
 }
 async list(type){requireType(type);await this.key();const rows=this.ledger.rows('SELECT id,value FROM auth WHERE type=? ORDER BY id LIMIT 2001',type);if(rows.length>2000)throw new Error('Use paginated auth reads');return Promise.all(rows.map(async row=>({...row,value:await this.decrypt(type,row.id,row.value)})));}
 async page(type,cursor='',limit=250){
  requireType(type);
  await this.key();limit=Math.min(250,Math.max(1,limit));
  const rows=this.ledger.rows('SELECT id,value FROM auth WHERE type=? AND id>? ORDER BY id LIMIT ?',type,cursor,limit);
  return{rows:await Promise.all(rows.map(async row=>({...row,value:await this.decrypt(type,row.id,row.value)}))),next:rows.length===limit?rows.at(-1).id:null};
 }
 async migrate(limit=1000){
  if(this.ledger.doc('authVaultStatus')?.done)return{done:true,migrated:0};
  if(this.migrating)return this.migrating;
  this.migrating=(async()=>{
   const rows=this.ledger.rows("SELECT type,id,value FROM auth WHERE value NOT LIKE 'enc:v1:%' LIMIT ?",Math.min(1000,Math.max(1,limit)));
   const encrypted=await Promise.all(rows.map(async row=>({...row,cipher:await this.encrypt(row.type,row.id,row.value)})));
   this.ledger.transaction(()=>{for(const row of encrypted)this.ledger.sql.exec('UPDATE auth SET value=? WHERE type=? AND id=? AND value=?',row.cipher,row.type,row.id,row.value);});
   const done=rows.length<Math.min(1000,Math.max(1,limit));this.ledger.putDoc('authVaultStatus',{enabled:true,done,lastBatch:rows.length,updatedAt:Date.now()});return{done,migrated:rows.length};
  })();try{return await this.migrating;}finally{this.migrating=null;}
 }
}
