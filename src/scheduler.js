import { DateTime } from 'luxon';
import { prayerOccurrences, validatePrayer, chooseDaily } from './schedule-options.js';
import { randomUUID } from 'node:crypto';
export function normalizePhone(value) {
  const n=String(value).replace(/[٠-٩]/g,c=>'٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/[\s()+-]/g,'');
  if(!/^[1-9]\d{7,14}$/.test(n))throw new Error('اكتب الأرقام بكود الدولة: مثال 201xxxxxxxxx، بدون صفر محلي في البداية.');
  return n;
}
export function normalizeAudience(input){
  if(!Array.isArray(input)||!input.length||input.length>2000)throw new Error('حدد جمهور الحالة أولًا (حتى 2000 جهة اتصال).');
  return [...new Set(input.map(j=>{
    if(typeof j!=='string')throw new Error('جهة اتصال غير صحيحة.');
    if(/^\d{7,20}@(s\.whatsapp\.net|lid)$/.test(j))return j;
    return normalizePhone(j)+'@s.whatsapp.net';
  }))];
}
export function validatePost(body){
  if(!body||!Array.isArray(body.times))throw new Error('حدد مواعيد النشر.');
  const times=[...new Set(body.times)].sort();
  if(!times.length||times.length>12||times.some(t=>typeof t!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)))throw new Error('حدد من ميعاد واحد إلى 12 ميعادًا صحيحًا.');
  if(typeof body.caption!=='string'||body.caption.length>1000)throw new Error('وصف الصورة يجب ألا يتجاوز 1000 حرف.');
  if(typeof body.enabled!=='boolean')throw new Error('حالة الجدولة غير صحيحة.');
  if(body.title!==undefined&&(typeof body.title!=='string'||body.title.length>80))throw new Error('اسم الصورة يجب ألا يتجاوز 80 حرفًا.');
  const scheduleMode=body.scheduleMode??'daily';
  if(!['daily','once','weekly','prayer'].includes(scheduleMode))throw new Error('اختر نوع الجدولة الصحيح.');
  let scheduleDate=null;
  if(scheduleMode==='once'||scheduleMode==='weekly'){
    if(typeof body.scheduleDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(body.scheduleDate))throw new Error('اختر تاريخ يوم النشر.');
    const date=DateTime.fromISO(body.scheduleDate,{zone:'Africa/Cairo'});
    if(!date.isValid||date.toISODate()!==body.scheduleDate)throw new Error('تاريخ يوم النشر غير صحيح.');
    scheduleDate=body.scheduleDate;
  }
  const prayer=scheduleMode==='prayer'?validatePrayer(body.prayer):null;
  const randomPostIds=body.randomPostIds??[];
  if(!Array.isArray(randomPostIds)||randomPostIds.length>10||new Set(randomPostIds).size!==randomPostIds.length||randomPostIds.some(id=>typeof id!=='string'||! /^[a-f0-9-]{36}$/i.test(id)))throw new Error('اختر حتى 10 صور مختلفة للمجموعة.');
  if(randomPostIds.length&&(scheduleMode!=='daily'||times.length!==1))throw new Error('المجموعة العشوائية تحتاج ميعادًا يوميًا واحدًا.');
  return{prayer,randomPostIds,title:body.title?.trim()||'صورة بدون اسم',times,caption:body.caption.trim(),enabled:body.enabled,scheduleMode,scheduleDate};
}
export function validateConfig(body){return{...validatePost(body),audience:normalizeAudience(body.audience),timezone:'Africa/Cairo'};}
export function occurrences(config,now=DateTime.utc()){
  const local=now.setZone(config.timezone),result=[];
  const mode=config.scheduleMode??'daily';
  const anchor=mode==='daily'?null:DateTime.fromISO(config.scheduleDate||'',{zone:config.timezone});
  if(!['daily','once','weekly'].includes(mode)||(anchor&&!anchor.isValid))return result;
  for(const day of [local.minus({days:1}),local]){
    const date=day.toISODate();
    if(mode==='once'&&date!==config.scheduleDate)continue;
    if(mode==='weekly'&&(date<config.scheduleDate||day.weekday!==anchor.weekday))continue;
    for(const time of config.times){
    const [hour,minute]=time.split(':').map(Number);
    const due=DateTime.fromObject({year:day.year,month:day.month,day:day.day,hour,minute},{zone:config.timezone});
    if(!due.isValid||due.toFormat('HH:mm')!==time||due.toMillis()>now.toMillis()||due.toMillis()<Date.parse(config.updatedAt)||now.toMillis()-due.toMillis()>=86400000)continue;
    result.push({slot:`${config.id}:${due.toISODate()}:${time}`,due});
    }
  }
  return result.sort((a,b)=>a.due.toMillis()-b.due.toMillis());
}
function publication(config,post){return{...post,trialSyncedAudience:config.trialSyncedAudience===true,audience:config.audience,privacy:config.privacy,audienceRevision:config.audienceRevision,timezone:config.timezone,
  updatedAt:new Date(Math.max(Date.parse(post.updatedAt),Date.parse(config.audienceUpdatedAt||post.updatedAt))).toISOString()};}
