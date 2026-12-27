const validJid=value=>typeof value==='string'&&/^\d{7,20}@(s\.whatsapp\.net|lid)$/.test(value);
export function validatePrivacy(input){
 if(!input||!['contacts','exclude','only'].includes(input.mode)||!Array.isArray(input.selected)||input.selected.length>5000||input.selected.some(j=>!validJid(j)))throw new Error('INVALID_PRIVACY');
 const selected=input.mode==='contacts'?[]:[...new Set(input.selected)];if(input.mode==='only'&&!selected.length)throw new Error('EMPTY_AUDIENCE');
 return{mode:input.mode,selected,confirmed:true,source:'app'};
}
// Expand identity aliases before applying exclusions, so excluding a LID also excludes its phone JID.
function identityGroups(contacts,ids=[]){
 const parent=new Map();const root=id=>{if(!parent.has(id))parent.set(id,id);const p=parent.get(id);if(p!==id)parent.set(id,root(p));return parent.get(id);};
 const unite=(a,b)=>{const ra=root(a),rb=root(b);if(ra!==rb)parent.set(rb,ra);};
 for(const contact of contacts){const aliases=[contact.jid,contact.pn,contact.lid].filter(validJid);for(const id of aliases)root(id);for(let i=1;i<aliases.length;i++)unite(aliases[0],aliases[i]);}
 for(const id of ids.filter(validJid))root(id);
 const groups=new Map();for(const id of parent.keys()){const key=root(id);if(!groups.has(key))groups.set(key,{aliases:[],saved:false});groups.get(key).aliases.push(id);}
 for(const contact of contacts)if(validJid(contact.jid)&&(contact.saved===true||contact.saved===1))groups.get(root(contact.jid)).saved=true;
 return{root,groups};
}
export function savedContacts(contacts){
 const{root,groups}=identityGroups(contacts),result=[],records=new Map();
 for(const contact of contacts)if(validJid(contact.jid)&&contact.saved&&!records.has(root(contact.jid)))records.set(root(contact.jid),contact);
 for(const[key,group]of groups)if(group.saved){const record=records.get(key)||{};const jid=group.aliases.find(id=>id.endsWith('@s.whatsapp.net'))||group.aliases[0];result.push({jid,name:record.name||jid.split('@')[0],saved:1,pn:group.aliases.find(id=>id.endsWith('@s.whatsapp.net'))||null,lid:group.aliases.find(id=>id.endsWith('@lid'))||null});}
 return result.sort((a,b)=>a.name.localeCompare(b.name));
}
export function resolveAudience(policy,contacts,blocked=[],self=[]){
 if(!policy?.confirmed)throw new Error('PRIVACY_NOT_CONFIRMED');
 const{root,groups}=identityGroups(contacts,[...(policy.selected||[]),...blocked,...self]);
 const excluded=new Set([...blocked,...self].filter(validJid).map(root));
 const selected=new Set((policy.selected||[]).filter(validJid).map(root));if(policy.mode==='exclude')for(const key of selected)excluded.add(key);
 const targets=[];let savedCount=0;
 for(const[key,group]of groups){if(group.saved)savedCount++;
  const included=policy.mode==='only'?selected.has(key)&&(group.saved||policy.source==='legacy'||policy.source==='phone'):group.saved;
  if(included&&!excluded.has(key))targets.push(group.aliases.find(id=>id.endsWith('@s.whatsapp.net'))||group.aliases[0]);
 }
 if(targets.length>5000)throw new Error('AUDIENCE_LIMIT');
 return{recipients:targets,savedCount,selectedCount:selected.size};
}
export function previewAudience(config,contacts){
 try{const result=resolveAudience(config.privacy,contacts);return{count:result.recipients.length,savedCount:result.savedCount,ready:result.recipients.length>0,mode:config.privacy.mode};}
 catch{return{count:0,savedCount:contacts.filter(c=>c.saved===true||c.saved===1).length,ready:false,mode:config.privacy?.mode||'contacts'};}
}

export function phonePrivacyPolicy(value,{completeContacts=false}={}){
 if(!value||value.mode===undefined||value.mode===null)throw new Error('PHONE_PRIVACY_MISSING');
 const modes={ALLOW_LIST:0,DENY_LIST:1,CONTACTS:2,CLOSE_FRIENDS:3,CUSTOM_LIST:4};
 const mode=typeof value.mode==='string'&&value.mode in modes?modes[value.mode]:value.mode;
 if(value.modes?.length>1||value.modes?.some(m=>m!==mode&&modes[m]!==mode))throw new Error('PHONE_PRIVACY_UNSUPPORTED');
 let selected=value.userJid||[],kind;
 if(mode===0)kind='only';else if(mode===1)kind='exclude';else if(mode===2)kind='contacts';
 else if(mode===3||mode===4){const lists=(value.customLists||[]).filter(x=>x.isSelected||(mode===3&&x.listId==='close_friends'));if(lists.length!==1)throw new Error('PHONE_PRIVACY_UNSUPPORTED');selected=lists[0].userJid||[];kind='only';}
 else throw new Error('PHONE_PRIVACY_UNSUPPORTED');
 if(!Array.isArray(selected)||selected.length>5000||selected.some(j=>!validJid(j)))throw new Error('PHONE_PRIVACY_UNSUPPORTED');
 if(kind!=='only'&&!completeContacts)throw new Error('PHONE_CONTACTS_INCOMPLETE');
 if(kind==='only'&&!selected.length)throw new Error('EMPTY_AUDIENCE');
 return{mode:kind,selected:kind==='contacts'?[]:[...new Set(selected)],source:'phone',confirmed:true};
}
export const phonePrivacyMessage=code=>({PHONE_PRIVACY_MISSING:'لم تصل خصوصية الحالة من واتساب بعد. اضغط تحديث من واتساب؛ النشر متوقف حتى تتم المزامنة.',PHONE_PRIVACY_UNSUPPORTED:'إعداد جمهور واتساب الحالي غير مدعوم بوضوح؛ النشر متوقف لحين اختيار إعداد يمكن مزامنته.',PHONE_CONTACTS_INCOMPLETE:'خصوصية واتساب تستخدم دفتر جهات الاتصال، والقائمة الكاملة لم تصل عبر الربط. اضغط «مطابقة مع الموبايل وتفعيل الجدولة» للتحقق منها؛ القائمة القديمة لن تُستخدم.',EMPTY_AUDIENCE:'قائمة المشاركة في واتساب فارغة؛ لم يتم النشر.'}[code]||'تعذر التحقق من جمهور واتساب؛ النشر متوقف.');
