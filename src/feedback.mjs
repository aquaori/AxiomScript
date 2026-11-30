// High-level feedback is an optimization hint, never a proof.
// Native training observes real HIR-derived events; profile identity binds
// source dependencies, selected entries and the exact HIR.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {extractHIR} from './frontend.mjs';
import {compileGraphHIR} from './region-graph.mjs';
import {linkNative} from './pgo.mjs';
export const digestHIR=hir=>createHash('sha256').update(JSON.stringify(hir)).digest('hex');
export const arg=x=>Object.is(x,-0)?'-0':String(x);
export const number=x=>/^[+-]?nan$/i.test(x)?NaN:/^\+?inf(?:inity)?$/i.test(x)?Infinity:/^-inf(?:inity)?$/i.test(x)?-Infinity:Number(x);
function exec(bin,args){const r=spawnSync(bin,args,{encoding:'utf8',timeout:30000,maxBuffer:8*1024*1024});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'feedback training failed');return r.stdout.trim();}
export function readTraining(file){
 const b=fs.readFileSync(file);if(b.length>1024*1024)throw Error('training manifest too large');
 const x=JSON.parse(b);if(x.version!==1||!Array.isArray(x.args)||x.args.length<4||x.args.length>512||x.args.some(a=>!Array.isArray(a)||a.length>64||a.some(v=>typeof v!=='string'||v.length>128||!/^(?:[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|NaN|[+-]?Infinity)$/i.test(v))))throw Error('feedback training requires 4..512 numeric argv arrays');
 return x.args.map(a=>a.map(number));
}
export function parameterProfile(samples){
 if(!samples.length)return [];
 const width=samples[0].length;if(samples.some(x=>x.length!==width))throw Error('inconsistent training arity');
 return Array.from({length:width},(_,i)=>{
  const vals=samples.map(a=>a[i]),good=vals.filter(v=>Number.isInteger(v)&&v>=-2147483648&&v<=2147483647&&!Object.is(v,-0));
  let lo=null,hi=null;
  if(good.length===vals.length){
   // Bucket to power-of-two interval; observed min/max is not a proof.
   // Every selected bound is explicitly enforced in native guards.
   const min=Math.min(...good),max=Math.max(...good);
   lo=min>=0?0:Math.max(-2147483648,-(2**Math.ceil(Math.log2(Math.abs(min)+1))));
   hi=max<0?0:Math.min(2147483647,2**Math.ceil(Math.log2(max+1))-1);
  }
  return {samples:vals.length,i32:good.length,negativeZero:vals.filter(x=>Object.is(x,-0)).length,nonFinite:vals.filter(x=>!Number.isFinite(x)).length,fractional:vals.filter(x=>Number.isFinite(x)&&!Number.isInteger(x)).length,observedMin:good.length?Math.min(...good):null,observedMax:good.length?Math.max(...good):null,lo,hi};
 });
}
export function collectFeedback(file,{entry='run',training,root}={}){
 if(!Array.isArray(training)||training.length<4||training.length>512||training.some(xs=>!Array.isArray(xs)||xs.some(x=>typeof x!=='number')))throw Error('invalid numeric training');
 const hir=extractHIR(file,{entries:[entry],graphNumeric:true}),r=compileGraphHIR(hir,{feedback:true});
 const f=r.functions.find(x=>x.name===entry&&x.exported);if(!f||f.params.some(k=>k!=='num')||f.ret!=='num'||training.some(a=>a.length!==f.params.length))throw Error('feedback v1 requires numeric scalar entry and numeric return');
 const own=!root,dir=root?path.resolve(root):fs.mkdtempSync(path.join(os.tmpdir(),'axs-feedback-'));fs.mkdirSync(dir,{recursive:true});
 const src=path.join(dir,'feedback.c'),bin=path.join(dir,process.platform==='win32'?'feedback.exe':'feedback');
 try{
  const args=f.params.map((_,i)=>'strtod(argv['+(i+1)+'],0)');
  const driver='\n#include <stdio.h>\n#include <inttypes.h>\nint main(int argc,char**argv){if(argc!='+(args.length+1)+')return 2;int st=0;double v=axs_graph_checked_'+entry+'(&st'+(args.length?', '+args.join(','):'')+');if(st)return 3;printf("%.17g\\n",v);for(size_t i=0;i<'+r.feedbackEvents.length+';i++)printf("%" PRIu64 "\\n",axs_feedback_value(i));return 0;}\n';
  fs.writeFileSync(src,r.c+driver);linkNative(['-O2','-fno-fast-math','-ffp-contract=off',src,...(process.platform==='win32'?[]:['-lm'])],bin);
  const counts=r.feedbackEvents.map(()=>0),results=[];
  for(const xs of training){
   const lines=exec(bin,xs.map(arg)).split('\n');if(lines.length!==counts.length+1)throw Error('feedback trace count mismatch');
   results.push(arg(number(lines[0])));
   for(let i=0;i<counts.length;i++){const n=Number(lines[i+1]);if(!Number.isSafeInteger(n)||n<0)throw Error('feedback counter overflow');counts[i]=r.feedbackEvents[i].kind==='peakRows'?Math.max(counts[i],n):Math.min(Number.MAX_SAFE_INTEGER,counts[i]+n);}
  }
  return {version:1,hir:digestHIR(hir),entry,trainingRuns:training.length,trainingDigest:createHash('sha256').update(JSON.stringify(training.map(a=>a.map(arg)))).digest('hex'),functions:[{name:entry,parameters:parameterProfile(training)}],events:r.feedbackEvents.map((e,i)=>({...e,count:counts[i]})),trainingOutputs:results,limits:'Numeric entry value profiles; fixed-shape internal field/alloc/peak-row/branch/loop/call events. No observed lifetime or alias fact is used to remove a safety check. Peak rows guide reservation only.'};
 }finally{if(own)fs.rmSync(dir,{recursive:true,force:true});}
}
export function loadFeedback(file){
 const b=fs.readFileSync(file);if(b.length>8*1024*1024)throw Error('semantic profile too large');const p=JSON.parse(b);
 if(p.version!==1||typeof p.hir!=='string'||!Array.isArray(p.functions)||p.functions.length>4096||!Array.isArray(p.events)||p.events.length>100000)throw Error('invalid semantic profile');
 return p;
}
