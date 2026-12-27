import makeWASocket, { useSqliteAuthState, makeCacheableSignalKeyStore, DisconnectReason, proto, Browsers, generateMessageIDV2, jidNormalizedUser } from 'baileys';
import QRCode from 'qrcode';
import pino from 'pino';
import { join } from 'node:path';
import { normalizePhone } from './scheduler.js';
import {resolveAudience} from '../cloudflare/privacy.js';
import { remoteAuth } from './remote-auth.js';

export class WhatsApp {
  constructor(store, directory, demo = false, socketFactory = makeWASocket) {
    this.socketFactory = socketFactory;
    this.store = store; this.directory = directory; this.demo = demo;
    this.view = { state: demo ? 'demo' : 'disconnected', qr: null, pairingCode: null, phone: null, error: null };
    this.logger = pino({ level: 'silent' });
  }
  connected() { return this.demo || this.view.state === 'connected'; }
  async init() {
    if (this.demo) return;
    this.auth = this.store.remote ? await remoteAuth(this.store.bridge) : await useSqliteAuthState({ dbPath: join(this.directory, 'whatsapp-session.db'), driver: 'node:sqlite' });
    if (this.auth.state.creds.registered || this.auth.state.creds.me?.id) await this.connect();
  }
  async connect(phone = null) {
    if (this.demo) return;
    if (this.sock) {
      if (phone && !this.auth.state.creds.registered) this.pendingPhone = phone;
      if (phone && this.view.qr && !this.auth.state.creds.registered) await this.pair(phone);
      if (this.sock.getStatus?.()==='closed') void this.sock.connect().catch(()=>{this.view.error='تعذر إعادة الاتصال؛ أوقف الربط ثم أعد المحاولة.';});
      return;
    }
    this.pendingPhone = phone;
    this.view.state = 'connecting'; this.view.error = null;
    const sock = this.socketFactory({
      auth: { creds: this.auth.state.creds, keys: makeCacheableSignalKeyStore(this.auth.state.keys, this.logger) },
      shouldIgnoreJid: jid=>jid!=='status@broadcast'&&jid!=='s.whatsapp.net',
      emitOwnEvents:false,recentMessageCache:{maxMessages:4,ttlMs:300000},
      autoConnect: false, logger: this.logger, markOnlineOnConnect: false,
      browser: Browsers.macOS('Desktop'), syncFullHistory: false, shouldSyncHistoryMessage: ({syncType}) => ![proto.HistorySync.HistorySyncType.FULL,proto.HistorySync.HistorySyncType.RECENT].includes(syncType), defaultQueryTimeoutMs: 45000, connectTimeoutMs: 45000,
      getMessage: async () => undefined,
    });
    this.sock = sock;
    sock.ev.on('creds.update', () => { Promise.resolve(this.auth.saveCreds()).catch(() => { this.view.error = 'تعذر حفظ جلسة الربط.'; }); });
    this.contactWrites=Promise.resolve();
    const saveContacts=(items=[],fromHistory=false)=>{
      const normal=id=>id&&/^\d{7,20}@(s\.whatsapp\.net|lid)$/.test(jidNormalizedUser(id))?jidNormalizedUser(id):null;
      const filtered=items.map(c=>({jid:normal(c.id),name:c.name||c.notify||c.verifiedName||c.id,
        saved:fromHistory?null:(Object.prototype.hasOwnProperty.call(c,'name')?!!c.name:null),
        pn:normal(c.phoneNumber)||(String(c.id).endsWith('@s.whatsapp.net')?normal(c.id):null),
        lid:normal(c.lid)||(String(c.id).endsWith('@lid')?normal(c.id):null)})).filter(c=>c.jid);
      this.contactWrites=this.contactWrites.then(()=>this.store.addContacts(filtered)).catch(()=>{this.view.error='تعذر حفظ جهات الاتصال.';});
    };
    sock.ev.on('contacts.upsert',items=>saveContacts(items));sock.ev.on('contacts.update',items=>saveContacts(items));
    sock.ev.on('messaging-history.set',({contacts,lidPnMappings=[],progress,syncType})=>{
      saveContacts(contacts,true);
      const aliases=lidPnMappings.filter(x=>x.pn&&x.lid).map(x=>({id:x.pn,phoneNumber:x.pn,lid:x.lid}));saveContacts(aliases,true);
      if(this.store.remote)this.contactWrites=this.contactWrites.then(()=>this.store.bridge.call('historySyncMeta',{progress:progress??null,syncType:syncType??null,receivedAt:Date.now()}));
      this.contactWrites.catch(()=>{this.view.error='تعذر حفظ بيانات المزامنة.';});
    });
    sock.ev.on('settings.update',event=>{if(event.setting==='statusPrivacy'&&this.store.remote){this.privacyWrites=(this.privacyWrites||Promise.resolve()).then(()=>this.store.bridge.call('phonePrivacy',event.value));this.privacyWrites.catch(()=>{});}});
    sock.ev.on('connection.update', update => { this.update(update, sock).catch(() => { this.view.error = 'تعذر إكمال الربط؛ أعد المحاولة.'; }); });
    // connect() resolves only after login. Pairing must not block HTTP startup or the button response.
    void sock.connect().catch(()=>{
      if(sock===this.sock && this.view.state!=='logged_out'){this.view.state='reconnecting';this.view.error='تعذر الاتصال بواتساب؛ سنحاول الاتصال مجددًا.';}
    });
  }
  async update({ connection, qr, lastDisconnect, passkeyRequired }, sock) {
    if (sock !== this.sock) return;
    if (qr) {
      this.view.state = 'awaiting_link';
      this.view.qr = await QRCode.toDataURL(qr, { width: 300, margin: 2 });
      if (this.pendingPhone && !this.view.pairingCode) await this.pair(this.pendingPhone);
    }
    if (passkeyRequired) this.view.error = 'واتساب يطلب تأكيد Passkey غير مدعوم هنا؛ أوقف الربط وجرب QR.';
    if (connection === 'open') {
      this.view = { state: 'connected', qr: null, pairingCode: null, phone: jidNormalizedUser(sock.user.id).split('@')[0], error: null };
      this.pendingPhone = null;
      void this.syncContacts().catch(()=>{});
    }
    if (connection === 'close') {
      this.view.qr = null; this.view.pairingCode = null;
      const code = lastDisconnect?.error?.output?.statusCode;
      this.view.state = code === DisconnectReason.loggedOut ? 'logged_out' : 'reconnecting';
      if (code === DisconnectReason.loggedOut) {
        this.view.error = 'فُصل الحساب؛ اضغط إيقاف الربط ثم اربطه من جديد.';
        if(this.store.remote) await this.store.bridge.call('linked',false);
      }
    }
  }
  async pair(phone) {
    if (this.pairing) return;
    this.pairing = true;
    try { this.view.pairingCode = await this.sock.requestPairingCode(normalizePhone(phone)); this.pendingPhone = null; }
    finally { this.pairing = false; }
  }
  async disconnect() {
    if (this.demo) return;
    const sock = this.sock;
    this.sock = null;
    if (sock) {
      try { if (this.auth.state.creds.registered) await sock.logout(); }
      catch { /* Local unlink still proceeds; revoke this device from the phone if offline. */ }
      finally { await sock.destroy(); }
    }
    await this.auth.close();
    // Remove the local session and contacts only; retain schedules but pause publishing.
    const { rmSync } = await import('node:fs');
    if (this.store.remote) await this.store.bridge.call('authClear');
    else for (const suffix of ['', '-wal', '-shm']) rmSync(join(this.directory, 'whatsapp-session.db' + suffix), { force: true });
    await this.store.disableAccount();
    this.view = { state: 'disconnected', qr: null, pairingCode: null, phone: null, error: null };
    this.pendingPhone = null;
    await this.init();
  }
  async syncContacts(){
    if(this.demo)return;
    if(!this.connected())throw new Error('اربط واتساب أولًا.');
    if(this.syncingContacts)return this.syncingContacts;
    this.syncingContacts=(async()=>{
    try{
      await this.sock.resyncAppState(['regular_high','regular_low','regular','critical_block','critical_unblock_low'],false);
      await this.contactWrites;await this.privacyWrites;
      if(this.store.remote)await this.store.bridge.call('phonePrivacyChecked');
      const contacts=await this.store.contacts();
      if(this.store.remote)await this.store.bridge.call('contactsMeta',{syncedAt:Date.now(),savedCount:contacts.filter(c=>c.saved).length,mayBePartial:true});
    }finally{this.syncingContacts=null;}
    })();return this.syncingContacts;
  }
  async verifyPhonebook(contacts){
    if(!this.connected()||this.demo)throw new Error('اربط واتساب أولًا لإجراء المطابقة.');
    await this.syncContacts();
    const before=await this.store.settings(),existing=await this.store.contacts(),verified=[];
    for(let i=0;i<contacts.length;i+=50){
      const chunk=contacts.slice(i,i+50),results=await this.sock.onWhatsApp(...chunk.map(c=>c.jid));
      if(!Array.isArray(results))throw new Error('تعذر التحقق من أرقام واتساب؛ لم تُعتمد القائمة.');
      for(const c of chunk){const found=results.find(r=>jidNormalizedUser(r.jid||'')===c.jid);if(found?.exists)verified.push({...c,lid:found.lid&&jidNormalizedUser(found.lid)});}
    }
    const me=this.auth?.state?.creds?.me||{},own=new Set([me.id,this.sock.user?.id].filter(Boolean).map(jidNormalizedUser));
    const pns=new Set(verified.filter(c=>!own.has(c.jid)).map(c=>c.jid));
    const old=new Set(existing.filter(c=>c.saved).map(c=>c.pn||c.jid).filter(j=>j.endsWith('@s.whatsapp.net')&&!own.has(j)));
    const report={mobileNumberCount:contacts.length,whatsappNumberCount:pns.size,notOnWhatsApp:contacts.length-verified.length,missingBefore:[...pns].filter(j=>!old.has(j)).length,extraBefore:[...old].filter(j=>!pns.has(j)).length};
    return this.store.approvePhonebook(verified,before.audienceRevision,report);
  }
  async preparePublication(config){
    if(this.store.remote&&!await this.store.canPublish())throw new Error('الحساب موقوف؛ لم تُنشر الحالة.');
    if(!this.connected())throw new Error('واتساب غير متصل.');
    await this.contactWrites;
    if((await this.store.settings()).followPhonePrivacy)await this.syncContacts();
    const latest=config.trialSyncedAudience?await this.store.trialConfig():await this.store.settings(),post=latest.posts.find(p=>p.id===config.id&&!p.archived);
    if(latest.followPhonePrivacy&&!latest.phonePrivacyInfo?.ready)throw new Error(latest.phonePrivacyInfo?.reason||'تعذر التحقق من خصوصية واتساب.');
    if(!post||post.revision!==config.revision||latest.audienceRevision!==config.audienceRevision)throw new Error('تغيرت إعدادات الصورة أو الخصوصية؛ راجعها قبل النشر.');
    let blocked=[];
    if(!this.demo){try{blocked=(await this.sock.fetchBlocklist()).filter(Boolean).map(jidNormalizedUser);}catch{throw new Error('تعذر التحقق من قائمة الحظر؛ لم تُنشر الحالة.');}}
    let contacts=await this.store.contacts();
    if(!this.demo){
      const mapping=this.sock.signalRepository?.lidMapping,expanded=[],unknown=[];
      for(const jid of blocked){
        expanded.push(jid);
        if(jid.endsWith('@lid')){
          const pn=await mapping?.getPNForLID(jid);
          if(pn)expanded.push(jidNormalizedUser(pn));
          else if(!contacts.some(c=>(c.jid===jid||c.lid===jid)&&(c.pn||c.jid?.endsWith('@s.whatsapp.net'))))unknown.push(jid);
        }
      }
      if(unknown.length){
        // Resolve candidate phone identities in the forward direction. Unknown candidates
        // are excluded, never assumed to be outside the blocklist.
        const candidates=resolveAudience(latest.privacy,contacts,expanded).recipients.filter(j=>j.endsWith('@s.whatsapp.net'));
        const unresolved=candidates.filter(pn=>!contacts.some(c=>(c.jid===pn||c.pn===pn)&&c.lid));
        const pairs=[];
        for(let i=0;i<unresolved.length;i+=100){
          try{pairs.push(...(await mapping?.getLIDsForPNs?.(unresolved.slice(i,i+100))||[]));}catch{/* Exclude identities that could not be verified. */}
        }
        const valid=pairs.filter(p=>/^\d{7,20}@s\.whatsapp\.net$/.test(p.pn)&&/^\d{7,20}@lid$/.test(p.lid));
        if(valid.length)await this.store.addContacts(valid.map(p=>({jid:p.pn,pn:p.pn,lid:p.lid,saved:null})));
        contacts=await this.store.contacts();
        for(const pn of unresolved)if(!valid.some(p=>p.pn===pn))expanded.push(pn);
      }
      blocked=expanded;
    }
    const me=this.auth?.state?.creds?.me||{},self=[me.id,me.lid,this.sock?.user?.id].filter(Boolean).map(jidNormalizedUser);
    let recipients;
    try{recipients=resolveAudience(latest.privacy,contacts,blocked,self).recipients;}catch{throw new Error('احفظ خصوصية الحالة بعد مزامنة جهات اتصالك أولًا.');}
    if(!recipients.length)throw new Error('لا توجد جهات اتصال متاحة حسب اختيار الخصوصية؛ لم تُنشر الحالة.');
    const ownLid=me.lid&&jidNormalizedUser(me.lid);
    if(ownLid?.endsWith('@lid')){
      const pns=recipients.filter(j=>j.endsWith('@s.whatsapp.net')),pairs=[];
      const mapping=this.sock.signalRepository?.lidMapping;
      for(let i=0;i<pns.length;i+=100)pairs.push(...(await mapping?.getLIDsForPNs?.(pns.slice(i,i+100))||[]));
      const aliases=new Map(pairs.filter(p=>/^\d{7,20}@lid$/.test(p.lid)).map(p=>[jidNormalizedUser(p.pn),jidNormalizedUser(p.lid)]));
      for(const contact of contacts)if(contact.lid){if(contact.pn)aliases.set(contact.pn,contact.lid);if(contact.jid.endsWith('@s.whatsapp.net'))aliases.set(contact.jid,contact.lid);}
      const mapped=recipients.map(j=>j.endsWith('@lid')?j:aliases.get(j));
      if(mapped.some(j=>!j||!/^\d{7,20}@lid$/.test(j)))throw new Error('تعذر توحيد هوية بعض جهات الجمهور؛ لم يتم الإرسال.');
      recipients=[...new Set(mapped)];
      return{...config,audience:recipients,statusOwn:ownLid};
    }
    return{...config,audience:recipients,statusOwn:me.id&&jidNormalizedUser(me.id)};
  }
  async publish(config,{runId}={}) {
    if (!this.connected()) throw new Error('Disconnected');
    if (this.demo) return { id: 'demo-' + Date.now(), demo: true };
    const sock=this.sock,own=jidNormalizedUser(config.statusOwn||this.auth?.state?.creds?.me?.lid||sock.user?.id||this.auth?.state?.creds?.me?.id||'');
    if(!/^\d{7,20}@(s\.whatsapp\.net|lid)$/.test(own))throw new Error('Missing own device identity');
    if(config.audience.some(j=>j.split('@')[1]!==own.split('@')[1]))throw new Error('Mixed status recipient addressing');
    if(!sock.ws?.on||!sock.ws?.off)throw new Error('WhatsApp acknowledgement tracking unavailable');
    const messageId=generateMessageIDV2(own);
    let ackResult,resolveAck,timer,totalTimer;
    const progress=async text=>{if(runId&&this.store.progress)await this.store.progress(runId,text,messageId);};
    const ackPromise=new Promise(resolve=>{resolveAck=resolve;});
    const onAck=node=>{
      if(node.attrs?.id!==messageId||node.attrs?.from!=='status@broadcast')return;
      ackResult={ok:!node.attrs.error,code:String(node.attrs.error||'').replace(/[^0-9]/g,'').slice(0,5)};resolveAck(ackResult);
    };
    sock.ws.on('CB:ack,class:message',onAck);
    try{
      const transmission=(async()=>{
      await progress('قراءة الوسائط المحفوظة.');
      const image=typeof this.store.getImage==='function'?Buffer.from(await this.store.getImage(config.image)):{url:join(this.directory,'images',config.image)};
      await progress(`تجهيز وإرسال الحالة إلى ${config.audience.length} جهة؛ انتظار رد واتساب.`);
      if(this.sock!==sock)throw new Error('Stale connection');
      const message=await sock.sendMessage('status@broadcast',{
        ...(config.image.endsWith('.mp4')?{video:image,mimetype:'video/mp4'}:{image}),caption:config.caption,
      },{messageId,broadcast:true,statusJidList:[...new Set([...config.audience,own])],mediaUploadTimeoutMs:45000});
      if(this.sock!==sock)throw new Error('Stale connection');
      if(!message?.key?.id||message.key.id!==messageId)throw new Error('No matching message ID');
      await progress('انتهى نقل الطلب؛ في انتظار تأكيد استلام واتساب.');
      const ack=ackResult||await Promise.race([ackPromise,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),45000);})]);
      if(!ack)throw new Error('WA_ACK_TIMEOUT');
      if(!ack.ok){const error=new Error('WA_REJECTED');error.code='WA_REJECTED';error.waCode=ack.code;throw error;}
      return{id:messageId,demo:false,acknowledged:true};
      })();
      const timeout=this.sendTimeoutMs||180000;
      return await Promise.race([transmission,new Promise((resolve,reject)=>{totalTimer=setTimeout(()=>{
        this.sock=null;this.view={...this.view,state:'reconnecting',restartRequired:true,error:'انتهت مهلة الإرسال؛ النتيجة غير مؤكدة. لا تعِد النشر قبل مراجعة واتساب.'};
        void Promise.resolve().then(()=>sock.destroy?.()).catch(()=>{});
        if(ackResult?.ok){resolve({id:messageId,demo:false,acknowledged:true});return;}
        if(ackResult){const error=new Error('WA_REJECTED');error.code='WA_REJECTED';error.waCode=ackResult.code;reject(error);return;}
        const error=new Error('WA_SEND_TIMEOUT');error.code='WA_SEND_TIMEOUT';reject(error);
      },timeout);})]);
    }finally{clearTimeout(totalTimer);clearTimeout(timer);sock.ws.off('CB:ack,class:message',onAck);}
  }

  async close() { if (this.sock) await this.sock.destroy(); await this.auth?.close(); }
}
