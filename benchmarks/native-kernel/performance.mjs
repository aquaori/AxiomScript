// Hot scalar-kernel throughput study. Same frozen input cycle, same
// arithmetic checksum, same call count; no JS or native startup included.
// All three process clusters are independent; native driver uses C ABI
// directly. This is NOT end-to-end SDK/host throughput.
import fs from 'node:fs';import path from 'node:path';import {spawnSync} from 'node:child_process';import assert from 'node:assert/strict';import {timing,compare} from '../g4/stats.mjs';
export function measureKernel({dir,backend,result,inputs,expected}){
 const repeats=4096,warmup=8,samples=12,processes=3;
 const invoke=(bin,args)=>{const r=spawnSync(bin,args,{encoding:'utf8',timeout:90000,maxBuffer:8*1024*1024});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'exit '+r.status);return r.stdout.trim();};
 let checksum=0;for(let i=0;i<repeats;i++)checksum+=expected[i%inputs.length];
 if(!Number.isFinite(checksum))throw Error('nonfinite benchmark checksum');
 const checked=backend==='graph'||result.checked_native,sym=backend==='graph'?'axs_graph_checked_run':checked?'axs_checked_run':'axs_fn_run';
 const c=path.join(dir,'kernel-perf.c'),driver=path.join(dir,'perf-driver.c'),exe=path.join(dir,'perf-native'),js=path.join(dir,'perf.mjs');
 const src=backend==='cir'?path.join(dir,'kernel-perf.ll'):c;fs.writeFileSync(src,backend==='cir'?result.llvm:result.c);
 fs.writeFileSync(driver,'#define _POSIX_C_SOURCE 200809L\n#include <stdio.h>\n#include <stdint.h>\n#include <time.h>\nextern double '+sym+'('+(checked?'int32_t*,':'')+'double);\nstatic double now(void){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec*1000.0+t.tv_nsec/1000000.0;}\nint main(void){volatile double inputs[]={'+inputs.map(String).join(',')+'};for(int p=0;p<'+(warmup+samples)+';p++){double sum=0,t=now();for(int i=0;i<'+repeats+';i++){'+(checked?'int32_t st=0;double v='+sym+'(&st,inputs[i%'+inputs.length+']);if(st)return 3;':'double v='+sym+'(inputs[i%'+inputs.length+']);')+'sum+=v;}double elapsed=now()-t;printf("%.17g %.12g\\n",sum,elapsed);}return 0;}\n');
 invoke(process.env.CLANG||'clang',['-O3','-fno-fast-math','-ffp-contract=off',src,driver,'-lm','-o',exe]);
 fs.writeFileSync(js,'import {run} from "./oracle.mjs";import {performance} from "node:perf_hooks";const inputs='+JSON.stringify(inputs)+';for(let p=0;p<'+(warmup+samples)+';p++){let sum=0,t=performance.now();for(let i=0;i<'+repeats+';i++)sum+=run(inputs[i%inputs.length]);console.log(sum+" "+(performance.now()-t));}\n');
 const raw={v8:[],axs:[]};
 for(let p=0;p<processes;p++)for(const engine of p%2?['axs','v8']:['v8','axs']){
  const lines=invoke(engine==='axs'?exe:process.execPath,engine==='axs'?[]:[js]).split('\n').map(l=>l.split(/\s+/).map(Number));
  assert.equal(lines.length,warmup+samples);assert(lines.every(x=>Object.is(x[0],checksum)),'performance checksum mismatch');raw[engine].push(lines.slice(warmup).map(x=>x[1]));
 }
 const v8=timing(raw.v8),axs=timing(raw.axs);return {protocol:{repeats,warmup,samples,processes,scope:'hot direct native C ABI vs V8; no startup/FFI'},v8,axs,comparison:compare(v8,axs)};
}
