import {tokenFrom,sessionHash,sessionToken,readJSON as smallJSON,publicError} from './auth-http.js';
import{headers,json,safeUser}from'./http.js';
export async function handleRequest(request,env,assets={}){
    const url=new URL(request.url),path=url.pathname;
    if(url.origin!==env.PUBLIC_ORIGIN)return json({error:'Invalid host'},403);
    if(path==='/healthz')return json({ok:true,version:env.RUNTIME_VERSION});
    const asset=assets[path];if(asset&&['GET','HEAD'].includes(request.method))return new Response(request.method==='HEAD'?null:asset.body,{headers:{...headers,'Content-Type':asset.type}});
    if(!path.startsWith('/api/'))return json({error:'Not found'},404);
    if(!['GET','POST'].includes(request.method))return json({error:'Method not allowed'},405);
    if(request.method==='POST'&&(request.headers.get('X-Requested-With')!=='StatusApp'||(request.headers.get('Origin')&&request.headers.get('Origin')!==env.PUBLIC_ORIGIN)))return json({error:'طلب غير مسموح.'},403);
    if(request.headers.get('Sec-Fetch-Site')==='cross-site')return json({error:'طلب من موقع آخر غير مسموح.'},403);
    const directory=env.DIRECTORY.getByName('accounts');
    try{
      if(path==='/api/login'&&request.method==='POST'){
        const data=await smallJSON(request,4096),token=sessionToken(),hash=await sessionHash(token),ip=await sessionHash(request.headers.get('CF-Connecting-IP')||'unknown');
        const result=await directory.login(data.phone,data.password,hash,ip);
        return json({ok:true,profile:safeUser(result.user)},200,{'Set-Cookie':`status_session=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=43200`});
      }
      const token=tokenFrom(request);if(!token)return json({error:'سجّل الدخول أولًا.'},401);
      const hash=await sessionHash(token),identity=await directory.authenticate(hash);
      if(!identity.user)return json({error:'انتهت الجلسة أو الحساب موقوف؛ سجّل الدخول مجددًا.'},401);
      const user=identity.user,tenant=env.STATUS_ACCOUNT.getByName(user.tenant);
      if(path==='/api/logout'&&request.method==='POST'){
        await directory.logout(hash);await tenant.revokeSession(hash);
        return json({ok:true},200,{'Set-Cookie':'status_session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0'});
      }
      if(path.startsWith('/api/admin/')){
        if(user.role!=='admin')return json({error:'هذه الصفحة للأدمن فقط.'},403);
        if(path==='/api/admin/users'&&request.method==='GET')return json({users:await directory.listUsers(user.id)});
        if(path==='/api/admin/users'&&request.method==='POST'){const created=await directory.createUser(user.id,await smallJSON(request));return json({ok:true,user:safeUser(created)});}
        const match=/^\/api\/admin\/users\/([a-f0-9-]{36})$/.exec(path);
        if(match&&request.method==='POST'){
          const data=await smallJSON(request),changed=await directory.updateUser(user.id,match[1],data),target=env.STATUS_ACCOUNT.getByName(changed.tenant);
          if(!changed.active)await target.suspend();else await target.resume();
          return json({ok:true,user:safeUser(changed)});
        }
        return json({error:'Not found'},404);
      }
      return tenant.fetchForUser(request,{user,tokenHash:hash,expires:identity.expires});
    }catch(error){if(error?.message==='RATE_LIMIT')return json({error:'محاولات كثيرة؛ انتظر قليلًا.'},429);const detail=publicError(error);return json({error:detail.message},detail.status);}
}
