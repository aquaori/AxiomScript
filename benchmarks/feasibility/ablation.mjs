// Controlled experimental ablation; no changes to production AXS compiler.
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';
import {compileIR} from '../../src/axs.mjs';
const dir=path.resolve('build/feasibility/ablation');fs.mkdirSync(dir,{recursive:true});
const write=(name,s)=>{const p=path.join(dir,name);fs.writeFileSync(p,s);return p;};
const cmd=(bin,args)=>{const p=spawnSync(bin,args,{encoding:'utf8',timeout:120000});if(p.error||p.status!==0)throw Error(p.error?.message||p.stderr||p.stdout);return p.stdout.trim();};
const clang=process.env.CLANG||'clang',flags=['-O3','-fno-fast-math','-ffp-contract=off'];
const file=write('owned.ts','export function run(n:number):number{let s=0;for(let i=0;i<n;i++){let len=64;if(i>n/2){len=96;}const a=new Float64Array(len);for(let j=0;j<a.length;j++){a[j]=i+j;}for(let j=a.length-1;j>=0;j--){s+=(a[j]??0)*0.25;}}return s;}');
const result=compileIR(file,{memory:'heap',induction:false,zeroElision:false});const count=(result.llvm.match(/store volatile double/g)||[]).length;assert(count>0);
const plain=result.llvm.replaceAll('store volatile double','store double');
const driver=write('driver.c','#define _POSIX_C_SOURCE 200809L\n#include <stdio.h>\n#include <stdlib.h>\n#include <time.h>\nextern double axs_fn_run(double);\nstatic double now(){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec*1000.0+t.tv_nsec/1000000.0;}\nint main(int argc,char **argv){if(argc!=4)return 2;double n=atof(argv[1]);int warm=atoi(argv[2]),samples=atoi(argv[3]);for(int j=0;j<warm+samples;j++){double t=now();double v=axs_fn_run(n+j%7);printf("%.17g %.9g\\n",v,now()-t);}return 0;}');
const bins={};
function build(name,source){const p=path.join(dir,name);cmd(clang,[...flags,source,driver,'-o',p]);bins[name]=p;}
build('axs-original',write('original.ll',result.llvm));build('axs-nonvolatile',write('nonvolatile.ll',plain));
const plans={};
for(const [label,memory,induction,zeroElision] of [['axs-stack-only','auto',false,false],['axs-integer-only','heap',true,false],['axs-combined','auto',true,false],['axs-zero-only','heap',false,true],['axs-stack-zero','auto',false,true],['axs-integer-zero','heap',true,true],['axs-full','auto',true,true]]){
 const r=compileIR(file,{memory,induction,zeroElision});
 plans[label]={plan:r.memory_plan,zeroStores:(r.llvm.match(/store volatile double/g)||[]).length,integerComparisons:(r.llvm.match(/icmp (?:slt|sge) i32 %i/g)||[]).length,checkedLoads:(r.llvm.match(/^own_load[0-9]+:/gm)||[]).length,checkedStores:(r.llvm.match(/^own_store[0-9]+:/gm)||[]).length};
 assert.equal(plans[label].integerComparisons,induction?2:0,label);
 assert.equal(plans[label].zeroStores,zeroElision?0:1,label);
 assert.equal(r.memory_plan.functions[0].heap_sites,memory==='heap'?1:0,label);
 build(label,write(label+'.ll',r.llvm));
}
// C references: the algorithm has a known 96-element maximum and writes all
// elements before first read. Reusable stack buffer changes allocation and
// initialization separately; both are manually supplied hypotheses, not AXS.
const common='#include <stdlib.h>\n#include <string.h>\n';
const body='for(int j=0;j<len;j++)a[j]=i+j;for(int j=len-1;j>=0;j--)s+=a[j]*.25;';
const c=(before,after)=>common+'double axs_fn_run(double n){double s=0;for(double i=0;i<n;i++){int len=i>n/2?96:64;'+before+body+after+'}return s;}';
build('c-heap-zero',write('heap.c',c('double *a=calloc(len,sizeof(double));if(!a)abort();','free(a);')));
build('c-stack-zero',write('stack-zero.c',c('double a[96];memset(a,0,(size_t)len*sizeof(double));','')));
build('c-stack-overwrite',write('stack-overwrite.c',c('double a[96];','')));
function parse(s){return s.split('\n').map(l=>l.split(/\s+/).map(Number));}
function oracle(n){let s=0;for(let i=0;i<n;i++){const a=new Float64Array(i>n/2?96:64);for(let j=0;j<a.length;j++)a[j]=i+j;for(let j=a.length-1;j>=0;j--)s+=(a[j]??0)*.25;}return s;}
for(const n of [0,1,2,3,100,12000,-1,NaN,1.5])for(const [name,p] of Object.entries(bins)){const v=parse(cmd(p,[String(n),'0','1']))[0][0];assert.equal(v,oracle(n),name+' n='+n);}
const raw=Object.fromEntries(Object.keys(bins).map(k=>[k,[]])),names=Object.keys(bins);
for(let r=0;r<3;r++)for(let k=0;k<names.length;k++){const name=names[(k+r)%names.length];const values=parse(cmd(bins[name],['12000','12','40']));assert.equal(values.length,52);for(let j=0;j<values.length;j++)assert.equal(values[j][0],oracle(12000+j%7));raw[name].push(values.slice(12).map(x=>x[1]));}
const summary=Object.fromEntries(Object.entries(raw).map(([k,v])=>{const s=v.flat().sort((a,b)=>a-b);return [k,{medianMs:(s[59]+s[60])/2,p95Ms:s[113],p99Ms:s[118]}];}));
const report={cpu:os.cpus()[0]?.model,clang:cmd(clang,['--version']).split('\n')[0],volatileStoreSites:count,summary,raw,plans,notes:'Heap/no induction is original baseline; stack, induction and initialization switches form a 2x2x2 ablation. Nonvolatile remains text-only experimental; C stack variants manual and may be optimized identically by Clang; all results checked; timings not proof of general equivalence.'};
write('report.json',JSON.stringify(report,null,2)+'\n');console.log('AXS_ABLATION '+JSON.stringify({cpu:report.cpu,clang:report.clang,volatileStoreSites:count,summary,plans}));
