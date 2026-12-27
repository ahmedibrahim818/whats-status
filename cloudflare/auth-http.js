import {normalizeLoginPhone} from './accounts.js';
export const tokenFrom=request=>/(?:^|;\s*)status_session=([a-f0-9]{64})(?:;|$)/.exec(request.headers.get('Cookie')||'')?.[1];
export const sessionHash=async token=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))),b=>b.toString(16).padStart(2,'0')).join('');
export const sessionToken=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');
export {normalizeLoginPhone};
export async function readJSON(request,limit=16384){
 const reader=request.body?.getReader();if(!reader)return{};let size=0;const chunks=[];
 while(true){const{value,done}=await reader.read();if(done)break;size+=value.length;if(size>limit){await reader.cancel();throw new Error('TOO_LARGE');}chunks.push(value);}
 const all=new Uint8Array(size);let offset=0;for(const chunk of chunks){all.set(chunk,offset);offset+=chunk.length;}try{return JSON.parse(new TextDecoder().decode(all));}catch{throw new Error('INVALID_JSON');}
}
export function publicError(error){
 const known={FORBIDDEN:[403,'غير مسموح بهذه العملية.'],INVALID_LOGIN:[401,'الرقم أو كلمة المرور غير صحيحة، أو الحساب موقوف.'],INVALID_PHONE:[400,'اكتب رقمًا صحيحًا؛ الرقم المصري مثل 01012345678 أو مع كود الدولة.'],INVALID_PASSWORD:[400,'كلمة المرور من 10 إلى 256 حرفًا.'],INVALID_NAME:[400,'اكتب اسمًا من حرف إلى 80 حرفًا.'],PHONE_EXISTS:[409,'الرقم مسجل بالفعل.'],USER_LIMIT:[400,'وصلت للحد الأقصى للحسابات.'],CONFLICT:[409,'تم تعديل البيانات في صفحة أخرى؛ حدّث الصفحة.'],NOT_FOUND:[404,'الحساب غير موجود.'],CANNOT_DISABLE_ADMIN:[400,'لا يمكن إيقاف حساب الأدمن.'],INVALID_STATUS:[400,'حالة الحساب غير صحيحة.'],INVALID_JSON:[400,'بيانات غير صحيحة.'],TOO_LARGE:[413,'حجم الطلب أكبر من المسموح.']};
 const [status,message]=known[error?.message]||[500,'تعذر إكمال العملية؛ حاول مجددًا.'];return{status,message};
}
