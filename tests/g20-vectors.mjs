import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';import {ts} from '../src/compiler.mjs';import {compileGraphHIR,compileRegionGraph,linkRegionGraph} from '../src/region-graph.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-vector-')),file=path.join(dir,'source.ts');let checks=0;
const arg=x=>Object.is(x,-0)?'-0':String(x),decode=x=>/^[+-]?nan$/i.test(x)?NaN:/^-inf$/i.test(x)?-Infinity:/^\+?inf$/i.test(x)?Infinity:Number(x);
function run(bin,args){const r=spawnSync(bin,args.map(arg),{encoding:'utf8',timeout:30000,env:{...process.env,ASAN_OPTIONS:'detect_leaks=1:halt_on_error=1',UBSAN_OPTIONS:'halt_on_error=1'}});assert.equal(r.status,0,r.stderr||String(r.error));return r.stdout.trim();}
try{
 const cases=[
 'export function run(n:number):number{const a:number[]=[];for(let i=0;i<n;i++)a.push(i%5);return a.reduce((x,y)=>x+y,0);}',
 'export function run(n:number):number{const a=[n,3,-2];a.push(7);return a.reduce((x,y)=>x-y*2,1);}',
 'export function run(n:number):number{const a:number[]=[];a.push(n);a.push(7);const x=a.pop()??-1;const y=a.pop()??-2;return (a.pop()??x)+y+a.length;}',
 'export function run(n:number):number{const a=[3,7,11];a.push(13);return a[n]??19;}',
 'export function run(n:number):number{const a:number[]=[];for(let i=0;i<n;i++)a.push(i);for(let j=0;j<n-1;j++){const x=a.pop()??0;}return a.length;}',
 'export function run(n:number):number{const a=[n,1,2];a.push(a.length,a.pop()??0,a.length);a.push();a.pop();return a.reduce((x,y)=>x+y,0);}',
 'export function run(n:number):number{const a=[n,1,2];let s=0;for(const x of a){if(x===1)continue;s+=x;if(x===2)break;}return s;}',
 'export function run(n:number):number{const a=[n,1,2];let s=0;for(let x of a){x+=2;s+=x;if(a.length===3)a.push(7);if(x===3)a.pop();}return s+a.length;}',
 'export function run(n:number):number{const a=[n,1,2];for(const x of a){if(x>2)return x+3;}return -1;}',
 'export function run(n:number):number{const a=[n,1,2];let s=0;for(const x of a){for(const y of a){if(y===1)continue;s+=x+y;}}return s;}'
 ];
 for(const [i,s] of cases.entries()){
  fs.writeFileSync(file,s);const ref=(await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'))).run;
  const r=compileRegionGraph(file,{entries:['run'],nativeVectors:true,semanticAudit:true}),bin=linkRegionGraph(r,path.join(dir,'case'+i),{entry:'run'}),san=bin+'-san';run(process.env.CLANG||'clang',['-O1','-fsanitize=address,undefined',bin+'.c','-lm','-o',san]);
  for(const n of [0,1,7,65,1024,-3,0.5,-0,NaN])for(const exe of [bin,san]){assert(Object.is(decode(run(exe,[n])),ref(n)),i+' '+arg(n));checks++;}
 }
 for(const s of ['export function run(n:number):number{const a:number[]=[];a.push(n);const b=a;return b.length;}','export function run(n:number):number{const a:number[]=[];a.push(n);return a.reduce((x,y)=>x+y+n,0);}','export function run(n:number):number{const a:number[]=[];a.push(n);a[n]=2;return a.length;}']){
  fs.writeFileSync(file,s);assert.throws(()=>compileRegionGraph(file,{entries:['run'],nativeVectors:true}));checks++;
 }
 // Dense numeric search and deletion-only splice. Verify JS
 // ToIntegerOrInfinity, SameValueZero versus strict equality, argument
 // evaluation order, and shifted values under sanitizers.
 const searches=[
 'export function run(n:number):number{const a=[-0,0,1,2,1,0/0,1/0,-1/0];return a.indexOf(1,n)*100+(a.includes(0/0,n)?1:0);}',
 'export function run(n:number):number{const a=[0/0,-0,0,1,2];return a.indexOf(n)+(a.includes(n)?10:0);}',
 'export function run(n:number):number{const a=[1,2,3,4,5];a.splice(n,2);let s=0;for(const x of a)s=s*10+x;return s+a.length/10;}',
 'export function run(n:number):number{const a=[1,2,3,4,5];a.splice(1,n);let s=0;for(const x of a)s=s*10+x;return s+a.length/10;}',
 'export function run(n:number):number{const a=[1,2,3,4,5];a.splice(n);return a.reduce((x,y)=>x*10+y,0);}',
 'export function run(n:number):number{const a=[1,2,3,4];a.splice(a.pop()??n,a.pop()??n);const x=a.indexOf(a.pop()??n,a.length-1);return x*100+a.length;}',
 'export function run(n:number):number{const a:number[]=[];for(let i=0;i<100;i++)a.push(i%7);a.splice(n,50);return a.indexOf(5)+a.length*100;}',
 'export function run(n:number):number{const a:number[]=[];a.indexOf(n);a.includes(n);a.splice(n,1/0);return a.indexOf(n)+(a.includes(n)?10:0);}',
 'export function run(n:number):number{const a=[1,2,3,4];for(const x of a){if(x===1)a.splice(0,n);if(x===3)break;}return a.length;}'
 ];
 for(const [i,s] of searches.entries()){
  fs.writeFileSync(file,s);const ref=(await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'))).run;
  const r=compileRegionGraph(file,{entries:['run'],nativeVectors:true,semanticAudit:true}),bin=linkRegionGraph(r,path.join(dir,'search'+i),{entry:'run'}),san=bin+'-san';run(process.env.CLANG||'clang',['-O1','-fsanitize=address,undefined',bin+'.c','-lm','-o',san]);
  for(const n of [0,-0,1,-1,2,-2,5,-5,100,-100,.5,-.5,NaN,Infinity,-Infinity,Number.MAX_VALUE,-Number.MAX_VALUE])for(const exe of [bin,san]){assert(Object.is(decode(run(exe,[n])),ref(n)),i+' search/splice '+arg(n));checks++;}
 }
 for(const body of ['return a.splice(n,1).length;','a.splice(n,0,4);return a.length;','a.splice(n,1);return a[0];','const b=a;return b.indexOf(n);']){
  fs.writeFileSync(file,'export function run(n:number):number{const a=[1,2,3];'+body+'}');assert.throws(()=>compileRegionGraph(file,{entries:['run'],nativeVectors:true,semanticAudit:true}));checks++;
 }
 // Numeric sort: ascending, descending, stable signed-zero ties, large
 // vectors (merge path), NaN rejection and unsupported comparator rejection.
 const sorts=[
 'export function run(n:number):number{const a=[n,3,-2,0];a.sort((a,b)=>a-b);return a[0]*3+a[3];}',
 'export function run(n:number):number{const a=[n,3,-2,0];a.sort((a,b)=>b-a);return a[0]*3+a[3];}',
 'export function run(n:number):number{const a=[n,0,-0,1,-1];a.sort((a,b)=>a-b);return 1/a[2];}',
 'export function run(n:number):number{const a:number[]=[];for(let i=0;i<n;i++)a.push((i*7)%19-9);a.sort((a,b)=>a-b);let s=0;let j=0;for(const x of a){s+=x*j;j++;}return s;}'
 ];
 for(const [i,s] of sorts.entries()){
  fs.writeFileSync(file,s);const ref=(await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'))).run;
  const r=compileRegionGraph(file,{entries:['run'],nativeVectors:true,semanticAudit:true}),bin=linkRegionGraph(r,path.join(dir,'sort'+i),{entry:'run'}),san=bin+'-san';run(process.env.CLANG||'clang',['-O1','-fsanitize=address,undefined',bin+'.c','-lm','-o',san]);
  for(const n of [0,1,7,65,1024,-3,0.5,-0])for(const exe of [bin,san]){assert(Object.is(decode(run(exe,[n])),ref(n)),i+' sort '+arg(n));checks++;}
  if(i<3){const bad=spawnSync(bin,['NaN'],{encoding:'utf8'});assert.notEqual(bad.status,0);assert.match(bad.stderr,/error 4/);checks++;}
 }
 for(const body of ['a.sort((a,b)=>a+b);return 0;','const b=a.sort((a,b)=>a-b);return b[0];','a.sort((a,b)=>a-b);a[0]=1;return a[0];','a.sort((a,b)=>a-b);a.pop();return a[0];']){
  fs.writeFileSync(file,'export function run(n:number):number{const a=[n,3];'+body+'}');assert.throws(()=>compileRegionGraph(file,{entries:['run'],nativeVectors:true}));checks++;
 }
 // Direct forged HIR: reducer edges are real calls, including cycles.
 const bits={op:'num',bits:'0000000000000000'};
 const forged={version:1,functions:[{name:'f',exported:true,params:[{id:0,kind:'num'},{id:1,kind:'num'}],ret:'num',body:[{op:'vec_init',id:2,items:[bits]},{op:'return',value:{op:'vec_reduce',id:2,function:'f',initial:bits}}]}]};
 assert.throws(()=>compileGraphHIR(forged),/recursive/);checks++;
 // CLI semantic and native build must route the same feature flag.
 fs.writeFileSync(file,'export function run(n:number):number{const a=[n,1,2];let s=0;for(const x of a)s+=x;return s;}');
 const cli=path.resolve('src/axs.mjs'),cliBin=path.join(dir,'cli-vec');
 run(process.execPath,[cli,'graph',file,'--native-vectors','on','--entry','run','--out',cliBin]);assert.equal(run(cliBin,[5]),'8');checks++;
 const report=JSON.parse(run(process.execPath,[cli,'semantic',file,'--backend','graph','--native-vectors','on']));
 assert(report.functions.some(f=>f.direct.reads.includes('vector')));checks++;
 const no=spawnSync(process.execPath,[cli,'semantic',file,'--native-vectors','on'],{encoding:'utf8'});assert.notEqual(no.status,0);checks++;
 console.log('G20_VECTOR '+JSON.stringify({checks,negative:15,sortCases:4,searchSpliceCases:9,asanUbsan:true,scope:'dense nonescaping numeric vectors with live-length iteration, ordered variadic push, pure scalar reducer and function-scope release'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
