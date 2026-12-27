import {mediaResponse,mediaType} from './media.js';
import {AuthVault} from './auth-vault.js';
import {handleRequest} from './router.js';
import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
import {savedContacts} from './privacy.js';
import {Accounts} from './accounts.js';
import {tokenFrom,sessionHash,sessionToken,readJSON,publicError,normalizeLoginPhone} from './auth-http.js';
import { Ledger } from './ledger.js';
import bootstrap from './bootstrap.js';
import bundle from './bundle.js';
import assets from './assets.js';

const headers={ 'Cache-Control':'no-store, private','X-Frame-Options':'DENY','Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
  'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  'Strict-Transport-Security':'max-age=31536000; includeSubDomains' };
const json=(value,status=200,extra={})=>Response.json(value,{status,headers:{...headers,...extra}});
const smallJSON=readJSON;
const safeUser=user=>user?{id:user.id,name:user.name,phone:user.phone,role:user.role,active:user.active,revision:user.revision}:null;

export class AccountDirectory extends DurableObject {
  constructor(ctx,env){super(ctx,env);this.env=env;this.bootstrapPromise=null;ctx.blockConcurrencyWhile(async()=>{this.users=new Accounts(ctx.storage.sql,fn=>ctx.storage.transactionSync(fn));});}
  async ready(){
    if(!this.bootstrapPromise)this.bootstrapPromise=(async()=>{
      const admin=await this.users.ensureAdmin(this.env.ADMIN_PHONE,this.env.ADMIN_PASSWORD);
      await this.env.STATUS_ACCOUNT.getByName('primary-account').adoptOwner(admin);return admin;
    })().catch(error=>{this.bootstrapPromise=null;throw error;});
    return this.bootstrapPromise;
  }
  async login(phone,password,tokenHash,ip){
    await this.ready();if(!this.users.rate('login-ip:'+ip,15,900000))throw new Error('RATE_LIMIT');
    let normalized;try{normalized=normalizeLoginPhone(phone);}catch{normalized='invalid';}const phoneKey=await sessionHash(normalized);if(!this.users.rate('login-phone:'+phoneKey,30,900000))throw new Error('RATE_LIMIT');
    return this.users.login(phone,password,tokenHash);
  }
  async authenticate(hash){
    await this.ready();const found=this.users.authenticate(hash);if(found.recognized)return found;
    const legacy=await this.env.STATUS_ACCOUNT.getByName('primary-account').legacySession(hash);
    return legacy?this.users.importLegacy(hash,legacy.expires):found;
  }
  async logout(hash){await this.ready();return this.users.logout(hash);}
  async listUsers(actorId){await this.ready();return this.users.list(actorId);}
  async createUser(actorId,input){await this.ready();if(!this.users.rate('create:'+actorId,20,3600000))throw new Error('RATE_LIMIT');return this.users.create(actorId,input);}
  async updateUser(actorId,id,input){await this.ready();return this.users.update(actorId,id,input);}
  async enabled(id){await this.ready();return this.users.enabled(id);}
}

export class StatusAccount extends DurableObject {
  constructor(ctx,env){
    super(ctx,env);this.env=env;this.starting=null;
    ctx.blockConcurrencyWhile(async()=>{this.ledger=new Ledger(ctx.storage.sql,fn=>ctx.storage.transactionSync(fn));this.vault=new AuthVault(this.ledger,env.AUTH_VAULT_KEY,ctx.id.toString());});
  }
  async internal(request,epoch){
    if(epoch!==this.ledger.doc('epoch'))return json({error:'Stale runtime'},409);
    const path=new URL(request.url).pathname;
    if(path==='/rpc'&&request.method==='POST'){
      const {method,args}=await smallJSON(request,4*1024*1024);
      try{
        if(method==='canPublish')return json(await this.isEnabled());
        let result;
        if(method==='authGet')result=await this.vault.get(...args);
        else if(method==='authSet')result=await this.vault.set(...args);
        else if(method==='authListPage')result=await this.vault.page(...args);
        else if(method==='authList')result=await this.vault.list(...args);
        else if(method==='vaultMigrate')result=await this.vault.migrate(1000);
        else result=this.ledger.dispatch(method,args,epoch);
        if(['view','save','linked','saveAudience','upsertPost','changePost','pauseAll','disableAccount','savePrivacy','followPhonePrivacy','approvePhonebook','enableSyncedScheduling'].includes(method))await this.ensureAlarm();
        return json(result??null);
      }catch(e){return json({error:e.message==='CONFLICT'?'Conflict':'Invalid storage operation'},e.message==='CONFLICT'?409:400);}
    }
    if(path.startsWith('/images/')){
      const name=path.slice('/images/'.length);
      if(!/^[a-f0-9]{32}\.(jpg|mp4)$/.test(name))return json({error:'Invalid image'},400);
      if(request.method==='GET'){const bytes=this.ledger.getImage(name);return bytes?new Response(bytes,{headers:{...headers,'Content-Type':mediaType(name)}}):json({error:'Missing image'},404);}
      if(request.method==='PUT'){
        const declared=Number(request.headers.get('Content-Length')||0);if(declared>10*1024*1024)return json({error:'Image too large'},413);
        const bytes=await request.arrayBuffer();if(bytes.byteLength>10*1024*1024)return json({error:'Image too large'},413);
        this.ledger.putImage(name,new Uint8Array(bytes));return json({ok:true});
      }
      if(request.method==='DELETE'){this.ledger.deleteImage(name);return json({ok:true});}
    }
    return json({error:'Unknown internal route'},404);
  }
  async adoptOwner(user){
    if(this.ctx.id.toString()!==this.env.STATUS_ACCOUNT.idFromName(user.tenant).toString())throw new Error('Tenant identity mismatch');
    const owner=this.ledger.doc('owner');
    if(owner&&owner.id!==user.id)throw new Error('Tenant ownership mismatch');
    const next={id:user.id,tenant:user.tenant,profile:safeUser(user)};
    if(JSON.stringify(owner)!==JSON.stringify(next))this.ledger.putDoc('owner',next);return true;
  }
  async legacySession(hash){const session=this.ledger.sessionGet(hash);return session?.expires>Date.now()?{expires:session.expires}:null;}
  async revokeSession(hash){this.ledger.sessionDelete(hash);return true;}
  async isEnabled(){const owner=this.ledger.doc('owner');return !!owner&&!this.ledger.doc('suspended')&&await this.env.DIRECTORY.getByName('accounts').enabled(owner.id);}
  async fetchForUser(request,identity){
    await this.adoptOwner(identity.user);
    const old=this.ledger.sessionGet(identity.tokenHash);
    if(old?.expires!==identity.expires)this.ledger.sessionCreate(identity.tokenHash,identity.expires);
    return this.fetch(request);
  }
  async suspend(){this.ledger.putDoc('suspended',true);this.ledger.pauseAll();await this.ctx.storage.deleteAlarm();if(this.ctx.container?.running)await this.ctx.container.destroy();return true;}
  async resume(){this.ledger.putDoc('suspended',false);await this.ensureAlarm();return true;}
  async ensureAlarm(){
    if(this.ledger.doc('suspended'))return;
    if(this.ledger.doc('linked')||(this.ledger.doc('activeUntil')||0)>Date.now()){
      if(await this.ctx.storage.getAlarm()===null)await this.ctx.storage.setAlarm(Date.now()+60000);
    }
  }
  async ensureStarted(){
    if(this.starting)return this.starting;
    this.starting=this.startRuntime();
    try{return await this.starting;}finally{this.starting=null;}
  }
  async startRuntime(){
    if(!await this.isEnabled())throw new Error('Account disabled');
    const container=this.ctx.container;if(!container)throw new Error('Containers not configured');
    if(container.running&&this.ledger.doc('runtimeVersion')!==this.env.RUNTIME_VERSION)await container.destroy();
    if(!container.running){
      const epoch=crypto.randomUUID();this.ledger.putDoc('epoch',epoch);this.ledger.putDoc('runtimeVersion',this.env.RUNTIME_VERSION);
      this.ledger.putDoc('view',{state:'connecting',qr:null,pairingCode:null,phone:null,error:null,recordedAt:Date.now()});
      await container.interceptOutboundHttp('status.internal',this.ctx.exports.StateGateway({props:{objectId:this.ctx.id.toString(),epoch}}));
      container.start({image:'cloudflare/debian-trixie',instance:'lite',enableInternet:true,
        env:{ADMIN_PASSWORD:crypto.randomUUID()+crypto.randomUUID(),PUBLIC_ORIGIN:this.env.PUBLIC_ORIGIN,STATE_EPOCH:epoch,STATE_BRIDGE_URL:'http://status.internal',NODE_ENV:'production',DEMO_MODE:'false',HOST:'0.0.0.0',PORT:'3000'},
        entrypoint:['node','--input-type=module','-e',bootstrap]});
    }
    const port=container.getTcpPort(3000);
    // Do not hold blockConcurrencyWhile while bootstrapping: the runtime needs the state gateway.
    for(let attempt=0;attempt<90;attempt++){
      try{const response=await port.fetch('http://localhost/healthz',{signal:AbortSignal.timeout(1500)});if(response.ok)return port;}catch{}
      await new Promise(resolve=>setTimeout(resolve,1000));
    }
    throw new Error('Container startup timeout');
  }
  async fetch(request){
    const url=new URL(request.url),path=url.pathname;
    if(!['GET','POST'].includes(request.method))return json({error:'Method not allowed'},405);
    if(request.method==='POST'&&(request.headers.get('X-Requested-With')!=='StatusApp'||(request.headers.get('Origin')&&request.headers.get('Origin')!==this.env.PUBLIC_ORIGIN)))return json({error:'طلب غير مسموح.'},403);
    const token=tokenFrom(request);const session=token&&this.ledger.sessionGet(await sessionHash(token));
    if(!session||session.expires<Date.now())return json({error:'سجّل الدخول أولًا.'},401);
    if(path==='/api/state'&&request.method==='GET'){
      let connection=this.ledger.doc('view')||{state:'disconnected',qr:null,pairingCode:null,phone:null,error:null};
      if(connection.recordedAt&&Date.now()-connection.recordedAt>90000)connection={...connection,state:this.ledger.doc('linked')?'reconnecting':'disconnected',qr:null,pairingCode:null};
      return json({profile:this.ledger.doc('owner')?.profile,scheduler:{watchdogActive:!!await this.ctx.storage.getAlarm(),nextCheck:await this.ctx.storage.getAlarm(),lastHeartbeat:connection.recordedAt||null},privacyPreview:this.ledger.audiencePreview(),contactsMeta:this.ledger.doc('contactsMeta'),config:this.ledger.config(),contacts:savedContacts(this.ledger.contacts()),runs:this.ledger.runs(),connection,demo:false,serverTime:new Date().toISOString()});
    }
    const imageMatch=/^\/api\/posts\/([a-f0-9-]{36})\/image$/i.exec(path);
    if(imageMatch&&request.method==='GET'){
      const post=this.ledger.config().posts.find(p=>p.id===imageMatch[1]);
      if(!post?.image)return json({error:'Missing image'},404);
      const image=this.ledger.getImage(post.image);return image?mediaResponse(image,post.image,request.headers.get('Range'),headers):json({error:'Missing image'},404);
    }
    if(path==='/api/config')return json({error:'تم تحديث النظام لصور متعددة؛ حدّث الصفحة.'},409);
    const commands=new Set(['/api/contacts/verify-phone','/api/check-publication','/api/posts','/api/privacy','/api/contacts/import','/api/contacts/sync','/api/connect','/api/disconnect','/api/pause','/api/publish']);
    const postCommand=/^\/api\/posts\/[a-f0-9-]{36}\/(toggle|archive)$/i.test(path);
    if(request.method!=='POST'||(!commands.has(path)&&!postCommand))return json({error:'Not found'},404);
    const rateKey=postCommand?'post-actions':path;
    if(!this.ledger.rate('command:'+rateKey,path==='/api/publish'?2:60,path==='/api/publish'?60000:900000))return json({error:'انتظر قليلًا قبل المحاولة مجددًا.'},429);
    if(path==='/api/pause'){
      this.ledger.pauseAll();return json({ok:true});
    }
    this.ledger.putDoc('activeUntil',Date.now()+300000);await this.ensureAlarm();
    try{
      const port=await this.ensureStarted();
      const forwarded=new Request(`http://localhost${url.pathname}${url.search}`,request);forwarded.headers.set('X-Forwarded-Proto','https');forwarded.headers.set('X-Forwarded-For',request.headers.get('CF-Connecting-IP')||'127.0.0.1');
      return await port.fetch(forwarded);
    }catch(error){console.error('Status runtime request failed',error?.name);return json({error:'الخدمة بتبدأ أو الاتصال متعذر. انتظر دقيقة ثم أعد المحاولة، وراجع سجل النشر قبل إعادة النشر اليدوي.'},503);}
  }
  async recoverScheduling(expectedVersion){
    if(expectedVersion!==this.env.RUNTIME_VERSION)throw new Error('Version changed');
    if(!await this.isEnabled())throw new Error('Account disabled');
    const values=await this.vault.get('creds',['main']);
    const creds=values.main?JSON.parse(values.main):null;
    if(!(creds?.registered||creds?.me?.id))return{recovered:false,reason:'Relink required'};
    this.ledger.putDoc('linked',true);
    await this.ensureAlarm();
    await this.ensureStarted();
    return{recovered:true};
  }
  async repairStaleRuntime(expectedVersion){
    if(expectedVersion!==this.env.RUNTIME_VERSION)throw new Error('Version changed');
    if(!this.ledger.staleSending())return{restarted:false};
    if(this.ctx.container?.running)await this.ctx.container.destroy();
    this.ledger.recover('repair-'+crypto.randomUUID());
    await this.ensureAlarm();await this.ensureStarted();return{restarted:true};
  }
  async alarm(){
    if(!await this.isEnabled()){if(this.ctx.container?.running)await this.ctx.container.destroy();return;}
    if(this.ctx.container?.running&&(this.ledger.doc('view')?.restartRequired||this.ledger.staleSending()))await this.ctx.container.destroy();
    const active=this.ledger.doc('linked')||(this.ledger.doc('activeUntil')||0)>Date.now();
    if(!active){if(this.ctx.container?.running)await this.ctx.container.destroy();return;}
    // Set the next alarm first. A failed startup must not permanently stop recovery.
    await this.ctx.storage.setAlarm(Date.now()+60000);
    try{const port=await this.ensureStarted();await port.fetch('http://localhost/__tick',{method:'POST',headers:{'X-State-Epoch':this.ledger.doc('epoch')},signal:AbortSignal.timeout(20000)});}catch{}
  }
}
export class StateGateway extends WorkerEntrypoint {
  async fetch(request){
    const epoch=request.headers.get('X-State-Epoch');
    if(epoch!==this.ctx.props.epoch)return json({error:'Invalid runtime'},403);
    if(new URL(request.url).pathname==='/bundle'&&request.method==='GET')return json(bundle);
    const id=this.env.STATUS_ACCOUNT.idFromString(this.ctx.props.objectId);
    return this.env.STATUS_ACCOUNT.get(id).internal(request,epoch);
  }
}
export default {fetch(request,env){return handleRequest(request,env,assets);}};
