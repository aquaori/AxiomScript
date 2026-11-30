import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';import {ts} from '../src/compiler.mjs';import {compileRegionGraph,linkRegionGraph} from '../src/region-graph.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-vector-')),file=path.join(dir,'source.ts');let checks=0;
const arg=x=>Object.is(x,-0)?'-0':String(x),decode=x=>/^[+-]?nan$/i.test(x)?NaN:/^-inf$/i.test(x)?-Infinity:/^\+?inf$/i.test(x)?Infinity:Number(x);
function run(bin,args){const r=spawnSync(bin,args.map(arg),{encoding:'utf8',timeout:30000,env:{...process.env,ASAN_OPTIONS:'detect_leaks=1:halt_on_error=1',UBSAN_OPTIONS:'halt_on_error=1'}});assert.equal(r.status,0,r.stderr||String(r.error));return r.stdout.trim();}
try{
 const cases=[
 'export function run(n:number):number{const a:number[]=[];for(let i=0;i<n;i++)a.push(i%5);return a.reduce((x,y)=>x+y,0);}',
 'export function run(n:number):number{const a=[n,3,-2];a.push(7);return a.reduce((x,y)=>x-y*2,1);}',
 'export function run(n:number):number{const a:number[]=[];a.push(n);a.push(7);const x=a.pop()??-1;const y=a.pop()??-2;return (a.pop()??x)+y+a.length;}',
 'export function run(n:number):number{const a=[3,7,11];a.push(13);return a[n]??19;}',
 'export function run(n:number):number{const a:number[]=[];for(let i=0;i<n;i++)a.push(i);for(let j=0;j<n-1;j++){const x=a.pop()??0;}return a.length;}'
 ];
 for(const [i,s] of cases.entries()){
  fs.writeFileSync(file,s);const ref=(await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'))).run;
  const r=compileRegionGraph(file,{entries:['run'],nativeVectors:true,semanticAudit:true}),bin=linkRegionGraph(r,path.join(dir,'case'+i),{entry:'run'}),san=bin+'-san';run(process.env.CLANG||'clang',['-O1','-fsanitize=address,undefined',bin+'.c','-lm','-o',san]);
  for(const n of [0,1,7,65,1024,-3,0.5,-0,NaN])for(const exe of [bin,san]){assert(Object.is(decode(run(exe,[n])),ref(n)),i+' '+arg(n));checks++;}
 }
 for(const s of ['export function run(n:number):number{const a:number[]=[];a.push(n);const b=a;return b.length;}','export function run(n:number):number{const a:number[]=[];a.push(n);return a.reduce((x,y)=>x+y+n,0);}','export function run(n:number):number{const a:number[]=[];a.push(n);a[n]=2;return a.length;}']){
  fs.writeFileSync(file,s);assert.throws(()=>compileRegionGraph(file,{entries:['run'],nativeVectors:true}));checks++;
 }
 console.log('G20_VECTOR '+JSON.stringify({checks,negative:3,asanUbsan:true,scope:'dense nonescaping numeric vectors with pure scalar reducer and function-scope release'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
