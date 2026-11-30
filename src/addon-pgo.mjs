// Optional LLVM IR PGO for shared native modules, not enabled by O2/O3.
// Train in an isolated Node process, merge raw profiles, relink and check
// exact scalar output. A failed profile build leaves the ordinary addon.
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';import {createHash} from 'node:crypto';
function run(bin,args,env=process.env){const r=spawnSync(bin,args,{encoding:'utf8',env,timeout:90000,maxBuffer:8*1024*1024});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'exit '+r.status);return r.stdout.trim();}
export function profileAddon(bin,out,{backend,opt='3',entry,samples,kinds}){
 const headers=[process.env.AXS_NODE_INCLUDE,path.resolve(path.dirname(process.execPath),'../include/node'),'/usr/include/node','/usr/local/include/node'].filter(Boolean).find(d=>fs.existsSync(path.join(d,'node_api.h')));if(!headers)throw Error('Node headers missing');
 const clang=process.env.CLANG||'clang',version=run(clang,['--version']),major=version.match(/clang version (\d+)/)?.[1];
 let tool=process.env.LLVM_PROFDATA;
 if(!tool)for(const name of [major&&'llvm-profdata-'+major,'llvm-profdata'].filter(Boolean)){try{run(name,['--version']);tool=name;break;}catch{}}
 if(!tool)throw Error('llvm-profdata missing');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'axs-addon-pgo-')),instrumented=path.join(root,'train.node'),prof=path.join(root,'merged.profdata');
 const flags=['-O'+opt,'-fno-fast-math','-ffp-contract=off','-shared','-fPIC','-DNAPI_VERSION=8','-I',headers,...(backend==='cir'?[bin+'.ll',bin+'.wrapper.c']:[bin+'.c']),'-lm',...(process.platform==='darwin'?['-undefined','dynamic_lookup']:[])];
 const driver='const m=require(process.argv[1]),f=m[process.argv[2]],d=JSON.parse(process.argv[3]),k=JSON.parse(process.argv[4]);let a=[];for(let j=0;j<32;j++)for(const s of d){const v=f(...s.map((x,i)=>k[i]==="num"?Number(x):x));if(j===0)a.push(typeof v==="boolean"?v:Object.is(v,-0)?"-0":String(v));}console.log(JSON.stringify(a));';
 const argv=p=>['-e',driver,p,entry,JSON.stringify(samples),JSON.stringify(kinds)];
 try{
  const expected=run(process.execPath,argv(bin));
  run(clang,[...flags,'-fprofile-generate='+root,'-o',instrumented]);
  const actual=run(process.execPath,argv(instrumented),{...process.env,LLVM_PROFILE_FILE:path.join(root,'run-%p-%m.profraw')});if(actual!==expected)throw Error('instrumented addon output mismatch');
  const raws=fs.readdirSync(root).filter(x=>x.endsWith('.profraw')).map(x=>path.join(root,x));if(!raws.length)throw Error('no addon PGO profile');
  run(tool,['merge','-output='+prof,...raws]);run(clang,[...flags,'-fprofile-use='+prof,'-Werror=profile-instr-out-of-date','-o',out]);
  if(run(process.execPath,argv(out))!==expected)throw Error('PGO addon output mismatch');
  const report={version:1,trainingSamples:samples.length,rawProfiles:raws.length,profileDigest:createHash('sha256').update(fs.readFileSync(prof)).digest('hex')};fs.writeFileSync(out+'.pgo.json',JSON.stringify(report,null,2)+'\n');return report;
 }catch(e){fs.rmSync(out,{force:true});throw e;}finally{fs.rmSync(root,{recursive:true,force:true});}
}
