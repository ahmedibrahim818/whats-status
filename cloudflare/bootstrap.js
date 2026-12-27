// Starts the application in Cloudflare's managed Node 24 image; no local Docker daemon needed.
export default String.raw`
import {mkdir,writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
const root='/tmp/status-app';
const response=await fetch('http://status.internal/bundle',{headers:{'X-State-Epoch':process.env.STATE_EPOCH},signal:AbortSignal.timeout(30000)});
if(!response.ok)throw new Error('Application bundle unavailable');
const files=await response.json();
for(const [name,value]of Object.entries(files)){
 if(name.includes('..')||name.startsWith('/'))throw new Error('Invalid bundle path');
 await mkdir(root+'/'+name.split('/').slice(0,-1).join('/'),{recursive:true});
 await writeFile(root+'/'+name,value,{mode:0o600});
}
const install=spawn('npm',['ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund'],{cwd:root,stdio:'ignore'});
const code=await new Promise((resolve,reject)=>{install.once('exit',resolve);install.once('error',reject);});
if(code!==0)throw new Error('Dependency installation failed');
process.chdir(root);
await import('file://'+root+'/src/server.js');
// Imported modules do not run their CLI entrypoint, so initialize explicitly.
const {createApp}=await import('file://'+root+'/src/server.js');
const service=await createApp({directory:root+'/data'});
const server=service.app.listen(3000,'0.0.0.0',()=>console.log('Status runtime ready'));
for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>{
 server.close(async()=>{await service.close();process.exit(0);});
 setTimeout(()=>process.exit(1),20000).unref();
});
`;
