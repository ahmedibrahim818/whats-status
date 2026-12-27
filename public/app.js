const $=id=>document.getElementById(id);
let prayerLocation=null;
let state,loaded=false,editor=null,editorDirty=false,audienceDirty=false,audienceRevision=0,toastTimer,previewUrl,contactsFingerprint,postsFingerprint,draftMode='contacts',selections={only:new Set(),exclude:new Set()},authEpoch=0,privacyFingerprint=null;
const names={disconnected:'غير متصل',connecting:'جاري الاتصال',awaiting_link:'في انتظار الربط',connected:'متصل',reconnecting:'إعادة اتصال',logged_out:'فُصل الحساب',demo:'محاكاة'};
const runNames={acknowledged:'واتساب أكد الاستلام',rejected:'رفضها واتساب',submitted:'إرسال سابق بلا تأكيد',simulated:'محاكاة ناجحة',uncertain:'يحتاج مراجعة',sending:'جاري الإرسال',missed:'فات الموعد',blocked:'لم تُنشر'};
function toast(text,error=false){clearTimeout(toastTimer);$('toast').textContent=text;$('toast').className=error?'error':'';$('toast').hidden=false;toastTimer=setTimeout(()=>$('toast').hidden=true,6500);}
async function api(path,options={}){
 const headers={'X-Requested-With':'StatusApp',...options.headers};
 if(options.body&&!(options.body instanceof FormData)){headers['Content-Type']='application/json';options.body=JSON.stringify(options.body);}
 const requestEpoch=authEpoch;
 const response=await fetch('/api'+path,{...options,headers});let data;
 try{data=await response.json();}catch{throw new Error('تعذر الاتصال بالخدمة؛ انتظر قليلًا ثم جرّب مجددًا.');}
 if(!response.ok){if(response.status===401&&requestEpoch===authEpoch)showLogin();throw new Error(data.error||'تعذر تنفيذ العملية.');}return data;
}
function showLogin(){authEpoch++;$('login').hidden=false;$('dashboard').hidden=true;$('logout').hidden=true;$('admin-panel').hidden=true;$('admin-toggle').hidden=true;$('profile-label').hidden=true;$('profile-label').textContent='';$('connection-note').textContent='اربط حسابك مرة واحدة.';$('qr').removeAttribute('src');$('qr').hidden=true;$('pair-code').textContent='';$('pair-form').reset();$('connection-error').textContent='';$('connection-error').hidden=true;loaded=false;state=null;audienceDirty=false;privacyFingerprint=null;selections={only:new Set(),exclude:new Set()};resetEditor();for(const id of ['users-list','posts','contacts','runs'])$(id).replaceChildren();$('create-user-form').reset();postsFingerprint=null;contactsFingerprint=null;}
function make(tag,text,className){const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node;}
function addTime(value='10:00'){
 if($('times').children.length>=12)return toast('الحد الأقصى 12 ميعادًا لكل صورة.',true);
 const row=make('div',undefined,'time-row'),input=make('input');input.type='time';input.value=value;input.required=true;input.setAttribute('aria-label','ميعاد النشر بتوقيت القاهرة');
 const button=make('button','×','ghost');button.type='button';button.setAttribute('aria-label','حذف الميعاد');button.onclick=()=>{row.remove();editorDirty=true;};
 row.append(input,button);$('times').append(row);
}
function selectedAudience(){return selections[draftMode]||new Set();}
function selectionCounts(){
 $('exclude-count').textContent=`${selections.exclude.size} جهات مستثناة`;
 $('only-count').textContent=`${selections.only.size} جهات مختارة`;
}
function renderContacts(){
 if(!state)return;const query=$('contact-search').value.trim().toLowerCase(),selected=selectedAudience();
 const all=state.contacts.filter(c=>(c.name+' '+c.jid+' '+(c.pn||'')).toLowerCase().includes(query)),contacts=all.slice(0,200);$('contacts').replaceChildren();
 $('selection-actions').hidden=draftMode==='contacts';$('picker-label').textContent=draftMode==='exclude'?'اختَر الجهات المستثناة':draftMode==='only'?'اختَر مَن يشاهد الحالة':'جهات اتصالي المتزامنة';
 if(!contacts.length)$('contacts').append(make('p','لا توجد جهات اتصال محفوظة متزامنة هنا بعد. اضغط «تحديث جهات الاتصال»؛ القائمة قد تكون جزئية.','hint'));
 if(all.length>200)$('contacts').append(make('p',`عرض أول 200 من ${all.length} نتيجة؛ استخدم البحث للوصول لاسم محدد.`,'hint'));
 for(const c of contacts){
  const label=make('label',undefined,'contact'),input=make('input');input.type='checkbox';input.disabled=draftMode==='contacts';input.checked=draftMode==='contacts'||[c.jid,c.pn,c.lid].filter(Boolean).some(id=>selected.has(id));
  const text=make('span',c.name),number=make('small',(c.pn||c.jid).split('@')[0]);text.append(number);
  input.onchange=()=>{for(const alias of [c.jid,c.pn,c.lid].filter(Boolean))selected.delete(alias);if(input.checked)selected.add(c.jid);audienceDirty=true;selectionCounts();};
  label.append(input,text);$('contacts').append(label);
 }selectionCounts();
}
function cairoDate(){return new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Cairo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(state?.serverTime||Date.now()));}
function formatScheduleDate(date,weekdayOnly=false){if(!date)return '';const parsed=new Date(date+'T12:00:00Z');if(Number.isNaN(parsed.getTime()))return '';return new Intl.DateTimeFormat('ar-EG',weekdayOnly?{weekday:'long',timeZone:'Africa/Cairo'}:{weekday:'long',day:'numeric',month:'long',year:'numeric',timeZone:'Africa/Cairo'}).format(parsed);}
function scheduleLabel(post){if(post.randomPostIds?.length)return 'صورة عشوائية يوميًا · '+post.randomPostIds.length+' صور';if(post.scheduleMode==='prayer')return 'بعد الصلاة بـ '+post.prayer.offset+' دقيقة · '+post.prayer.prayers.join(' / ');if(post.scheduleMode==='weekly')return 'كل '+formatScheduleDate(post.scheduleDate,true)+' · من '+formatScheduleDate(post.scheduleDate);if(post.scheduleMode==='once')return 'مرة واحدة · '+formatScheduleDate(post.scheduleDate);return 'كل يوم';}
function scheduleExpired(post){return post.scheduleMode==='once'&&post.scheduleDate<cairoDate();}
function renderScheduleOptions(){$('prayer-options').hidden=$('schedule-kind').value!=='prayer';const specific=$('schedule-kind').value==='date',date=$('schedule-date'),weekly=$('repeat-weekly').checked;$('date-options').hidden=!specific;date.required=specific;date.disabled=!specific;const d=date.value;$('schedule-date-hint').textContent=!d?'اختر التاريخ أولًا.':weekly?'تُنشر كل '+formatScheduleDate(d,true)+' ابتداءً من '+formatScheduleDate(d)+'.':'تُنشر في '+formatScheduleDate(d)+' فقط.';}
function clearVideoPreview(){const v=$('video-preview');v.pause();v.removeAttribute('src');v.load();v.hidden=true;$('video-info').hidden=true;}
function resetEditor(){clearVideoPreview();if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl=null;editor=null;editorDirty=false;$('config-form').hidden=true;$('image').value='';$('post-title').value='';$('caption').value='';$('image-preview').removeAttribute('src');$('image-preview').hidden=true;$('times').replaceChildren();}
function startEditor(post=null){
 if(editorDirty&&!confirm('تجاهل تعديلات الصورة غير المحفوظة؟'))return;
 resetEditor();editor={id:post?.id||crypto.randomUUID(),revision:post?.revision||0,image:post?.image||null};
 $('editor-title').textContent=post?'تعديل: '+post.title:'إضافة صورة أو فيديو';$('post-title').value=post?.title||'';$('caption').value=post?.caption||'';$('enabled').checked=post?.enabled||false;
 $('schedule-kind').value=post?.scheduleMode==='once'||post?.scheduleMode==='weekly'?'date':post?.scheduleMode==='prayer'?'prayer':'daily';$('schedule-date').value=post?.scheduleDate||cairoDate();$('repeat-weekly').checked=post?.scheduleMode==='weekly';renderScheduleOptions();
 prayerLocation=post?.prayer?.location?.kind==='coordinates'?post.prayer.location:null;
 $('prayer-city').value=post?.prayer?.location?.city||'';$('prayer-country').value=post?.prayer?.location?.country||'';$('prayer-zone').value=post?.prayer?.timezone||'Africa/Cairo';$('prayer-method').value=post?.prayer?.method||5;$('prayer-offset').value=post?.prayer?.offset??20;$('prayer-location-label').textContent=prayerLocation?`${prayerLocation.latitude.toFixed(4)}, ${prayerLocation.longitude.toFixed(4)}`:'';
 $('prayer-checks').replaceChildren();for(const [key,label]of Object.entries({Fajr:'الفجر',Dhuhr:'الظهر',Asr:'العصر',Maghrib:'المغرب',Isha:'العشاء'})){const row=make('label',label,'check'),input=make('input');input.type='checkbox';input.value=key;input.checked=(post?.prayer?.prayers||['Maghrib']).includes(key);row.prepend(input);$('prayer-checks').append(row);}
 $('random-pool').replaceChildren();for(const item of state.config.posts.filter(p=>p.id!==post?.id&&!p.archived&&!p.enabled&&p.image&&!p.image.endsWith('.mp4')&&!p.randomPostIds?.length)){const row=make('label',item.title,'check'),input=make('input');input.type='checkbox';input.value=item.id;input.checked=post?.randomPostIds?.includes(item.id)||false;row.prepend(input);$('random-pool').append(row);}
 $('times').replaceChildren();(post?.times||['10:00']).forEach(addTime);
 const isVideo=post?.image?.endsWith('.mp4');$('image-preview').hidden=!post?.image||isVideo;$('upload-label').hidden=!!post?.image&&!isVideo;
 if(post?.image){const preview=isVideo?$('video-preview'):$('image-preview');preview.hidden=false;preview.src=`/api/posts/${post.id}/image?v=${post.revision}`;}
 $('config-form').hidden=false;$('config-form').scrollIntoView({behavior:'smooth',block:'start'});$('post-title').focus();editorDirty=false;
}
function renderPosts(){
 const fingerprint=JSON.stringify([state.config.posts,$('show-archived').checked,state.connection.state,state.privacyPreview,state.demo,cairoDate()]);if(fingerprint===postsFingerprint)return;postsFingerprint=fingerprint;
 const posts=state.config.posts.filter(p=>$('show-archived').checked||!p.archived);$('posts').replaceChildren();
 if(!posts.length){$('posts').append(make('div','لسه مفيش حالات هنا. اضغط «إضافة صورة أو فيديو» وحدد جدولها.','empty-posts'));return;}
 for(const post of posts){
  const card=make('article',undefined,'post-card'+(post.archived?' archived':'')),image=make(post.image?.endsWith('.mp4')?'video':'img');image.className='post-image';if(image.tagName==='VIDEO'){image.controls=true;image.preload='none';image.playsInline=true;}image.src=`/api/posts/${post.id}/image?v=${post.revision}`;image.alt=post.title;image.loading='lazy';
  const expired=scheduleExpired(post),content=make('div',undefined,'post-content'),heading=make('div',undefined,'post-heading');heading.append(make('h3',post.title),make('span',post.archived?'مؤرشفة':expired?'انتهى اليوم':post.enabled?'مفعّلة':'متوقفة','badge'+(post.enabled&&!expired?' ok':'')));
  content.append(heading,make('div',scheduleLabel(post),'schedule-label'));if(post.caption)content.append(make('p',post.caption,'post-caption'));
  const times=make('div',undefined,'post-times');post.times.forEach(t=>times.append(make('span',t)));content.append(times);
  const actions=make('div',undefined,'post-actions');
  const button=(text,className,task)=>{const node=make('button',text,className);node.type='button';node.onclick=()=>action(node,task);actions.append(node);return node;};
  if(post.archived){button('استرجاع الصورة','secondary',async()=>{await api(`/posts/${post.id}/archive`,{method:'POST',body:{revision:post.revision,archived:false}});await refresh();toast('تم استرجاع الصورة؛ جدولها متوقف لحد ما تفعّله.');});}
  else{
   button('تعديل','ghost',async()=>startEditor(post));
   button(post.enabled?'إيقاف':'تفعيل','secondary',async()=>{await api(`/posts/${post.id}/toggle`,{method:'POST',body:{revision:post.revision,enabled:!post.enabled}});await refresh();toast(post.enabled?'توقف جدول هذه الصورة.':'تم تفعيل جدول هذه الصورة.');});
   button('أرشفة','ghost',async()=>{await api(`/posts/${post.id}/archive`,{method:'POST',body:{revision:post.revision,archived:true}});if(editor?.id===post.id)resetEditor();await refresh();toast('أُرشفت الصورة. يمكنك استرجاعها من عرض الصور المؤرشفة.');});
   button('فحص جاهزية النشر','ghost',async()=>{const result=await api('/check-publication',{method:'POST',body:{postId:post.id}});toast(`الفحص نجح: ${result.count} جهة متاحة بعد مراجعة الحظر. لم يتم نشر الصورة.`);await refresh();});
   if(state.config.followPhonePrivacy&&!state.privacyPreview?.ready){
    const trial=button('نشر تجريبي للجهات المتزامنة','ghost',async()=>{
      if(!confirm(`تجربة نشر «${post.title}» مرة واحدة للجهات المتزامنة حاليًا فقط، وفق خصوصية واتساب ومع استبعاد المحظورين؟ اكتمال دفتر الموبايل غير مؤكد. هذه التجربة لن تفعّل الجدولة ولن تزيل تحذير الاكتمال.`))return;
      await api('/publish',{method:'POST',body:{postId:post.id,trialSyncedAudience:true}});await refresh();toast('راجع تأكيد واتساب في سجل النشر.');
    });trial.disabled=state.connection.state!=='connected';
   }
   const publish=button(state.demo?'محاكاة نشر هذه الحالة':'نشر هذه الحالة الآن','secondary publish-post',async()=>{
    if(!confirm(state.demo?'تشغيل محاكاة فقط؟':`نشر «${post.title}» الآن للجمهور المحفوظ (${state.privacyPreview?.count||state.config.audience.length} جهة)؟`))return;
    await api('/publish',{method:'POST',body:{postId:post.id}});await refresh();toast('راجع نتيجة هذه الصورة في سجل النشر.');
   });publish.disabled=!(state.privacyPreview?.ready??!!state.config.audience.length)||(!state.demo&&state.connection.state!=='connected');
  }
  content.append(actions);card.append(image,content);$('posts').append(card);
 }
}
function render(){
 const {config,connection,runs,demo}=state;
 $('login').hidden=true;$('dashboard').hidden=false;$('logout').hidden=false;$('demo-banner').hidden=!demo;
 const profile=state.profile;$('profile-label').hidden=!profile;$('profile-label').textContent=profile?`${profile.name} · ${profile.phone}`:'';
 $('admin-toggle').hidden=profile?.role!=='admin';if(profile?.role!=='admin')$('admin-panel').hidden=true;
 $('connection-state').textContent=names[connection.state]||connection.state;$('connection-state').className='badge'+(connection.state==='connected'?' ok':'');
 $('connection-error').hidden=!connection.error;$('connection-error').textContent=connection.error||'';
 $('connection-note').textContent=connection.phone?`الحساب المرتبط: ${connection.phone}`:'اربط حسابك مرة واحدة. يظل الربط محفوظًا عند إعادة تشغيل السيرفر.';
 $('qr').hidden=!connection.qr||!!connection.pairingCode;if(connection.qr)$('qr').src=connection.qr;$('pair-code').textContent=connection.pairingCode||'';
 $('connect').disabled=demo||connection.state==='connected';$('disconnect').disabled=demo||connection.state==='disconnected';$('pair-form').querySelector('button').disabled=demo||connection.state==='connected';
 const active=config.posts.filter(p=>p.enabled&&!p.archived&&!scheduleExpired(p)),count=config.posts.filter(p=>!p.archived).length;
 $('schedule-state').textContent=active.length?`${active.length} حالات مفعّلة`:'كل الحالات متوقفة';$('schedule-summary').textContent=`${count} حالات محفوظة · ${state.privacyPreview?.count??config.audience.length} جهة حسب الخصوصية`;
 const times=[...new Set(active.flatMap(p=>p.times.map(t=>p.scheduleMode==='weekly'?formatScheduleDate(p.scheduleDate,true)+' '+t:p.scheduleMode==='once'?formatScheduleDate(p.scheduleDate)+' '+t:'يوميًا '+t)))];$('next-times').replaceChildren(...times.map(t=>make('span',t,'time-pill')));$('pause').disabled=!config.posts.some(p=>p.enabled&&!p.archived);
 const verification=config.phonePrivacyInfo?.verification;
 if(verification)$('phone-match-result').textContent=`آخر مطابقة من الموبايل: ${verification.whatsappNumberCount} رقم واتساب بخلاف حسابك. كان ناقصًا ${verification.missingBefore} رقم وزائدًا ${verification.extraBefore} رقم في القائمة السابقة. حدّث المطابقة عند تغيير دفتر الموبايل.`;
 $('verify-phone-contacts').parentElement.hidden=config.allowSyncedPhoneContacts===true;
 const follows=!!config.followPhonePrivacy;
 $('follow-phone-privacy').hidden=follows;
 $('phone-privacy-status').textContent=follows?(config.phonePrivacyInfo?.reason||`اتباع خصوصية واتساب تلقائيًا · ${config.privacy.mode==='only'?'المشاركة فقط مع جهات محددة':config.privacy.mode==='exclude'?'جهات اتصالي باستثناء المحددين':'جهات اتصالي'} · ${config.allowSyncedPhoneContacts?'الجمهور هو الجهات المتزامنة حاليًا وفق إعدادك، ولا يعني ضمان اكتمال دفتر الموبايل.':'يتم التحقق مجددًا قبل الإرسال.'}`):'يمكنك تفعيل اتباع خصوصية واتساب؛ لن نستخدم القائمة القديمة عند التفعيل.';
 $('audience-form').querySelector('fieldset').hidden=follows;
 $('audience-form').querySelector('.privacy-picker').hidden=follows;
 $('save-audience').hidden=follows;
 $('sync-contacts').textContent=follows?'تحديث من واتساب':'تحديث جهات الاتصال';
 $('audience-count').textContent=`الجمهور حسب القائمة: ${state.privacyPreview?.count??config.audience.length} جهة · المتزامن: ${state.contacts.length}`;
 const privacySignature=JSON.stringify([config.privacy,config.audienceRevision]);
 if(!audienceDirty&&privacySignature!==privacyFingerprint){privacyFingerprint=privacySignature;contactsFingerprint=null;draftMode=config.privacy?.mode||'contacts';selections={only:new Set(),exclude:new Set()};if(draftMode!=='contacts')selections[draftMode]=new Set(config.privacy?.selected||[]);$(`privacy-${draftMode}`).checked=true;audienceRevision=config.audienceRevision;}
 const fingerprint=JSON.stringify([state.contacts,draftMode,config.audienceRevision]);if(contactsFingerprint!==fingerprint){contactsFingerprint=fingerprint;renderContacts();}
 renderPosts();$('runs').replaceChildren();if(!runs.length)$('runs').append(make('p','لا توجد عمليات نشر بعد.'));
 for(const run of runs){const row=make('div',undefined,'run'),content=make('div');content.append(make('strong',runNames[run.state]||run.state),make('p',run.detail));const time=make('time',new Intl.DateTimeFormat('ar-EG',{timeZone:'Africa/Cairo',dateStyle:'short',timeStyle:'short'}).format(new Date(run.scheduled)));row.append(content,time);$('runs').append(row);}
 loaded=true;
}
async function refresh(){const epoch=authEpoch,next=await api('/state');if(epoch!==authEpoch)return;state=next;if(state.config.schemaVersion!==2)throw new Error('جارٍ تحديث النظام؛ حدّث الصفحة بعد قليل.');render();}
async function action(button,task){button.disabled=true;try{await task();}catch(e){toast(e.message,true);}finally{if(button.isConnected)button.disabled=false;}}
$('login-form').onsubmit=e=>{e.preventDefault();action(e.submitter,async()=>{await api('/login',{method:'POST',body:{phone:$('login-phone').value,password:$('password').value}});$('password').value='';authEpoch++;await refresh();});};
$('logout').onclick=()=>action($('logout'),async()=>{authEpoch++;await api('/logout',{method:'POST'});resetEditor();audienceDirty=false;showLogin();});
$('connect').onclick=()=>action($('connect'),async()=>{await api('/connect',{method:'POST',body:{}});await refresh();toast('انتظر ظهور كود الربط.');});
$('pair-form').onsubmit=e=>{e.preventDefault();action(e.submitter,async()=>{await api('/connect',{method:'POST',body:{phone:$('phone').value}});await refresh();toast('جارٍ طلب كود الربط؛ انتظر ظهوره هنا.');});};
$('disconnect').onclick=()=>{if(confirm('إلغاء ربط الحساب؟ سيتم إيقاف كل الصور ومسح الجمهور المشترك.'))action($('disconnect'),async()=>{await api('/disconnect',{method:'POST'});audienceDirty=false;await refresh();toast('تم إيقاف الربط وكل الصور.');});};
$('pause').onclick=()=>action($('pause'),async()=>{await api('/pause',{method:'POST'});await refresh();toast('كل الحالات متوقفة. الإرسال الجاري قد يكتمل.');});
$('verify-phone-contacts').onclick=()=>action($('verify-phone-contacts'),async()=>{
 if(!navigator.contacts?.select)throw new Error('مطابقة الموبايل غير مدعومة في المتصفح الحالي. افتح نفس الموقع في Chrome على موبايل أندرويد.');
 const contacts=await navigator.contacts.select(['name','tel'],{multiple:true});
 if(!contacts.length)return;
 if(!confirm(`اخترت ${contacts.length} جهة. هل اخترت كل دفتر الموبايل؟ بعد الموافقة سنشارك الأسماء والأرقام المختارة مع الموقع، ونتحقق من حساباتها على واتساب، ونعتمدها بدل القائمة القديمة ونفعّل مواعيد الصور المحفوظة. لن ننشر فورًا.`))return;
 $('phone-match-result').textContent='جارٍ مطابقة أرقام الموبايل مع واتساب…';
 const result=await api('/contacts/verify-phone',{method:'POST',body:{contacts,confirmedComplete:true}});
 audienceDirty=false;await refresh();toast(result.ready?`اكتملت المطابقة وتفعّلت ${result.activated} صورة للمواعيد القادمة.`:result.reason||'المطابقة محفوظة؛ النشر ينتظر اكتمال خصوصية واتساب.',!result.ready);
});
$('follow-phone-privacy').onclick=()=>action($('follow-phone-privacy'),async()=>{await api('/privacy',{method:'POST',body:{followPhonePrivacy:true,revision:state.config.audienceRevision}});audienceDirty=false;await refresh();try{await api('/contacts/sync',{method:'POST',body:{}});}finally{await refresh();}toast('تم تفعيل اتباع واتساب. راجع رسالة الجاهزية قبل النشر.');});
$('audience-form').onsubmit=e=>{e.preventDefault();action($('save-audience'),async()=>{await api('/privacy',{method:'POST',body:{privacy:{mode:draftMode,selected:[...selectedAudience()]},revision:audienceRevision}});audienceDirty=false;await refresh();renderContacts();toast('تم حفظ خصوصية الحالات القادمة.');});};
for(const radio of document.querySelectorAll('input[name="privacy-mode"]'))radio.onchange=()=>{draftMode=radio.value;audienceDirty=true;renderContacts();};
$('contact-search').oninput=renderContacts;
$('select-contacts').onclick=()=>{if(draftMode==='contacts')return;const query=$('contact-search').value.trim().toLowerCase();for(const c of state.contacts.filter(c=>(c.name+' '+c.jid+' '+(c.pn||'')).toLowerCase().includes(query)))selectedAudience().add(c.jid);audienceDirty=true;renderContacts();};
$('clear-contacts').onclick=()=>{if(draftMode==='contacts')return;selections[draftMode].clear();audienceDirty=true;renderContacts();};
$('sync-contacts').onclick=()=>action($('sync-contacts'),async()=>{await api('/contacts/sync',{method:'POST'});await refresh();renderContacts();toast('تم طلب تحديث جهات الاتصال. قد لا يتيح واتساب القائمة كاملة.');});
$('import-contacts').onclick=()=>action($('import-contacts'),async()=>{const file=$('contacts-file').files[0];if(!file)throw new Error('اختر ملف VCF أولًا.');const form=new FormData();form.append('contacts',file);const result=await api('/contacts/import',{method:'POST',body:form});$('contacts-file').value='';await refresh();renderContacts();toast(`تم استيراد ${result.count} رقم لهذا الحساب. راجع الخصوصية ثم احفظها.`);});
$('new-post').onclick=()=>startEditor();$('cancel-edit').onclick=()=>{if(!editorDirty||confirm('تجاهل التعديلات غير المحفوظة؟'))resetEditor();};$('show-archived').onchange=renderPosts;
$('schedule-kind').onchange=$('schedule-date').onchange=$('repeat-weekly').onchange=()=>{renderScheduleOptions();editorDirty=true;};
$('add-time').onclick=()=>{addTime();editorDirty=true;};$('config-form').oninput=()=>{editorDirty=true;};
$('image').onchange=()=>{const file=$('image').files[0];if(!file)return;const video=file.type==='video/mp4'||/\.mp4$/i.test(file.name);if(file.size>(video?25:10)*1024*1024){$('image').value='';return toast(video?'الحد الأقصى للفيديو 25 ميجابايت.':'الحد الأقصى للصورة 10 ميجابايت.',true);}clearVideoPreview();if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl=URL.createObjectURL(file);const preview=video?$('video-preview'):$('image-preview');$('image-preview').hidden=video;preview.src=previewUrl;preview.hidden=false;$('upload-label').hidden=!video;editorDirty=true;
 if(video){const url=previewUrl;preview.onloadedmetadata=()=>{if(url!==previewUrl)return;const duration=preview.duration;$('video-info').hidden=false;$('video-info').textContent=`مدة الفيديو: ${duration.toFixed(1)} ثانية · الحجم: ${(file.size/1048576).toFixed(1)} MB`;if(!Number.isFinite(duration)||duration>30.05)toast('مدة الفيديو يجب ألا تتجاوز 30 ثانية.',true);};}
};
$('config-form').onsubmit=e=>{e.preventDefault();if(!editor)return;action($('save'),async()=>{
 const config={id:editor.id,revision:editor.revision,title:$('post-title').value,caption:$('caption').value,times:[...$('times').querySelectorAll('input')].map(i=>i.value),enabled:$('enabled').checked,scheduleMode:$('schedule-kind').value==='prayer'?'prayer':$('schedule-kind').value==='daily'?'daily':$('repeat-weekly').checked?'weekly':'once',scheduleDate:$('schedule-kind').value==='date'?$('schedule-date').value:null};
 config.randomPostIds=[...$('random-pool').querySelectorAll('input:checked')].map(i=>i.value);config.prayer=$('schedule-kind').value==='prayer'?{prayers:[...$('prayer-checks').querySelectorAll('input:checked')].map(i=>i.value),offset:Number($('prayer-offset').value),method:Number($('prayer-method').value),timezone:$('prayer-zone').value,location:prayerLocation||{kind:'city',city:$('prayer-city').value,country:$('prayer-country').value}}:null;
 const file=$('image').files[0];if(file&&(file.type==='video/mp4'||/\.mp4$/i.test(file.name))&&Number.isFinite($('video-preview').duration)&&$('video-preview').duration>30.05)throw new Error('مدة الفيديو يجب ألا تتجاوز 30 ثانية.');
 const form=new FormData();form.append('config',JSON.stringify(config));if($('image').files[0])form.append('image',$('image').files[0]);
 await api('/posts',{method:'POST',body:form});resetEditor();await refresh();toast('تم حفظ الحالة ومواعيدها.');
});};
async function loadUsers(){
 const epoch=authEpoch,result=await api('/admin/users');if(epoch!==authEpoch||state?.profile?.role!=='admin')return;$('users-list').replaceChildren();
 for(const user of result.users){
  const row=make('div',undefined,'user-row'),info=make('div');info.append(make('strong',user.name),make('small',user.phone));
  const status=make('span',user.role==='admin'?'أدمن':user.active?'نشط':'موقوف','badge'+(user.active?' ok':'')),actions=make('div',undefined,'link-actions');row.append(info,status,actions);
  if(user.role!=='admin'){
   const toggle=make('button',user.active?'إيقاف الحساب':'تفعيل الحساب','ghost');toggle.type='button';toggle.onclick=()=>action(toggle,async()=>{await api('/admin/users/'+user.id,{method:'POST',body:{revision:user.revision,active:!user.active}});await loadUsers();toast(user.active?'تم إيقاف الحساب وجداوله.':'تم تفعيل الحساب؛ تشغيل الصور يتم من داخل حساب صاحبه.');});actions.append(toggle);
  }
  const reset=make('button','تغيير الباسورد','secondary');reset.type='button';const form=make('form',undefined,'reset-password-form');form.hidden=true;
  const input=make('input');input.type='password';input.minLength=10;input.maxLength=256;input.autocomplete='new-password';input.required=true;input.placeholder='كلمة مرور جديدة (10 أحرف على الأقل)';input.setAttribute('aria-label','كلمة المرور الجديدة للحساب '+user.phone);
  const save=make('button','حفظ الباسورد الجديد','secondary');save.type='submit';form.append(input,save);reset.onclick=()=>{form.hidden=!form.hidden;if(!form.hidden)input.focus();};
  form.onsubmit=event=>{event.preventDefault();action(save,async()=>{await api('/admin/users/'+user.id,{method:'POST',body:{revision:user.revision,active:user.active,password:input.value}});input.value='';toast('تم تغيير الباسورد وإنهاء جلسات الدخول القديمة.');await loadUsers();});};
  actions.append(reset);row.append(form,make('span','كل حساب له واتساب وصور ومواعيد مستقلة.','admin-note'));$('users-list').append(row);
 }
}
$('admin-toggle').onclick=()=>action($('admin-toggle'),async()=>{$('admin-panel').hidden=!$('admin-panel').hidden;if(!$('admin-panel').hidden){await loadUsers();$('admin-panel').scrollIntoView({behavior:'smooth'});}});
$('refresh-users').onclick=()=>action($('refresh-users'),loadUsers);
$('create-user-form').onsubmit=event=>{event.preventDefault();action($('create-user'),async()=>{await api('/admin/users',{method:'POST',body:{name:$('new-user-name').value,phone:$('new-user-phone').value,password:$('new-user-password').value}});$('create-user-form').reset();await loadUsers();toast('تم إنشاء الحساب. أعطِ صاحبه الرقم وكلمة المرور ليدخل ويربط واتساب.');});};
refresh().catch(e=>{showLogin();if(!e.message.includes('سجّل الدخول'))toast(e.message,true);});
setInterval(()=>{if(loaded)refresh().catch(e=>toast(e.message,true));},5000);

