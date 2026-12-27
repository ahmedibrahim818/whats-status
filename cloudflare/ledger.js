import {validatePrivacy,resolveAudience,previewAudience,phonePrivacyPolicy,phonePrivacyMessage} from './privacy.js';
// Shared persistence logic. The production adapter is Durable Object SQLite.
export class Ledger {
  constructor(sql, transaction) {
    this.sql = sql; this.transaction = transaction;
    sql.exec(`CREATE TABLE IF NOT EXISTS documents (key TEXT PRIMARY KEY,value TEXT NOT NULL)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS contacts (jid TEXT PRIMARY KEY,name TEXT NOT NULL)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY,expires INTEGER NOT NULL)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY,slot TEXT UNIQUE NOT NULL,scheduled TEXT NOT NULL,started TEXT NOT NULL,state TEXT NOT NULL,detail TEXT NOT NULL,message_id TEXT)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS auth (type TEXT NOT NULL,id TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(type,id))`);
    sql.exec(`CREATE TABLE IF NOT EXISTS images (name TEXT PRIMARY KEY,size INTEGER NOT NULL)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS image_chunks (name TEXT NOT NULL,seq INTEGER NOT NULL,data BLOB NOT NULL,PRIMARY KEY(name,seq))`);
    const columns=sql.exec('PRAGMA table_info(contacts)').toArray().map(c=>c.name);
    for(const[name,type]of [['saved','INTEGER NOT NULL DEFAULT 0'],['pn','TEXT'],['lid','TEXT']])if(!columns.includes(name))sql.exec(`ALTER TABLE contacts ADD COLUMN ${name} ${type}`);
    const previous = this.doc('config');
    if (!previous) this.putDoc('config', { id: crypto.randomUUID(), schemaVersion: 2, revision: 0, enabled: false,
      audience: [], audienceRevision: 0, audienceUpdatedAt: new Date().toISOString(), posts: [], timezone: 'Africa/Cairo', updatedAt: new Date().toISOString() });
    else if (previous.schemaVersion !== 2) this.transaction(()=>{
      // Retain the original ID and timestamp so existing occurrence claims still suppress duplicates.
      this.putDoc('config:v1-backup', previous);
      const posts = previous.image ? [{ id: previous.id, title: 'الصورة الأولى', image: previous.image,
        caption: previous.caption || '', times: previous.times || [], enabled: !!previous.enabled,
        revision: 1, archived: false, updatedAt: previous.updatedAt }] : [];
      this.putDoc('config', { id: previous.id, schemaVersion: 2, revision: (previous.revision || 0) + 1,
        audience: previous.audience || [], audienceRevision: 0, audienceUpdatedAt: previous.updatedAt,
        posts, enabled: posts.some(p=>p.enabled), timezone: 'Africa/Cairo', updatedAt: previous.updatedAt });
    });
    const current=this.doc('config');
    if(!current.privacy)this.putDoc('config',{...current,privacy:{mode:current.audience.length?'only':'contacts',selected:current.audience,confirmed:!!current.audience.length,source:'legacy'}});
  }
  rows(query,...args) { return this.sql.exec(query,...args).toArray(); }
  doc(key) { const row=this.rows('SELECT value FROM documents WHERE key=?',key)[0];return row?JSON.parse(row.value):null; }
  putDoc(key,value) { this.sql.exec('INSERT INTO documents(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',key,JSON.stringify(value)); }
  config() {
    const config=this.doc('config');if(!config.followPhonePrivacy)return config;
    let privacy,reason=null,audience=[];
    try{privacy=phonePrivacyPolicy(this.doc('phonePrivacy'),{completeContacts:!!this.doc('contactsImportedAt')||config.allowSyncedPhoneContacts===true});audience=resolveAudience(privacy,this.contacts()).recipients;if(!audience.length)throw new Error('EMPTY_AUDIENCE');}
    catch(error){reason=phonePrivacyMessage(error.message);privacy={mode:'contacts',selected:[],source:'phone',confirmed:false};}
    return{...config,audience,privacy,phonePrivacyInfo:{ready:!reason,reason,lastCheckedAt:this.doc('phonePrivacyCheckedAt'),receivedAt:this.doc('phonePrivacyReceivedAt'),verification:this.doc('phonebookVerification'),usingSyncedContacts:config.allowSyncedPhoneContacts===true,completenessVerified:!!this.doc('contactsImportedAt')}};
  }
  enableSyncedScheduling(revision){return this.transaction(()=>{
    const config=this.config();if(config.audienceRevision!==revision)throw new Error('CONFLICT');
    const privacy=phonePrivacyPolicy(this.doc('phonePrivacy'),{completeContacts:true});
    const audience=resolveAudience(privacy,this.contacts()).recipients;if(!audience.length)throw new Error('EMPTY_AUDIENCE');
    const now=new Date().toISOString();
    const posts=config.posts.map(p=>p.archived||!p.image||config.posts.some(g=>!g.archived&&g.randomPostIds?.includes(p.id))?p:{...p,enabled:true,revision:p.revision+1,updatedAt:now});
    this.writeConfig({...config,followPhonePrivacy:true,allowSyncedPhoneContacts:true,privacy,audience,posts,audienceRevision:config.audienceRevision+1,audienceUpdatedAt:now,updatedAt:now});return this.config();
  });}
  trialConfig(){
    const config=this.config();if(!config.followPhonePrivacy)throw new Error('PHONE_PRIVACY_REQUIRED');
    const privacy=phonePrivacyPolicy(this.doc('phonePrivacy'),{completeContacts:true});
    const audience=resolveAudience(privacy,this.contacts()).recipients;if(!audience.length)throw new Error('EMPTY_AUDIENCE');
    return{...config,privacy,audience,trialSyncedAudience:true,phonePrivacyInfo:{...config.phonePrivacyInfo,ready:true,reason:null}};
  }
  followPhonePrivacy(revision){
    const config=this.config();if(config.audienceRevision!==revision)throw new Error('CONFLICT');
    return this.writeConfig({...config,followPhonePrivacy:true,audience:[],privacy:{mode:'contacts',selected:[],confirmed:false,source:'phone'},audienceRevision:config.audienceRevision+1,audienceUpdatedAt:new Date().toISOString()});
  }
  setPhonePrivacy(value){
    const changed=JSON.stringify(this.doc('phonePrivacy'))!==JSON.stringify(value);this.putDoc('phonePrivacy',value);this.putDoc('phonePrivacyReceivedAt',Date.now());
    const config=this.doc('config');if(changed&&config.followPhonePrivacy)this.writeConfig({...config,audienceRevision:config.audienceRevision+1,audienceUpdatedAt:new Date().toISOString()});return true;
  }
  writeConfig(value) {
    const current=this.config();
    const next={...value,id:current.id,schemaVersion:2,revision:current.revision+1,
      enabled:value.posts.some(p=>p.enabled&&!p.archived)};
    this.putDoc('config',next);return next;
  }
  save(value,expectedRevision) {
    return this.transaction(()=>{
      const current=this.config();
      if(value.schemaVersion!==2||'image' in value||'times' in value)throw new Error('UPGRADE_REQUIRED');
      if(expectedRevision!==undefined&&current.revision!==expectedRevision)throw new Error('CONFLICT');
      return this.writeConfig(value);
    });
  }
  saveAudience(audience,expectedRevision) {
    return this.transaction(()=>{
      const config=this.config();
      if(config.audienceRevision!==expectedRevision)throw new Error('CONFLICT');
      if(!Array.isArray(audience)||!audience.length)throw new Error('EMPTY_AUDIENCE');
      return this.writeConfig({...config,audience,privacy:{mode:'only',selected:audience,confirmed:true,source:'legacy'},audienceRevision:config.audienceRevision+1,
        audienceUpdatedAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
    });
  }
  upsertPost(value,expectedRevision) {
    return this.transaction(()=>{
      const config=this.config(),current=config.posts.find(p=>p.id===value.id);
      if(current?.archived)throw new Error('NOT_FOUND');
      if((current?.revision||0)!==expectedRevision)throw new Error('CONFLICT');
      if(!current&&config.posts.length>=50)throw new Error('POST_LIMIT');
      if(value.enabled&&config.posts.some(p=>p.enabled&&!p.archived&&p.randomPostIds?.includes(value.id)))throw new Error('الصورة مستخدمة في مجموعة عشوائية مفعلة.');
      if(value.enabled&&!config.audience.length)throw new Error('EMPTY_AUDIENCE');
      if(!value.image||!this.rows('SELECT name FROM images WHERE name=?',value.image).length)throw new Error('MISSING_IMAGE');
      const pool=value.randomPostIds||[];
      if(pool.some(id=>id===value.id||!config.posts.some(p=>p.id===id&&!p.archived&&!p.enabled&&p.image&&!p.image.endsWith('.mp4')&&!p.randomPostIds?.length)))throw new Error('اختر صورًا محفوظة ومتوقفة وغير مؤرشفة للمجموعة.');
      const post={prayer:value.prayer??null,randomPostIds:pool,id:value.id,title:value.title,image:value.image,caption:value.caption,times:value.times,
        scheduleMode:value.scheduleMode??'daily',scheduleDate:value.scheduleMode==='once'||value.scheduleMode==='weekly'?value.scheduleDate:null,
        enabled:value.enabled,archived:false,revision:(current?.revision||0)+1,updatedAt:new Date().toISOString()};
      const posts=current?config.posts.map(p=>p.id===post.id?post:p):[...config.posts,post];
      this.writeConfig({...config,posts,updatedAt:new Date().toISOString()});return post;
    });
  }
  changePost(id,revision,operation,value) {
    return this.transaction(()=>{
      const config=this.config(),post=config.posts.find(p=>p.id===id);
      if(!post)throw new Error('NOT_FOUND');
      if(post.revision!==revision)throw new Error('CONFLICT');
      if(operation==='enabled'){
        if(typeof value!=='boolean'||post.archived)throw new Error('INVALID_OPERATION');
        if(value&&config.posts.some(p=>p.enabled&&!p.archived&&p.randomPostIds?.includes(id)))throw new Error('الصورة مستخدمة في مجموعة عشوائية مفعلة.');
        if(value&&!config.audience.length)throw new Error('EMPTY_AUDIENCE');
      }else if(operation!=='archived'||typeof value!=='boolean')throw new Error('INVALID_OPERATION');
      const next={...post,[operation]:value,revision:post.revision+1,updatedAt:new Date().toISOString()};
      if(operation==='archived')next.enabled=false;
      this.writeConfig({...config,posts:config.posts.map(p=>p.id===id?next:p),updatedAt:new Date().toISOString()});return next;
    });
  }
  pauseAll(clearAudience=false) {
    return this.transaction(()=>{
      const config=this.config(),now=new Date().toISOString();
      const posts=config.posts.map(p=>p.enabled?{...p,enabled:false,revision:p.revision+1,updatedAt:now}:p);
      return this.writeConfig({...config,posts,updatedAt:now,...(clearAudience?{
        allowSyncedPhoneContacts:false,audience:[],privacy:{mode:'contacts',selected:[],confirmed:false,source:'app'},audienceRevision:config.audienceRevision+1,audienceUpdatedAt:now}: {})});
    });
  }
  disableAccount() {const config=this.pauseAll(true);this.clearContacts();for(const key of ['phonePrivacy','phonePrivacyCheckedAt','phonePrivacyReceivedAt','contactsImportedAt','phonebookVerification'])this.putDoc(key,null);return config;}
  savePrivacy(input,revision){return this.transaction(()=>{
    if(this.config().followPhonePrivacy)throw new Error('PHONE_PRIVACY_LOCKED');
    const config=this.config();if(config.audienceRevision!==revision)throw new Error('CONFLICT');
    const privacy=validatePrivacy(input),result=resolveAudience(privacy,this.contacts());
    if(!result.recipients.length)throw new Error('EMPTY_AUDIENCE');
    return this.writeConfig({...config,privacy,audience:result.recipients,audienceRevision:config.audienceRevision+1,audienceUpdatedAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
  });}
  audiencePreview(){return previewAudience(this.config(),this.contacts());}
  contacts() { return this.rows('SELECT * FROM contacts ORDER BY name LIMIT 5000'); }
  addContacts(items) {return this.transaction(()=>{
    for(const c of items){
      const old=this.rows('SELECT * FROM contacts WHERE jid=?',c.jid)[0];
      const saved=c.saved===null||c.saved===undefined?(old?.saved||0):(c.saved?1:0);
      const name=typeof c.name==='string'&&c.name?c.name:(old?.name||c.jid);
      this.sql.exec('INSERT INTO contacts(jid,name,saved,pn,lid) VALUES(?,?,?,?,?) ON CONFLICT(jid) DO UPDATE SET name=excluded.name,saved=excluded.saved,pn=excluded.pn,lid=excluded.lid',c.jid,name,saved,c.pn||old?.pn||null,c.lid||old?.lid||null);
    }return true;
  });}
  approvePhonebook(items,revision,report){return this.transaction(()=>{
    const config=this.config();if(config.audienceRevision!==revision)throw new Error('CONFLICT');
    if(!Array.isArray(items)||!items.length||items.length>5000||items.some(c=>!/^\d{7,15}@s\.whatsapp\.net$/.test(c.jid)))throw new Error('INVALID_PHONEBOOK');
    this.sql.exec('UPDATE contacts SET saved=0');
    for(const c of items){
      const old=this.rows('SELECT * FROM contacts WHERE jid=? OR pn=?',c.jid,c.jid);
      for(const row of old)this.sql.exec('UPDATE contacts SET saved=1 WHERE jid=?',row.jid);
      const prior=old[0];this.sql.exec('INSERT INTO contacts(jid,name,saved,pn,lid) VALUES(?,?,?,?,?) ON CONFLICT(jid) DO UPDATE SET name=excluded.name,saved=1,pn=excluded.pn,lid=excluded.lid',c.jid,c.name||c.jid,1,c.jid,c.lid||prior?.lid||null);
    }
    this.putDoc('contactsImportedAt',Date.now());this.putDoc('phonebookVerification',{...report,verifiedAt:Date.now(),source:'mobile-picker'});
    let next=this.writeConfig({...config,audienceRevision:config.audienceRevision+1,audienceUpdatedAt:new Date().toISOString()});
    if(!next.followPhonePrivacy)next=this.followPhonePrivacy(next.audienceRevision);
    next=this.config();let activated=0;
    if(next.phonePrivacyInfo?.ready){
      const now=new Date().toISOString();const posts=next.posts.map(p=>{if(p.archived||!p.image||next.posts.some(g=>!g.archived&&g.randomPostIds?.includes(p.id)))return p;activated++;return{...p,enabled:true,revision:p.revision+1,updatedAt:now};});
      this.writeConfig({...next,posts,updatedAt:now});
    }
    return{ok:true,report:this.doc('phonebookVerification'),activated,ready:this.config().phonePrivacyInfo?.ready,reason:this.config().phonePrivacyInfo?.reason};
  });}
  clearContacts() { this.sql.exec('DELETE FROM contacts');return true; }
  claim(slot,scheduled,state='sending',detail='') {
    const id=crypto.randomUUID();this.sql.exec('INSERT OR IGNORE INTO runs(id,slot,scheduled,started,state,detail) VALUES(?,?,?,?,?,?)',id,slot,scheduled,new Date().toISOString(),state,detail);
    return this.rows('SELECT id FROM runs WHERE slot=?',slot)[0]?.id===id?id:null;
  }
  progress(id,detail,messageId=null){this.sql.exec("UPDATE runs SET detail=?,message_id=COALESCE(?,message_id) WHERE id=? AND state='sending'",detail,messageId,id);return true;}
  staleSending(now=Date.now()){return this.rows("SELECT id FROM runs WHERE state='sending' AND started<? LIMIT 1",new Date(now-240000).toISOString()).length>0;}
  finish(id,state,detail,messageId=null) {this.sql.exec('UPDATE runs SET state=?,detail=?,message_id=? WHERE id=?',state,detail,messageId,id);return true;}
  runs() {return this.rows('SELECT * FROM runs ORDER BY started DESC LIMIT 60');}
  recover(epoch) {
    if(this.doc('recoveredEpoch')!==epoch){
      this.sql.exec("UPDATE runs SET state='uncertain',detail=? WHERE state='sending'",'أعيد تشغيل الخدمة أثناء الإرسال؛ تحقق من الحالة قبل إعادة النشر.');
      this.putDoc('recoveredEpoch',epoch);
    }
    return true;
  }
  sessionGet(token){return this.rows('SELECT expires FROM sessions WHERE token=?',token)[0]||null;}
  sessionCreate(token,expires){this.sql.exec('DELETE FROM sessions WHERE expires<?',Date.now());this.sql.exec('INSERT INTO sessions(token,expires) VALUES(?,?)',token,expires);return true;}
  sessionDelete(token){this.sql.exec('DELETE FROM sessions WHERE token=?',token);return true;}
  rate(key,limit,windowMs){
    const now=Date.now();let record=this.doc('rate:'+key);
    if(!record||now-record.start>=windowMs)record={start:now,count:0};
    record.count++;this.putDoc('rate:'+key,record);
    this.sql.exec("DELETE FROM documents WHERE key LIKE 'rate:%' AND CAST(json_extract(value,'$.start') AS INTEGER)<?",now-86400000);
    return record.count<=limit;
  }
  authGet(type,ids){const result={};for(const id of ids){const row=this.rows('SELECT value FROM auth WHERE type=? AND id=?',type,id)[0];if(row)result[id]=row.value;}return result;}
  authSet(data){return this.transaction(()=>{for(const row of data){if(row.value===null)this.sql.exec('DELETE FROM auth WHERE type=? AND id=?',row.type,row.id);else this.sql.exec('INSERT INTO auth(type,id,value) VALUES(?,?,?) ON CONFLICT(type,id) DO UPDATE SET value=excluded.value',row.type,row.id,row.value);}return true;});}
  authList(type){return this.rows('SELECT id,value FROM auth WHERE type=?',type);}
  authListPage(type,cursor='',limit=250){limit=Math.min(250,Math.max(1,limit));const rows=this.rows('SELECT id,value FROM auth WHERE type=? AND id>? ORDER BY id LIMIT ?',type,cursor,limit);return{rows,next:rows.length===limit?rows.at(-1).id:null};}
  authClear(){this.sql.exec('DELETE FROM auth');this.putDoc('linked',false);return true;}
  putImage(name,bytes){
    return this.transaction(()=>{this.deleteImage(name);this.sql.exec('INSERT INTO images(name,size) VALUES(?,?)',name,bytes.byteLength);
      for(let start=0,seq=0;start<bytes.byteLength;start+=65536,seq++)this.sql.exec('INSERT INTO image_chunks(name,seq,data) VALUES(?,?,?)',name,seq,new Uint8Array(bytes.subarray(start,start+65536)).buffer);
      return true;});
  }
  getImage(name){const meta=this.rows('SELECT size FROM images WHERE name=?',name)[0];if(!meta)return null;const bytes=new Uint8Array(meta.size);let offset=0;
    for(const row of this.rows('SELECT data FROM image_chunks WHERE name=? ORDER BY seq',name)){const part=new Uint8Array(row.data);bytes.set(part,offset);offset+=part.length;}
    if(offset!==meta.size)throw new Error('Corrupt image');return bytes;
  }
  deleteImage(name){this.sql.exec('DELETE FROM image_chunks WHERE name=?',name);this.sql.exec('DELETE FROM images WHERE name=?',name);return true;}
  dispatch(method,args,epoch){
    const allowed=new Set(['config','save','contacts','addContacts','clearContacts','claim','finish','progress','runs','sessionGet','sessionCreate','sessionDelete','authGet','authSet','authList','authListPage','authClear','saveAudience','upsertPost','changePost','pauseAll','disableAccount','savePrivacy','audiencePreview','followPhonePrivacy','approvePhonebook','trialConfig','enableSyncedScheduling']);
    if(method==='recover')return this.recover(epoch);
    if(method==='view'){this.putDoc('view',{...args[0],recordedAt:Date.now()});if(args[0]?.state==='connected')this.putDoc('linked',true);return true;}
    if(method==='contactsMeta'){this.putDoc('contactsMeta',args[0]);return true;}
    if(method==='phonePrivacy')return this.setPhonePrivacy(args[0]);
    if(method==='phonePrivacyChecked'){this.putDoc('phonePrivacyCheckedAt',Date.now());return true;}
    if(method==='historySyncMeta'){this.putDoc('historySyncMeta',args[0]);return true;}
    if(method==='contactsImported'){this.putDoc('contactsImportedAt',Date.now());return true;}
    if(method==='linked'){this.putDoc('linked',!!args[0]);return true;}
    if(!allowed.has(method))throw new Error('UNKNOWN_METHOD');
    return this[method](...args);
  }
}
