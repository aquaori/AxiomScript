import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {createRequire} from 'node:module';import {performance} from 'node:perf_hooks';import {compileIR} from '../../src/axs.mjs';import {linkAddon} from '../../src/addon.mjs';import {timing,compare} from '../g4/stats.mjs';
const root=path.resolve('build/g12-g14/soa');fs.mkdirSync(root,{recursive:true});const file=path.join(root,'source.ts'),require=createRequire(import.meta.url);
fs.writeFileSync(file,'export function run(x:number,y:number,z:number):number{return (x*y+z)*(x-z)+y*y;}');
const r=compileIR(file,{entries:['run'],batch:true});assert(r.batch_exports[0].soa);const mod=require(linkAddon(r,path.join(root,'kernel.node'),{opt:'3'})),rows=[];
for(const n of [4096,65536,524288]){
 const x=Float64Array.from({length:n},(_,i)=>i%97-48),y=Float64Array.from({length:n},(_,i)=>i%43-21),z=Float64Array.from({length:n},(_,i)=>i%17-8),a=new Float64Array(n*3),out=new Float64Array(n),expected=new Float64Array(n);
 x.set([-0,NaN,Infinity,-Infinity]);const pack=()=>{for(let i=0;i<n;i++){a[i*3]=x[i];a[i*3+1]=y[i];a[i*3+2]=z[i];}};pack();
 for(let i=0;i<n;i++)expected[i]=(x[i]*y[i]+z[i])*(x[i]-z[i])+y[i]*y[i];
 const engines={v8:()=>{for(let i=0;i<n;i++)out[i]=(x[i]*y[i]+z[i])*(x[i]-z[i])+y[i]*y[i];},aos:()=>mod.run_batch(a,out),soa:()=>mod.run_soa(x,y,z,out),packAos:()=>{pack();mod.run_batch(a,out);}};
 const keys=Object.keys(engines),raw=Object.fromEntries(keys.map(k=>[k,[]]));for(const f of Object.values(engines)){f();assert(out.every((v,i)=>Object.is(v,expected[i])));}
 assert.throws(()=>mod.run_soa(x,y,z,x));assert.throws(()=>mod.run_soa(x.subarray(1),y,z,out));
 for(let p=0;p<3;p++)for(let j=0;j<keys.length;j++){const k=keys[(p+j)%keys.length],a=[];for(let w=0;w<20;w++){const t=performance.now();engines[k]();if(w>=8)a.push(performance.now()-t);}assert(out.every((v,i)=>Object.is(v,expected[i])));raw[k].push(a);}
 const stats=Object.fromEntries(Object.entries(raw).map(([k,v])=>[k,timing(v)])),row={n,ms:Object.fromEntries(Object.entries(stats).map(([k,v])=>[k,v.medianMs])),soaVsAos:compare(stats.aos,stats.soa).ratio,soaVsV8:compare(stats.v8,stats.soa).ratio,soaVsPack:compare(stats.packAos,stats.soa).ratio};rows.push(row);console.log('G13_SOA '+JSON.stringify(row));
}
fs.writeFileSync(path.join(root,'report.json'),JSON.stringify({rows,limits:'resident SoA vs resident AoS and explicit packing, same-process rotated rounds; no fast math; not arbitrary reduction vectorization'},null,2)+'\n');
