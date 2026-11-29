import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {performance} from 'node:perf_hooks';
import {spawnSync} from 'node:child_process';
import {compileIR,linkIR} from '../src/axs.mjs';
import {ts} from '../src/compiler.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-bench-'));
function run(cmd,args){const p=spawnSync(cmd,args,{encoding:'utf8',timeout:120000});if(p.error||p.status!==0)throw Error(p.error?.message||p.stderr||'command failed');return p.stdout.trim();}
const clang=process.env.CLANG||'clang',file=path.resolve('benchmarks/kernels.ts'),reps=250;
function stats(values){const sorted=[...values].sort((a,b)=>a-b);return {median:sorted[Math.floor(sorted.length/2)],min:sorted[0],max:sorted.at(-1),samples:values};}
function measure(fn){for(let i=0;i<12;i++)fn(10000);const times=[];let sum;
  for(let s=0;s<5;s++){sum=0;const t=performance.now();for(let i=0;i<reps;i++)sum+=fn(100000+i%7);times.push(performance.now()-t);}
  return {sum,ms:stats(times)};
}
try{
  const cache=path.join(dir,'proofs.json'),compileTimes=[];
  let t=performance.now();const native=compileIR(file,{cache});compileTimes.push(performance.now()-t);
  const warm=[];for(let i=0;i<3;i++){t=performance.now();compileIR(file,{cache});warm.push(performance.now()-t);}
  const ll=path.join(dir,'axs.ll');fs.writeFileSync(ll,native.llvm);
  const exe=path.join(dir,'axs'),ref=path.join(dir,'reference'),driver=path.resolve('benchmarks/driver.c');
  const flags=['-O2','-fno-fast-math','-ffp-contract=off'];
  run(clang,[...flags,ll,driver,'-o',exe]);run(clang,[...flags,path.resolve('benchmarks/reference.c'),driver,'-o',ref]);
  const wasm=linkIR(compileIR(file,{target:'wasm'}),path.join(dir,'kernel.wasm'),{target:'wasm'});
  const instance=(await WebAssembly.instantiate(fs.readFileSync(wasm))).instance;
  const js=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText).toString('base64'));
  const rows=[];
  for(const name of ['numeric','graph']){
    const v8=measure(js[name]),w=measure(instance.exports[name]);
    const nativeResults=[];
    for(const [label,bin] of [['axs-native',exe],['clang-c',ref]]){
      const times=[];let sum;
      for(let i=0;i<5;i++){const parts=run(bin,[name,String(reps)]).split(/\s+/).map(Number);[sum]=parts;times.push(parts[1]);assert.equal(sum,v8.sum);}
      nativeResults.push({label,sum,ms:stats(times)});
    }
    assert.equal(w.sum,v8.sum);
    rows.push({kernel:name,checksum:v8.sum,results:[...nativeResults,{label:'v8',...v8},{label:'axs-wasm',...w}]});
  }
  const report={version:1,platform:process.platform,arch:process.arch,cpu:os.cpus()[0]?.model,node:process.version,clang:run(clang,['--version']).split('\n')[0],reps,iterations:'100000+i%7',timing:'native/C process CPU clock; V8/WASM wall clock; five samples; no cross-clock speedup claim',reference:'hand scalarized C graph, equal operation order',compileMs:{cold:compileTimes[0],warm:stats(warm)},wasmBytes:fs.statSync(wasm).size,rows};
  fs.mkdirSync('build',{recursive:true});fs.writeFileSync('build/benchmark.json',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
