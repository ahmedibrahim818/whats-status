// Parse only contact names and TEL values. No URLs or embedded media are fetched.
export function parseContactsFile(buffer){
 if(buffer.byteLength>2*1024*1024)throw new Error('ملف جهات الاتصال أكبر من 2 ميجابايت.');
 let text=Buffer.from(buffer).toString('utf8').replace(/^\uFEFF/,'').replace(/\r\n[ \t]/g,'').replace(/\n[ \t]/g,'');
 if(!/BEGIN:VCARD/i.test(text))throw new Error('اختر ملف جهات اتصال بصيغة VCF.');
 const result=new Map();
 for(const card of text.split(/BEGIN:VCARD/i).slice(1)){
  const lines=card.split(/\r?\n/),fn=lines.find(l=>/^FN(?:;[^:]*)?:/i.test(l));
  let name=fn?fn.slice(fn.indexOf(':')+1).replace(/\\n/gi,' ').replace(/\\([,;\\])/g,'$1').trim():'';
  if(fn&&/ENCODING=(?:B|BASE64)/i.test(fn.slice(0,fn.indexOf(':')))){try{name=Buffer.from(name,'base64').toString('utf8');}catch{name='';}}
  for(const line of lines.filter(l=>/^TEL(?:;[^:]*)?:/i.test(l))){
   let phone=line.slice(line.indexOf(':')+1).replace(/^tel:/i,'').replace(/[٠-٩]/g,c=>'٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/[\s()+.\-]/g,'');
   if(/^01\d{9}$/.test(phone))phone='20'+phone.slice(1);if(phone.startsWith('00'))phone=phone.slice(2);
   if(!/^[1-9]\d{7,14}$/.test(phone))continue;
   const jid=phone+'@s.whatsapp.net';result.set(jid,{jid,pn:jid,saved:1,name:name.slice(0,160)||phone});if(result.size>5000)throw new Error('الحد الأقصى للملف 5000 رقم.');
  }
 }
 if(!result.size)throw new Error('لم أجد أرقام موبايل صحيحة في الملف.');return[...result.values()];
}

export function normalizePickedContacts(items){
 if(!Array.isArray(items)||!items.length||items.length>5000)throw new Error('اختر جهات اتصال الموبايل كاملة (حتى 5000 جهة).');
 const contacts=new Map();
 for(const item of items){
  if(!item||!Array.isArray(item.tel)||item.tel.length>30)throw new Error('بيانات جهات الاتصال غير صحيحة.');
  const name=Array.isArray(item.name)&&typeof item.name[0]==='string'?item.name[0].slice(0,160):'';
  for(const value of item.tel){
   if(typeof value!=='string')continue;
   let phone=value.replace(/[٠-٩]/g,c=>'٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/[\s()+.\-]/g,'');
   if(/^01\d{9}$/.test(phone))phone='20'+phone.slice(1);if(phone.startsWith('00'))phone=phone.slice(2);
   if(!/^[1-9]\d{7,14}$/.test(phone))continue;
   const jid=phone+'@s.whatsapp.net';contacts.set(jid,{jid,pn:jid,saved:1,name:name||phone});
   if(contacts.size>5000)throw new Error('الحد الأقصى 5000 رقم.');
  }
 }
 if(!contacts.size)throw new Error('لم تصل أرقام صحيحة من الموبايل.');return[...contacts.values()];
}
