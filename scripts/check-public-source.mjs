import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
const paths=execFileSync('git',['ls-files','-z'],{encoding:'utf8'}).split('\0').filter(Boolean);
const roots=new Set(['src','public','test','cloudflare','scripts','.github']);
const top=new Set(['.env.example','.gitignore','.dockerignore','AGENTS.md','README.md','SECURITY.md','LICENSE','Dockerfile','Caddyfile','compose.yaml','package.json','package-lock.json']);
const outputs=new Set(['cloudflare/bundle.js','cloudflare/assets.js','cloudflare/build-info.json','cloudflare/deployment-info.json','cloudflare/deployment-metadata.json','cloudflare/live-verification.json']);
let errors=0;
for(const path of paths){
 const fail=reason=>{console.error(`${path}: ${reason}`);errors++;};
 if(!top.has(path)&&!roots.has(path.split('/')[0]))fail('file outside reviewed public source directories');
 if(outputs.has(path)||/(^|\/)(data|sessions|uploads|backups|node_modules|auth_info[^/]*)\//i.test(path)||/\.(db|sqlite\w*|zip|rar|vcf|csv|log|pem|key|p12|pfx|mp4|jpe?g|png|webp)$/i.test(path)||/(^|\/)(\.env(?:\..+)?|\.dev\.vars(?:\..+)?)$/.test(path)&&path!=='.env.example')fail('private/runtime/build artifact must not be tracked');
 const text=readFileSync(path,'utf8');
 if(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[A-Z0-9]{16})\b/.test(text))fail('possible credential');
 if(/https:\/\/[^\s/]+:[^\s/]+@/.test(text))fail('credential embedded in URL');
 if(path.startsWith('cloudflare/')&&path.endsWith('.json')){
  const obj=JSON.parse(text);const visit=value=>{if(!value||typeof value!=='object')return;for(const [key,v]of Object.entries(value)){if(/^(account_?id|namespace_?id|application_?id|deployment_?id)$/i.test(key))fail('hosting identifier in config');visit(v);}};visit(obj);
 }
}
if(errors)process.exit(1);
console.log(`Public-source check passed (${paths.length} tracked files). Tests use synthetic fixtures.`);
