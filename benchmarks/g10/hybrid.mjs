// Separate end-to-end host/native partition experiment: the dynamic
// application itself is ordinary JS, not falsely labeled native AXS.
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import assert from 'node:assert/strict';import {performance} from 'node:perf_hooks';
import {ts} from '../../src/compiler.mjs';import {buildHybridKernel,bindHybridKernel} from '../../src/hybrid.mjs';import {timing,compare} from '../g4/stats.mjs';
const root=path.resolve('build/g10/hybrid');fs.mkdirSync(root,{recursive:true});
const source='export function run(n:number,k:number):number{let s=0;for(let i=0;i<n;i++){s+=i*k;}return s;}';
const file=path.join(root,'kernel.ts');fs.writeFileSync(file,source);
const ref=(await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'))).run;
const bin=buildHybridKernel(file,path.join(root,'kernel.node'));
function dynamic(f,n,shift){
 const transform=new Function('x','return x+3');let bias=2;eval('bias+=1');
 let sum=0,prev=null;const map=new Map();
 for(let i=0;i<n;i++){
  const a={v:i%17,next:prev},b={v:i%13,next:a,extra:i};a.next=b;prev=i%7===0?a:null;map.set(i%31,a);
  const k=shift&&i%3!==0?String(i%11):i%11;sum+=f(200+i%7,k);
  try{if(i%13===0)throw Error('x');sum+=transform(map.get(i%31).next.v)+bias;}catch(e){sum+=e.message.length;}
 }
 return sum+(prev!==null?prev.v:0);
}
const train=bindHybridKernel(bin,ref);for(const n of [31,41,67,97])assert.equal(dynamic(train.fn,n,false),dynamic(ref,n,false));
const rows=[];
for(const shift of [false,true]){
 const host=bindHybridKernel(bin,ref,{trainingProfile:{native:0,host:100}}),hybrid=bindHybridKernel(bin,ref,{trainingProfile:train.stats});
 const variants={v8:ref,hostGuard:host.fn,hybrid:hybrid.fn},samples=Object.fromEntries(Object.keys(variants).map(k=>[k,[]])),keys=Object.keys(variants),expected=dynamic(ref,5000,shift);
 for(let p=0;p<3;p++)for(let j=0;j<keys.length;j++){const k=keys[(p+j)%keys.length],vals=[];for(let i=0;i<20;i++){const t=performance.now(),v=dynamic(variants[k],5000,shift),dt=performance.now()-t;assert.equal(v,expected);if(i>=8)vals.push(dt);}samples[k].push(vals);}
 const results=Object.fromEntries(keys.map(k=>[k,timing(samples[k])])),row={shift,results,comparison:compare(results.v8,results.hybrid),native:hybrid.stats.native,host:hybrid.stats.host,expected};
 rows.push(row);console.log('G10_HYBRID '+JSON.stringify({shift,native:row.native,host:row.host,ratio:row.comparison.ratio,ms:Object.fromEntries(keys.map(k=>[k,results[k].medianMs]))}));
}
fs.writeFileSync(path.join(root,'report.json'),JSON.stringify({cpu:os.cpus()[0]?.model,training:train.stats,rows,limits:'Host V8 executes eval/new Function, cyclic object graph, Map and exceptions. Only explicit pure scalar kernel compiled. Timing clusters are rounds in one Node process, not independent processes; exploratory.'},null,2)+'\n');
