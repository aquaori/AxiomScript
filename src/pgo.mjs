// Explicit native LLVM PGO: instrument, train, merge, rebuild.
// No profile data can bypass semantic checks, no fast-math flags.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const digest=s=>createHash('sha256').update(s).digest('hex');
function run(bin,args,env=process.env,timeout=120000){
 const r=spawnSync(bin,args,{encoding:'utf8',env,timeout,maxBuffer:8*1024*1024});
 if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'exit '+r.status+' from '+bin);
 return {stdout:r.stdout,stderr:r.stderr};
}
export function linkNative(flags,out,{pgoTrain,projectOutput=s=>s}={}){
 const clang=process.env.CLANG||'clang';
 if(!pgoTrain){run(clang,[...flags,'-o',out]);return;}
 const bytes=fs.readFileSync(pgoTrain);if(bytes.length>1024*1024)throw Error('PGO training manifest too large');
 const manifest=JSON.parse(bytes);
 if(manifest?.version!==1||!Array.isArray(manifest.args)||!manifest.args.length||manifest.args.length>512||manifest.args.some(xs=>!Array.isArray(xs)||xs.length>64||xs.some(x=>typeof x!=='string'||x.length>256||x.includes('\0'))))throw Error('PGO manifest requires version 1 and 1..512 argv string arrays');
 const version=run(clang,['--version']).stdout.split('\n')[0],major=version.match(/clang version (\d+)/)?.[1];
 let profdata=process.env.LLVM_PROFDATA;
 if(!profdata){for(const candidate of [major&&'llvm-profdata-'+major,'llvm-profdata'].filter(Boolean)){try{run(candidate,['--version']);profdata=candidate;break;}catch{}}}
 if(!profdata)throw Error('matching llvm-profdata required');
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'axs-pgo-'));
 const start=Date.now();
 try{
  const bin=path.join(tmp,process.platform==='win32'?'train.exe':'train'),profile=path.join(tmp,'merged.profdata'),dir=path.join(tmp,'profiles');fs.mkdirSync(dir);
  run(clang,[...flags,'-fprofile-generate='+dir,'-o',bin]);
  const expected=manifest.args.map(xs=>projectOutput(run(bin,xs,{...process.env,LLVM_PROFILE_FILE:path.join(dir,'run-%p-%m.profraw')},30000).stdout));
  const raws=fs.readdirSync(dir).filter(x=>x.endsWith('.profraw')).map(x=>path.join(dir,x));if(!raws.length)throw Error('PGO instrumentation produced no profile');
  run(profdata,['merge','-output='+profile,...raws]);
  const optimized=run(clang,[...flags,'-fprofile-use='+profile,'-Werror=profile-instr-out-of-date','-o',out]);
  for(let i=0;i<manifest.args.length;i++)if(projectOutput(run(out,manifest.args[i],process.env,30000).stdout)!==expected[i])throw Error('PGO changed training output '+i);
  fs.writeFileSync(out+'.pgo.json',JSON.stringify({version:1,mode:'llvm-ir-instrumentation',clang:version,trainingDigest:digest(bytes),profileDigest:digest(fs.readFileSync(profile)),trainingRuns:manifest.args.length,rawProfiles:raws.length,elapsedMs:Date.now()-start,diagnostics:optimized.stderr,semanticBoundary:'Training output check only; independent holdout tests required. No relaxed FP flags.'},null,2)+'\n');
 }catch(e){fs.rmSync(out,{force:true});throw e;}finally{fs.rmSync(tmp,{recursive:true,force:true});}
}
