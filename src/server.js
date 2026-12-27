import express from 'express';
import{parseContactsFile,normalizePickedContacts}from'./contacts.js';
import multer from 'multer';
import sharp from 'sharp';
import {normalizeVideo,VIDEO_MAX_INPUT,MEDIA_MAX_OUTPUT} from './video.js';
import {mediaResponse} from '../cloudflare/media.js';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { randomBytes, createHash, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { Scheduler, validatePost, normalizeAudience, normalizePhone } from './scheduler.js';
import { WhatsApp } from './whatsapp.js';
import {validatePrivacy,savedContacts} from '../cloudflare/privacy.js';
import { RemoteStore } from './remote-store.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const hash = token => createHash('sha256').update(token).digest('hex');
export async function createApp({ directory = resolve('data'), password = process.env.ADMIN_PASSWORD,
  production = process.env.NODE_ENV === 'production', origin = process.env.PUBLIC_ORIGIN,
  demo = process.env.DEMO_MODE === 'true', connector: suppliedConnector, store: suppliedStore } = {}) {
  if (!password || password.length < 16 || password.length > 256) throw new Error('Set ADMIN_PASSWORD to at least 16 characters in .env');
  if (production && (!origin || !origin.startsWith('https://'))) throw new Error('PUBLIC_ORIGIN must be an https:// URL in production');
  if (origin) origin = new URL(origin).origin;
  process.umask(0o077);
  mkdirSync(join(directory, 'images'), { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  const store = suppliedStore || (process.env.STATE_EPOCH ? new RemoteStore() : new Store(join(directory, 'scheduler.db')));
  await store.init?.();
  const connector = suppliedConnector || new WhatsApp(store, directory, demo);
  await connector.init?.();
  const scheduler = new Scheduler(store, connector);
  const app = express();
  app.disable('x-powered-by');
  if (production) app.set('trust proxy', 1);
  app.use(helmet({ contentSecurityPolicy: { directives: { imgSrc: ["'self'", 'data:', 'blob:'], mediaSrc: ["'self'",'blob:'], upgradeInsecureRequests: production ? [] : null } } }));
  app.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.get('/healthz', (req, res) => res.json({ ok: true }));
  app.use('/api', (req, res, next) => {
    if (!['GET', 'HEAD'].includes(req.method)) {
      const expected = origin || `${req.protocol}://${req.get('host')}`;
      if (req.get('X-Requested-With') !== 'StatusApp' || (req.get('origin') && req.get('origin') !== expected))
        return res.status(403).json({ error: 'طلب غير مسموح؛ افتح الموقع من عنوانه الصحيح.' });
    }
    next();
  });
  app.use(express.json({ limit: '256kb' }));
  const salt = randomBytes(16), passwordHash = scryptSync(password, salt, 32);
  app.post('/api/login', rateLimit({ windowMs: 15 * 60000, limit: 15, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: 'محاولات كثيرة؛ جرّب بعد 15 دقيقة.' } }), async (req, res) => {
    const given = typeof req.body.password === 'string' && req.body.password.length <= 256 ? req.body.password : '';
    if (!timingSafeEqual(scryptSync(given, salt, 32), passwordHash)) return res.status(401).json({ error: 'كلمة المرور غير صحيحة.' });
    const token = randomBytes(32).toString('hex');
    await store.sessionCreate(hash(token), Date.now() + 12 * 3600000);
    res.cookie('status_session', token, { httpOnly: true, sameSite: 'strict', secure: production, maxAge: 12 * 3600000, path: '/' });
    res.json({ ok: true });
  });
  app.use('/api', async (req, res, next) => {
    const token = /(?:^|;\s*)status_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
    const row = token && await store.sessionGet(hash(token));
    if (!row || row.expires < Date.now()) return res.status(401).json({ error: 'سجّل الدخول أولًا.' });
    req.sessionToken = token;
    next();
  });
  app.post('/api/logout', async (req, res) => {
    await store.sessionDelete(hash(req.sessionToken));
    res.clearCookie('status_session', { path: '/', httpOnly: true, sameSite: 'strict', secure: production });
    res.json({ ok: true });
  });
  app.get('/api/state', async (req, res) => res.json({ config: await store.settings(), connection: connector.view,
    privacyPreview: store.remote ? await store.bridge.call('audiencePreview') : store.audiencePreview(), contacts: savedContacts(await store.contacts()), runs: await store.runs(), demo, serverTime: new Date().toISOString() }));
  app.post('/api/config',(req,res)=>res.status(409).json({error:'تم تحديث النظام لصور متعددة؛ حدّث الصفحة وأعد المحاولة.'}));
  const contactUpload=multer({storage:multer.memoryStorage(),limits:{fileSize:2*1024*1024,files:1,fields:0}});
  app.post('/api/contacts/import',contactUpload.single('contacts'),async(req,res)=>{
    if(!req.file)return res.status(400).json({error:'اختر ملف جهات اتصال VCF.'});
    let contacts;try{contacts=parseContactsFile(req.file.buffer);}catch(error){return res.status(400).json({error:error.message});}
    await store.addContacts(contacts);if(store.remote)await store.bridge.call('contactsImported');res.json({ok:true,count:contacts.length});
  });
  app.post('/api/privacy',async(req,res)=>{
    if(req.body.followPhonePrivacy===true){if(!Number.isInteger(req.body.revision))return res.status(400).json({error:'حدّث الصفحة أولًا.'});await store.followPhonePrivacy(req.body.revision);res.json({ok:true});return;}
    let policy;try{policy=validatePrivacy(req.body.privacy);}catch{return res.status(400).json({error:'اختيار الخصوصية أو جهات الاتصال غير صحيح.'});}
    if(!Number.isInteger(req.body.revision))return res.status(400).json({error:'حدّث الصفحة قبل حفظ الخصوصية.'});
    await store.savePrivacy(policy,req.body.revision);res.json({ok:true});
  });
  app.post('/api/contacts/verify-phone',async(req,res)=>{
    if(req.body?.confirmedComplete!==true)return res.status(400).json({error:'أكد اختيار دفتر الموبايل كاملًا أولًا.'});
    try{const contacts=normalizePickedContacts(req.body.contacts);res.json(await connector.verifyPhonebook(contacts));}
    catch(error){res.status(409).json({error:error.message==='CONFLICT'?'تغير إعداد واتساب أثناء المطابقة؛ حدّث الصفحة وكرر المطابقة.':error.message});}
  });
  app.post('/api/contacts/sync',async(req,res)=>{await connector.syncContacts();res.json({ok:true});});
  app.post('/api/audience',async(req,res)=>{
    let audience;try{audience=normalizeAudience(req.body.audience);}catch(e){return res.status(400).json({error:e.message});}
    if(!Number.isInteger(req.body.revision))return res.status(400).json({error:'حدّث الصفحة قبل حفظ الجمهور.'});
    await store.saveAudience(audience,req.body.revision);res.json({ok:true});
  });
  app.get('/api/posts/:id/image',async(req,res)=>{
    const post=(await store.settings()).posts.find(p=>p.id===req.params.id);
    if(!post?.image)return res.sendStatus(404);
    const bytes=await store.getImage(post.image);if(!bytes)return res.sendStatus(404);
    const response=mediaResponse(new Uint8Array(bytes),post.image,req.get('Range'));res.status(response.status);response.headers.forEach((v,k)=>res.set(k,v));res.end(Buffer.from(await response.arrayBuffer()));
  });
  const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:VIDEO_MAX_INPUT,files:1,fields:1,fieldSize:16384}});
  let preparingVideo=false;
  app.post('/api/posts',upload.single('image'),async(req,res)=>{
    if(scheduler.busy)return res.status(409).json({error:'انتظر انتهاء الإرسال الجاري قبل تعديل الصورة.'});
    let body,value;try{body=JSON.parse(req.body.config);value=validatePost(body);}catch(e){return res.status(400).json({error:e.message||'بيانات غير صحيحة.'});}
    if(typeof body.id!=='string'||!/^[a-f0-9]{8}-[a-f0-9-]{27}$/i.test(body.id)||!Number.isInteger(body.revision)||body.revision<0)return res.status(400).json({error:'بيانات الصورة غير صحيحة؛ حدّث الصفحة.'});
    const config=await store.settings(),previous=config.posts.find(p=>p.id===body.id);
    if(previous?.archived)return res.status(404).json({error:'استرجع الصورة من الأرشيف قبل تعديلها.'});
    if(value.enabled&&!(store.remote?await store.bridge.call('audiencePreview'):store.audiencePreview()).ready)return res.status(400).json({error:'احفظ خصوصية الحالة واختر جمهورًا متاحًا قبل تفعيل الصورة.'});
    let filename=previous?.image;
    if(req.file){
      let normalized,extension='jpg';
      const video=req.file.mimetype==='video/mp4'||/\.mp4$/i.test(req.file.originalname);
      if(video){
        if(preparingVideo)return res.status(409).json({error:'جارٍ تجهيز فيديو آخر، حاول بعد انتهاء الرفع.'});
        preparingVideo=true;
        try{normalized=await normalizeVideo(req.file.buffer);extension='mp4';}catch(e){return res.status(400).json({error:e.message});}finally{preparingVideo=false;}
      }else try{
        if(req.file.buffer.length>MEDIA_MAX_OUTPUT)throw new Error();
        const image=sharp(req.file.buffer,{limitInputPixels:25000000,animated:false}),metadata=await image.metadata();
        if(!['jpeg','png','webp'].includes(metadata.format)||(metadata.pages||1)>1)throw new Error();
        normalized=await image.rotate().resize({width:1920,height:1920,fit:'inside',withoutEnlargement:true}).jpeg({quality:90}).toBuffer();
      }catch{return res.status(400).json({error:'اختر صورة ثابتة JPG أو PNG أو WebP صالحة، حتى 10 ميجابايت.'});}
      filename=randomBytes(16).toString('hex')+'.'+extension;await store.putImage(filename,normalized);
    }
    if(!filename)return res.status(400).json({error:'ارفع صورة أو فيديو أولًا.'});
    let post;
    try{
      if(scheduler.busy)throw new Error('CONFLICT');
      post=await store.upsertPost({...value,id:body.id,image:filename},body.revision);
    }catch(e){if(filename!==previous?.image)await store.deleteImage(filename);throw e;}
    if(previous?.image&&previous.image!==filename)await store.deleteImage(previous.image);
    res.json({ok:true,post});
  });
  app.post('/api/posts/:id/toggle',async(req,res)=>{
    if(typeof req.body.enabled!=='boolean'||!Number.isInteger(req.body.revision))return res.status(400).json({error:'بيانات غير صحيحة.'});
    const post=await store.changePost(req.params.id,req.body.revision,'enabled',req.body.enabled);res.json({ok:true,post});
  });
  app.post('/api/posts/:id/archive',async(req,res)=>{
    if(typeof req.body.archived!=='boolean'||!Number.isInteger(req.body.revision))return res.status(400).json({error:'بيانات غير صحيحة.'});
    const post=await store.changePost(req.params.id,req.body.revision,'archived',req.body.archived);res.json({ok:true,post});
  });
  app.post('/api/pause',async(req,res)=>{await store.pauseAll();res.json({ok:true});});
  const linkLimit = rateLimit({ windowMs: 15 * 60000, limit: 8, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: 'انتظر قليلًا قبل طلب كود ربط آخر.' } });
  app.post('/api/connect', linkLimit, async (req, res) => {
    let phone = null;
    try { if (req.body.phone) phone = normalizePhone(req.body.phone); }
    catch (e) { return res.status(400).json({ error: e.message }); }
    await connector.connect(phone); res.json({ ok: true });
  });
  app.post('/api/disconnect', async (req, res) => {
    if (scheduler.busy) return res.status(409).json({ error: 'انتظر انتهاء الإرسال أولًا.' });
    await connector.disconnect(); res.json({ ok: true });
  });
  app.post('/api/check-publication',async(req,res)=>{
    try{
      const config=await store.settings(),post=config.posts.find(p=>p.id===req.body?.postId&&!p.archived);
      if(!post?.image)return res.status(400).json({error:'اختر صورة محفوظة أولًا.'});
      const checked=await connector.preparePublication({...post,audienceRevision:config.audienceRevision,privacy:config.privacy,audience:config.audience});
      res.json({ok:true,count:checked.audience.length});
    }catch(error){res.status(409).json({error:error.message});}
  });
  app.post('/api/publish', rateLimit({ windowMs: 60000, limit: 2, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: 'انتظر دقيقة قبل إرسال جديد.' } }), async (req, res) => {
    try { await scheduler.manual(req.body?.postId,{trialSyncedAudience:req.body?.trialSyncedAudience===true}); res.json({ ok: true }); }
    catch (e) { res.status(409).json({ error: e.message }); }
  });
  app.use(express.static(join(root, 'public'), { etag: false, maxAge: 0 }));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const known={CONFLICT:[409,'تم تعديل الصورة أو الجمهور في صفحة أخرى؛ حدّث الصفحة قبل الحفظ.'],NOT_FOUND:[404,'الصورة غير موجودة.'],EMPTY_AUDIENCE:[400,'لا توجد جهات اتصال مطابقة. زامن جهات الاتصال واحفظ الخصوصية أولًا.'],POST_LIMIT:[400,'الحد الأقصى 50 صورة، بما فيها الأرشيف.'],MISSING_IMAGE:[400,'الصورة غير متاحة؛ ارفعها مجددًا.'],UPGRADE_REQUIRED:[409,'حدّث الصفحة لاستخدام الصور المتعددة.']};
    if(known[err.message]){const[status,error]=known[err.message];return res.status(status).json({error});}
    if (err instanceof multer.MulterError) return res.status(400).json({ error: 'تعذر رفع الملف؛ الحد الأقصى للصورة 10 ميجابايت وللفيديو 25 ميجابايت.' });
    if (err.type === 'entity.too.large' || err instanceof SyntaxError) return res.status(400).json({ error: 'بيانات الطلب غير صالحة أو أكبر من المسموح.' });
    console.error('Request failed:', err.name);
    res.status(500).json({ error: 'تعذر إكمال العملية. راجع حالة الربط ثم حاول مرة أخرى.' });
  });
  let heartbeatBusy=false;
  const heartbeat = async()=>{if(!store.remote||heartbeatBusy)return;heartbeatBusy=true;try{await store.view(connector.view);}finally{heartbeatBusy=false;}};
  await heartbeat();
  const heartbeatTimer=setInterval(()=>heartbeat().catch(()=>console.error('Heartbeat failed')),10000);heartbeatTimer.unref();
  app.post('/__tick', async(req,res)=>{
    if(!process.env.STATE_EPOCH || req.get('X-State-Epoch')!==process.env.STATE_EPOCH)return res.sendStatus(404);
    await scheduler.tick();await heartbeat();res.json({ok:true});
  });
  let vaultBusy=false,vaultDone=false;
  const vaultTimer=setInterval(async()=>{if(!store.remote||vaultBusy||vaultDone||scheduler.busy)return;vaultBusy=true;try{const status=await store.bridge.call('vaultMigrate');vaultDone=!!status.done;}catch{console.error('Session storage maintenance deferred');}finally{vaultBusy=false;}},1000);vaultTimer.unref();
  const timer = setInterval(() => scheduler.tick().catch(() => console.error('Scheduler tick failed')), 15000);
  timer.unref();
  return { app, store, scheduler, connector, async close() { clearInterval(timer); clearInterval(heartbeatTimer);clearInterval(vaultTimer); await connector.close?.(); await store.close(); } };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const service = await createApp();
  const server = service.app.listen(Number(process.env.PORT || 3000), process.env.HOST || '127.0.0.1', () => console.log('Status scheduler listening; demo=' + (process.env.DEMO_MODE === 'true')));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    server.close(async () => { await service.close(); process.exit(0); });
    setTimeout(() => process.exit(1), 20000).unref();
  });
}