export class Scheduler {
  busy=false;
  constructor(store,connector){this.store=store;this.connector=connector;}
  async send(config,slot,due){
    if(!this.connector.connected())throw new Error('واتساب غير متصل.');
    if(this.connector.preparePublication){
      try{config=await this.connector.preparePublication(config);}
      catch(error){await this.store.claim(slot,due,'blocked',`${config.title}: ${error.message}`);return{blocked:true,error:error.message};}
    }
    const id=await this.store.claim(slot,due,'sending',config.trialSyncedAudience?'تجربة للجمهور المتزامن فقط؛ اكتمال دفتر الهاتف غير مؤكد.':'');if(!id)return;
    try{
      const receipt=await this.connector.publish(config,{runId:id});
      await this.store.finish(id,receipt.demo?'simulated':receipt.acknowledged?'acknowledged':'submitted',`${config.title}: ${receipt.demo?'محاكاة فقط؛ لم تُنشر حالة.':receipt.acknowledged?'واتساب أكد استلام الحالة؛ راجع ظهورها على هاتفك.':'انتهى طلب الإرسال دون تأكيد من واتساب؛ الظهور غير مؤكد.'}`,receipt.id);
    }catch(error){
      if(error.code==='WA_SEND_TIMEOUT'){await this.store.finish(id,'uncertain',`${config.title}: تجاوز الإرسال 3 دقائق؛ أُوقف الاتصال العالق وستستعيد الخدمة الجلسة تلقائيًا. النتيجة غير مؤكدة ولن نكرر النشر.`);return;}
      if(error.code==='WA_REJECTED'){await this.store.finish(id,'rejected',`${config.title}: رفض واتساب الحالة (كود ${error.waCode||'غير متاح'}).`);return;}
      await this.store.finish(id,'uncertain',`${config.title}: تعذر تأكيد الإرسال؛ راجع واتساب قبل إعادة النشر. لن نعيدها تلقائيًا.`);
    }
  }
  async tick(now=DateTime.utc()){
    if(this.busy)return;this.busy=true;
    try{
      const config=await this.store.settings();if(!config.followPhonePrivacy&&!config.audience.length&&!config.privacy?.confirmed)return;
      const jobs=[];
      for(const post of config.posts)if(post.enabled&&!post.archived&&post.image)
        {
          let due;try{due=post.scheduleMode==='prayer'?await prayerOccurrences(publication(config,post),now):occurrences(publication(config,post),now);}catch(error){await this.store.claim(`prayer-error:${post.id}:${now.toISODate()}`,now.toISO(),'blocked',`${post.title}: تعذر تحميل مواعيد الصلاة؛ لم يتم النشر.`);continue;}
          for(const occurrence of due)jobs.push({...occurrence,post});
        }
      jobs.sort((a,b)=>a.due.toMillis()-b.due.toMillis()||a.post.id.localeCompare(b.post.id));
      for(const job of jobs){
        const latest=await this.store.settings(),post=latest.posts.find(p=>p.id===job.post.id);
        // An edit to a different picture does not cancel this picture's occurrence.
        if(!post?.enabled||post.archived||post.revision!==job.post.revision||latest.audienceRevision!==config.audienceRevision)continue;
        if(now.toMillis()-job.due.toMillis()>600000){await this.store.claim(job.slot,job.due.toISO(),'missed',`${post.title}: فات الموعد بأكثر من 10 دقائق.`);continue;}
        if(this.connector.connected()){const selected=chooseDaily(post,latest.posts,job.due.toISODate());if(!selected)continue;await this.send(publication(latest,{...post,image:selected.image,caption:selected.caption}),job.slot,job.due.toISO());}
      }
    }finally{this.busy=false;}
  }
  async manual(postId,{trialSyncedAudience=false}={}){
    if(this.busy)throw new Error('يوجد إرسال قيد التنفيذ، انتظر قليلًا.');this.busy=true;
    try{
      const config=trialSyncedAudience?await this.store.trialConfig():await this.store.settings(),post=config.posts.find(p=>p.id===postId&&!p.archived);
      if(!post?.image)throw new Error('اختر صورة محفوظة أولًا.');
      if(!config.followPhonePrivacy&&!config.audience.length&&!config.privacy?.confirmed)throw new Error('احفظ خصوصية الحالة أولًا.');
      const selected=chooseDaily(post,config.posts,DateTime.now().setZone(config.timezone).toISODate());if(!selected)throw new Error('لا توجد صور متاحة في المجموعة.');
      const result=await this.send(publication(config,{...post,image:selected.image,caption:selected.caption}),`manual:${post.id}:${randomUUID()}`,new Date().toISOString());
      if(result?.blocked)throw new Error(result.error);
    }finally{this.busy=false;}
  }
}
