import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {compileRegionGraph} from '../src/region-graph.mjs';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'axs-g26-factory-'));
const write=(p,s)=>{fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,s);return p;};
write(path.join(root,'factory.js'),`export default shuffler(Math.random);
export function shuffler(random){return function shuffle(array,i0=0,i1=array.length){let m=i1-(i0=+i0);while(m){const i=random()*m--|0,t=array[m+i0];array[m+i0]=array[i+i0];array[i+i0]=t;}return array;};}
`);
const entry=write(path.join(root,'entry.ts'),`import {shuffler as f} from "./factory.js";
export function run(n:number):number{let sum=0;for(let i=0;i<n;i++)sum+=f(()=>0.25)([i%11,2,3,4])[0];return sum;}
`);
const out=compileRegionGraph(entry,{entries:['run'],inferJS:true,denseArrays:true,referenceLoops:true,nativeBitwise:true});
assert.match(out.c,/axs_graph_checked_run/);let checks=1;
const escape=write(path.join(root,'escape.ts'),`function factory(cb:(x:number)=>number){return function(x:number){return cb(x)}} export function run(n:number):number{const f=factory(x=>x+1); return n;}`);
assert.throws(()=>compileRegionGraph(escape,{entries:['run'],denseArrays:true,referenceLoops:true}),/unsupported|initializer|function|callback specialization/);checks++;
const effect=write(path.join(root,'effect.ts'),`let x=0; function factory(cb:(x:number)=>number){x++;return function(y:number){return cb(y)}} export function run(n:number):number{return factory(x=>x+1)(n);}`);
assert.throws(()=>compileRegionGraph(effect,{entries:['run'],denseArrays:true,referenceLoops:true}),/factory|top-level|unsupported/);checks++;
console.log('G26_CLOSED_FACTORY '+JSON.stringify({checks,scope:'single-return closed factory creation; immediate nonescaping specialization; reference helper array mutation; escaping/effectful factories rejected'}));
