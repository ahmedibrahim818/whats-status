import { DateTime } from 'luxon';
const prayers=['Fajr','Dhuhr','Asr','Maghrib','Isha'];
const cache=new Map();
export function validatePrayer(p){
 if(!p||!Array.isArray(p.prayers)||!p.prayers.length||p.prayers.some(k=>!prayers.includes(k)))throw new Error('اختر صلاة واحدة على الأقل.');
 if(!Number.isInteger(p.offset)||p.offset<0||p.offset>180)throw new Error('حدد التأخير من 0 إلى 180 دقيقة.');
 if(!DateTime.now().setZone(p.timezone).isValid||typeof p.timezone!=='string')throw new Error('المنطقة الزمنية غير صحيحة.');
 const location=p.location;
 if(!location||!['city','coordinates'].includes(location.kind))throw new Error('حدد مكان مواقيت الصلاة.');
 if(location.kind==='city'){
  if(typeof location.city!=='string'||!location.city.trim()||location.city.length>100||typeof location.country!=='string'||!location.country.trim()||location.country.length>100)throw new Error('اكتب المدينة والدولة.');
 }else if(!Number.isFinite(location.latitude)||Math.abs(location.latitude)>90||!Number.isFinite(location.longitude)||Math.abs(location.longitude)>180)throw new Error('إحداثيات المكان غير صحيحة.');
 if(![2,3,4,5].includes(p.method))throw new Error('اختر طريقة حساب الصلاة.');
 return {prayers:[...new Set(p.prayers)],offset:p.offset,timezone:p.timezone,method:p.method,location:location.kind==='city'?{kind:'city',city:location.city.trim(),country:location.country.trim()}:{kind:'coordinates',latitude:location.latitude,longitude:location.longitude}};
}
export async function prayerOccurrences(post,now=DateTime.utc(),fetcher=fetch){
 const p=validatePrayer(post.prayer),result=[],local=now.setZone(p.timezone);
 for(const day of [local.minus({days:1}),local]){
  const key=JSON.stringify([day.toISODate(),p.location,p.method,p.timezone]);
  let data=cache.get(key);
  if(!data){
   const params=new URLSearchParams({method:String(p.method),timezonestring:p.timezone});
   for(const [k,v]of Object.entries(p.location))if(k!=='kind')params.set(k,String(v));
   const response=await fetcher(`https://api.aladhan.com/v1/${p.location.kind==='city'?'timingsByCity':'timings'}/${day.toFormat('dd-MM-yyyy')}?${params}`,{signal:AbortSignal.timeout(8000)});
   if(!response.ok)throw new Error('PRAYER_UNAVAILABLE');
   const body=await response.json();data=body.data;
   if(body.code!==200||!data?.timings||data.date?.gregorian?.date!==day.toFormat('dd-MM-yyyy')||p.prayers.some(k=>!/^\d{2}:\d{2}/.test(data.timings[k]||'')))throw new Error('PRAYER_INVALID');
   if(cache.size>200)cache.clear();cache.set(key,data);
  }
  for(const prayer of p.prayers){
   const [hour,minute]=data.timings[prayer].slice(0,5).split(':').map(Number);
   const due=day.startOf('day').set({hour,minute}).plus({minutes:p.offset});
   if(!due.isValid||due>now||due.toMillis()<Date.parse(post.updatedAt)||now.toMillis()-due.toMillis()>=86400000)continue;
   result.push({slot:`${post.id}:prayer:${day.toISODate()}:${prayer}`,due});
  }
 }
 return result.sort((a,b)=>a.due-b.due);
}
// Stable selection for each group's local calendar day, including after a restart.
export function chooseDaily(post,posts,date){
 if(!post.randomPostIds?.length)return post;
 const pool=post.randomPostIds.map(id=>posts.find(p=>p.id===id&&!p.archived&&!p.enabled&&p.image&&!p.image.endsWith('.mp4'))).filter(Boolean);
 if(!pool.length)return null;
 let hash=2166136261;for(const c of post.id+date)hash=Math.imul(hash^c.charCodeAt(0),16777619)>>>0;
 return pool[hash%pool.length];
}