$('prayer-city').oninput=$('prayer-country').oninput=()=>{prayerLocation=null;$('prayer-location-label').textContent='سيتم استخدام المدينة والدولة';};
$('prayer-location').onclick=()=>action($('prayer-location'),async()=>{if(!navigator.geolocation)throw new Error('الموقع غير مدعوم؛ اكتب المدينة والدولة.');const position=await new Promise((resolve,reject)=>navigator.geolocation.getCurrentPosition(resolve,()=>reject(new Error('تعذر تحديد الموقع؛ اسمح بالموقع أو اكتب المدينة والدولة.')),{timeout:15000}));prayerLocation={kind:'coordinates',latitude:position.coords.latitude,longitude:position.coords.longitude};$('prayer-location-label').textContent=`${prayerLocation.latitude.toFixed(4)}, ${prayerLocation.longitude.toFixed(4)}`;editorDirty=true;});
// Batch drafts remain recoverable if a connection interrupts a group upload.
const batchButton=make('button','إضافة مجموعة صور عشوائية','secondary');batchButton.type='button';$('new-post').after(batchButton);
const batch=make('form',undefined,'card');batch.hidden=true;
const batchTitle=make('h3','مجموعة عشوائية يومية'),batchFiles=make('input'),batchRows=make('div'),batchTime=make('input'),batchSave=make('button','حفظ المجموعة متوقفة'),batchInfo=make('p','اختر من صورتين إلى 10 صور، ثم اكتب كابشن كل صورة. بعد الحفظ فعّل المجموعة من بطاقتها. الموعد بتوقيت القاهرة.','hint');
batchFiles.type='file';batchFiles.multiple=true;batchFiles.accept='image/jpeg,image/png,image/webp';batchFiles.required=true;batchTime.type='time';batchTime.value='10:00';batchTime.required=true;batchSave.type='submit';
batch.append(batchTitle,batchInfo,batchFiles,batchRows,make('label','موعد النشر اليومي'),batchTime,batchSave);batchButton.after(batch);batchButton.onclick=()=>batch.hidden=!batch.hidden;
batchFiles.onchange=()=>{batchRows.replaceChildren();if(batchFiles.files.length<2||batchFiles.files.length>10){batchFiles.value='';toast('اختر من صورتين إلى 10 صور.',true);return;}for(const file of batchFiles.files){const label=make('label',file.name),caption=make('textarea');caption.maxLength=1000;caption.placeholder='كابشن هذه الصورة';label.append(caption);batchRows.append(label);}};
batch.onsubmit=e=>{e.preventDefault();action(batchSave,async()=>{
 const files=[...batchFiles.files],captions=[...batchRows.querySelectorAll('textarea')].map(i=>i.value);if(files.length<2||files.length>10||files.some(f=>f.size>10*1024*1024))throw new Error('اختر من صورتين إلى 10 صور، كل صورة حتى 10 ميجابايت.');
 const ids=[];try{
 for(let i=0;i<files.length;i++){batchInfo.textContent=`جارٍ حفظ الصورة ${i+1} من ${files.length}…`;const config={id:crypto.randomUUID(),revision:0,title:files[i].name.slice(0,80),caption:captions[i],enabled:false,times:[batchTime.value],scheduleMode:'daily'};const form=new FormData();form.append('config',JSON.stringify(config));form.append('image',files[i]);const result=await api('/posts',{method:'POST',body:form});ids.push(result.post.id);}
 const group={id:crypto.randomUUID(),revision:0,title:'مجموعة صور عشوائية',caption:'',enabled:false,times:[batchTime.value],scheduleMode:'daily',randomPostIds:ids};const form=new FormData();form.append('config',JSON.stringify(group));form.append('image',files[0]);await api('/posts',{method:'POST',body:form});batch.reset();batchRows.replaceChildren();batch.hidden=true;await refresh();toast('تم حفظ المجموعة متوقفة. فعّل بطاقة المجموعة لبدء الجدولة.');
 }catch(error){await refresh();throw new Error(`${error.message} الصور التي اكتمل حفظها موجودة كمسودات متوقفة ويمكن جمعها من التعديل.`);}finally{batchInfo.textContent='اختر من صورتين إلى 10 صور، لكل صورة كابشن مستقل. المجموعة تنشر صورة واحدة يوميًا.';}
 });};
