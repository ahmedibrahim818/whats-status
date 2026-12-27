import {timingSafeEqual} from 'node:crypto';
const enc=new TextEncoder();
// Cloudflare production WebCrypto (including node:crypto) caps PBKDF2 at 100,000.
export const PASSWORD_ROUNDS=100000;
const toHex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
const fromHex=value=>new Uint8Array(value.match(/../g).map(x=>parseInt(x,16)));
export function normalizeLoginPhone(value){
 let phone=String(value||'').replace(/[٠-٩]/g,c=>'٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/[\s()+-]/g,'');
 if(/^01\d{9}$/.test(phone))phone='20'+phone.slice(1);
 if(!/^[1-9]\d{7,14}$/.test(phone))throw new Error('INVALID_PHONE');return phone;
}
export async function passwordDigest(password,salt=crypto.getRandomValues(new Uint8Array(16))){
 if(typeof password!=='string'||password.length<10||password.length>256)throw new Error('INVALID_PASSWORD');
 const key=await crypto.subtle.importKey('raw',enc.encode(password),'PBKDF2',false,['deriveBits']);
 const bits=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt,iterations:PASSWORD_ROUNDS},key,256);
 return JSON.stringify({v:1,algorithm:'PBKDF2-SHA256',rounds:PASSWORD_ROUNDS,salt:toHex(salt),hash:toHex(new Uint8Array(bits))});
}
export async function verifyPassword(password,record){
 const saved=JSON.parse(record);if(!Number.isInteger(saved.rounds)||saved.rounds<100000||saved.rounds>PASSWORD_ROUNDS||!(/^[a-f0-9]{32}$/.test(saved.salt))||!(/^[a-f0-9]{64}$/.test(saved.hash)))throw new Error('INVALID_PASSWORD_RECORD');const key=await crypto.subtle.importKey('raw',enc.encode(typeof password==='string'?password:''),'PBKDF2',false,['deriveBits']);
 const bits=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:fromHex(saved.salt),iterations:saved.rounds},key,256);
 return timingSafeEqual(new Uint8Array(bits),fromHex(saved.hash));
}
export class Accounts {
 constructor(sql,transaction){
  this.sql=sql;this.transaction=transaction;
  sql.exec('CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY,phone TEXT UNIQUE NOT NULL,name TEXT NOT NULL,password TEXT NOT NULL,role TEXT NOT NULL,tenant TEXT UNIQUE NOT NULL,active INTEGER NOT NULL DEFAULT 1,auth_version INTEGER NOT NULL DEFAULT 1,revision INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS account_sessions (token TEXT PRIMARY KEY,user_id TEXT NOT NULL,expires INTEGER NOT NULL,auth_version INTEGER NOT NULL,revoked INTEGER NOT NULL DEFAULT 0)');
  sql.exec('CREATE TABLE IF NOT EXISTS account_rates (key TEXT PRIMARY KEY,start INTEGER NOT NULL,count INTEGER NOT NULL)');
 }
 rows(q,...args){return this.sql.exec(q,...args).toArray();}
 get(id){return this.rows('SELECT * FROM users WHERE id=?',id)[0];}
 public(row){if(!row)return null;return{id:row.id,phone:row.phone,name:row.name,role:row.role,tenant:row.tenant,active:!!row.active,revision:row.revision,createdAt:row.created_at};}
 async ensureAdmin(phone,password){
  const existing=this.rows("SELECT * FROM users WHERE role='admin'")[0];if(existing)return this.public(existing);
  phone=normalizeLoginPhone(phone);const digest=await passwordDigest(password);
  return this.transaction(()=>{
   const current=this.rows("SELECT * FROM users WHERE role='admin'")[0];if(current)return this.public(current);
   const id=crypto.randomUUID();this.sql.exec('INSERT INTO users(id,phone,name,password,role,tenant,created_at) VALUES(?,?,?,?,?,?,?)',id,phone,'مدير النظام',digest,'admin','primary-account',new Date().toISOString());return this.public(this.get(id));
  });
 }
 requireAdmin(id){const actor=this.get(id);if(!actor?.active||actor.role!=='admin')throw new Error('FORBIDDEN');return actor;}
 list(actorId){this.requireAdmin(actorId);return this.rows('SELECT * FROM users ORDER BY created_at').map(r=>this.public(r));}
 rate(key,limit,windowMs){const now=Date.now();let row=this.rows('SELECT * FROM account_rates WHERE key=?',key)[0];if(!row||now-row.start>=windowMs)row={start:now,count:0};const count=row.count+1;this.sql.exec('INSERT INTO account_rates(key,start,count) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET start=excluded.start,count=excluded.count',key,row.start,count);this.sql.exec('DELETE FROM account_rates WHERE start<?',now-86400000);return count<=limit;}
 async login(phone,password,tokenHash){
  try{phone=normalizeLoginPhone(phone);}catch{phone='invalid';}
  const row=this.rows('SELECT * FROM users WHERE phone=?',phone)[0];
  const dummy=JSON.stringify({salt:'00000000000000000000000000000000',rounds:PASSWORD_ROUNDS,hash:'00'.repeat(32)});
  const valid=await verifyPassword(typeof password==='string'&&password.length<=256?password:'',row?.password||dummy);
  let latest=row&&this.get(row.id);
  if(!valid||!latest?.active||latest.password!==row.password||latest.auth_version!==row.auth_version)throw new Error('INVALID_LOGIN');
  const expires=Date.now()+43200000;this.sql.exec('DELETE FROM account_sessions WHERE expires<?',Date.now());
  this.sql.exec('INSERT INTO account_sessions(token,user_id,expires,auth_version) VALUES(?,?,?,?)',tokenHash,latest.id,expires,latest.auth_version);
  return{user:this.public(latest),expires};
 }
 authenticate(tokenHash){
  const session=this.rows('SELECT * FROM account_sessions WHERE token=?',tokenHash)[0];if(!session)return{recognized:false,user:null};
  const user=this.get(session.user_id);if(session.revoked||session.expires<Date.now()||!user?.active||session.auth_version!==user.auth_version)return{recognized:true,user:null};
  return{recognized:true,user:this.public(user),expires:session.expires};
 }
 importLegacy(tokenHash,expires){
  const admin=this.rows("SELECT * FROM users WHERE role='admin'")[0];
  if(!admin?.active||admin.auth_version!==1||expires<Date.now()||this.authenticate(tokenHash).recognized)return this.authenticate(tokenHash);
  this.sql.exec('INSERT INTO account_sessions(token,user_id,expires,auth_version) VALUES(?,?,?,?)',tokenHash,admin.id,expires,admin.auth_version);return this.authenticate(tokenHash);
 }
 logout(tokenHash){this.sql.exec('UPDATE account_sessions SET revoked=1 WHERE token=?',tokenHash);return true;}
 async create(actorId,input){
  this.requireAdmin(actorId);const phone=normalizeLoginPhone(input.phone),name=String(input.name||'').trim();if(!name||name.length>80)throw new Error('INVALID_NAME');
  if(this.rows('SELECT id FROM users WHERE phone=?',phone).length)throw new Error('PHONE_EXISTS');
  const digest=await passwordDigest(input.password);
  return this.transaction(()=>{
   this.requireAdmin(actorId);if(this.rows('SELECT id FROM users WHERE phone=?',phone).length)throw new Error('PHONE_EXISTS');
   if(this.rows('SELECT count(*) AS n FROM users')[0].n>=50)throw new Error('USER_LIMIT');
   const id=crypto.randomUUID();this.sql.exec('INSERT INTO users(id,phone,name,password,role,tenant,created_at) VALUES(?,?,?,?,?,?,?)',id,phone,name,digest,'user','user-'+id,new Date().toISOString());return this.public(this.get(id));
  });
 }
 async update(actorId,id,input){
  this.requireAdmin(actorId);const previous=this.get(id);if(!previous)throw new Error('NOT_FOUND');
  if(previous.revision!==input.revision)throw new Error('CONFLICT');
  if(typeof input.active!=='boolean')throw new Error('INVALID_STATUS');
  if(previous.role==='admin'&&!input.active)throw new Error('CANNOT_DISABLE_ADMIN');
  const digest=input.password?await passwordDigest(input.password):previous.password;
  return this.transaction(()=>{
   this.requireAdmin(actorId);const current=this.get(id);if(current.revision!==previous.revision)throw new Error('CONFLICT');
   const changed=digest!==current.password||input.active!==!!current.active;
   this.sql.exec('UPDATE users SET active=?,password=?,auth_version=auth_version+?,revision=revision+1 WHERE id=?',input.active?1:0,digest,changed?1:0,id);return this.public(this.get(id));
  });
 }
 enabled(id){return !!this.get(id)?.active;}
}
