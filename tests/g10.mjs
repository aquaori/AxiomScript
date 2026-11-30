import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {spawnSync} from 'node:child_process';
import {compileIR,linkIR} from '../src/axs.mjs';import {compileRegionGraph,linkRegionGraph} from '../src/region-graph.mjs';
import {collectFeedback,parameterProfile,arg,number} from '../src/feedback.mjs';import {buildHybridKernel,bindHybridKernel} from '../src/hybrid.mjs';
import {ts} from '../src/compiler.mjs';
import {feedbackBuild} from '../src/feedback-build.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-g10-')),file=path.join(dir,'source.ts');
const write=s=>fs.writeFileSync(file,s);
const oracle=async s=>(await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'))).run;
const exec=(bin,x)=>{const r=spawnSync(bin,x.map(arg),{encoding:'utf8',timeout:30000,env:{...process.env,ASAN_OPTIONS:'detect_leaks=1:halt_on_error=1',UBSAN_OPTIONS:'halt_on_error=1'}});assert.equal(r.status,0,r.stderr||String(r.error));return number(r.stdout.trim());};
let checks=0;
function check(bin,ref,inputs){for(const xs of inputs){assert(Object.is(exec(bin,xs),ref(...xs)),JSON.stringify(xs));checks++;}}
try{
 const training=[[65,1],[81,3],[97,5],[113,7]],inputs=[[0,0],[5,3],[71,2],[102,6],[200,-1],[200,0.5],[100,-0],[100,NaN],[100,Infinity],[100,2147483648],[100,-2147483649]];
 const cases=[
 'export function run(n:number,k:number):number{let s=0;for(let i=0;i<n;i++){s+=(k*7+i%13)%17;}return s;}',
 'export function run(n:number,k:number):number{let s=0;let x=k;for(let i=0;i<n;i++){x=((x^i)>>>1)+7;s+=(x&31)+(k>>>2);}return s;}',
 'export function run(n:number,k:number):number{let s=0;let x=k;const f=(v:number)=>v*3+x;for(let i=0;i<n;i++){x=(k+i)%17;s+=f(i);}return s;}',
 'export function run(n:number,k:number):number{let s=0;for(let i=0;i<n;i++){if(i%3===0)continue;for(let j=0;j<5;j++){if(j>i%7)break;s+=k+j;}}return s;}',
 'export function run(n:number,k:number):number{let s=0;for(let i=0;i<n;i++){const p={a:i+k,b:i+1,c:i+2,d:i+3,e:i+4,f:i+5};s+=p.a;if(k<0){s+=p.b+p.c+p.d+p.e+p.f;}else{for(let j=0;j<4;j++){s+=p.a;}}}return s;}',
 'interface R{x:number;next:R|null} export function run(n:number,k:number):number{let h:R|null=null;for(let i=0;i<n;i++){h={x:i+k,next:h};}let s=0;while(h!==null){s+=h.x;h=h.next;}return s;}'
 ];
 for(const [i,s] of cases.entries()){
  write(s);const ref=await oracle(s),profile=collectFeedback(file,{training});
  assert.deepEqual(profile.trainingOutputs,training.map(xs=>arg(ref(...xs))));assert(profile.events.some(e=>e.kind==='loopIteration'&&e.count>0));
  assert.equal(profile.functions[0].parameters[1].lo,0);assert.equal(profile.functions[0].parameters[1].hi,7);
  if(i===4)assert(profile.events.some(e=>e.kind==='read'&&e.count>0));
  if(i===2)assert(profile.events.some(e=>e.kind==='inlineCall'&&e.count>64));
  if(i===5)assert(profile.events.some(e=>e.kind==='peakRows'&&e.count===113));
  const r=compileRegionGraph(file,{entries:['run'],integerStorage:true,guardedIntegers:true,semanticProfile:profile});
  assert(r.functions.find(f=>f.name==='run').feedbackRanges.length===2);
  if(i===3)assert(r.functions.find(f=>f.name==='run').fastCertifiedLoops>=2);
  if(i===4)assert(r.functions.find(f=>f.name==='run').schemas.some(x=>x.layout==='soa'));
  if(i===2)assert(r.functions.find(f=>f.name==='run').profileHotCalls.some(x=>x.startsWith('__axs_closure_')));
  if(i===5)assert(r.functions.find(f=>f.name==='run').profileCapacity.some(([,n])=>n>=113));
  const bin=linkRegionGraph(r,path.join(dir,'profile-'+i),{entry:'run'});check(bin,ref,inputs);
  const san=bin+'-san',c=spawnSync(process.env.CLANG||'clang',['-O1','-fsanitize=address,undefined',bin+'.c','-lm','-o',san],{encoding:'utf8'});assert.equal(c.status,0,c.stderr);check(san,ref,inputs);
  assert.throws(()=>compileRegionGraph(file,{entries:['run'],integerStorage:true,guardedIntegers:true,semanticProfile:{...profile,hir:'0'.repeat(64)}}),/profile mismatch/);
  const forged=structuredClone(profile);forged.functions[0].parameters[1].lo=-1e30;const safe=compileRegionGraph(file,{entries:['run'],integerStorage:true,guardedIntegers:true,semanticProfile:forged});assert.equal(safe.functions.find(f=>f.name==='run').feedbackRanges.length,1);
  if(i===2){const cir=compileIR(file,{entries:['run'],scalarInline:true});assert(cir.scalarInlined>0);check(linkIR(cir,path.join(dir,'closure'),{entry:'run',opt:'3'}),ref,inputs);}
 }
 // Exact integer facts may not round 2^53+1 back into the proven range.
 const edgeCases=['export function run(n:number,k:number):number{let x=9007199254740992;let y=x+1;return y-x;}','export function run(n:number,k:number):number{let x=9007199254740991;let y=x+2;let z=y-x;return z;}','export function run(n:number,k:number):number{let s=0;for(let i=0;i<n;i++){if(i%3===0)continue;for(let j=0;j<7;j++){if(j>i%5)break;s+=k+j;}}return s;}'];
 for(const [i,s] of edgeCases.entries()){write(s);const ref=await oracle(s),p=collectFeedback(file,{training});for(const [j,o] of [{integerStorage:true},{integerStorage:true,guardedIntegers:true,semanticProfile:p}].entries()){const r=compileRegionGraph(file,{entries:['run'],...o});check(linkRegionGraph(r,path.join(dir,'edge-exact-'+i+'-'+j),{entry:'run'}),ref,inputs);}}
 assert.equal(parameterProfile([[NaN],[1],[2],[-0]])[0].i32,2);
 write(cases[0]);const fb=feedbackBuild(file,path.join(dir,'feedback-build'),{entry:'run',training});assert(fb.report.profile);assert(fb.report.trials.some(x=>x.validated));check(fb.out,await oracle(cases[0]),inputs);
 // Dynamic JS is executed by the real host, with an explicit pure numeric
 // kernel boundary. Host type mismatch, closures, eval, Map and cyclic
 // references preserve ordinary JS semantics; no native coverage claim.
 const s='export function run(n:number,k:number):number{let s=0;for(let i=0;i<n;i++){s+=i*k;}return s;}';
 write(s);const ref=await oracle(s),bin=buildHybridKernel(file,path.join(dir,'hybrid.node')),h=bindHybridKernel(bin,ref);
 const dynamic=(f)=>{const a={v:2},b={v:3};a.next=b;b.next=a;const map=new Map([[a,b],[b,a]]);const inc=new Function('x','return x+1');let local=4;eval('local+=2');let z=0;try{throw new Error('test');}catch(e){z=e.message.length;}return f(100,2)+f(3,'4')+inc(map.get(a).v)+local+z+(b.next===a?1:0);};
 assert.equal(dynamic(h.fn),dynamic(ref));assert.equal(h.stats.native,1);assert.equal(h.stats.host,1);
 write('export function run(n:number,k:number):number{const a=new Float64Array(n);a[0]=k;return a[0]??0;}');assert.throws(()=>buildHybridKernel(file,path.join(dir,'bad.node')),/rejects/);
 console.log('G10_TEST '+JSON.stringify({checks,profileIdentity:true,forgedBounds:true,shiftFallback:true,scalarInline:true,hybridHost:true,hybridNativeCalls:h.stats.native,hybridHostCalls:h.stats.host}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
