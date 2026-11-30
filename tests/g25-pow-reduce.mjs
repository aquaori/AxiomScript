import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {compileIR,linkIR,invoke} from '../src/axs.mjs';import {linkAddon} from '../src/addon.mjs';import {interpret} from '../src/interpret.mjs';import {createRequire} from 'node:module';import {pathToFileURL} from 'node:url';
import {ts} from '../src/compiler.mjs';import {compileGraphHIR,compileRegionGraph,linkRegionGraph} from '../src/region-graph.mjs';import {nativePowC} from '../src/native-pow.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-pow-reduce-')),file=path.join(dir,'source.ts');
const clang=process.env.CLANG||'clang';
function run(cmd,args,opts={}){const r=spawnSync(cmd,args,{maxBuffer:32<<20,...opts});assert.equal(r.status,0,String(r.stderr));return r.stdout;}
let checks=0;
try{
 fs.writeFileSync(file,'export function run(x:number,y:number):number{return x**y;}');
 const graph=compileRegionGraph(file,{entries:['run'],semanticAudit:true});
 const c=path.join(dir,'graph.c'),exe=path.join(dir,'graph');
 fs.writeFileSync(c,graph.c+'\n#include <stdio.h>\nint main(void){double x[2],z;while(fread(x,8,2,stdin)==2){int status=0;z=axs_graph_checked_run(&status,x[0],x[1]);if(status)return 3;if(fwrite(&z,8,1,stdout)!=1)return 4;}return 0;}\n');
 run(clang,['-O3','-fno-fast-math','-ffp-contract=off','-fsanitize=undefined','-fno-sanitize-recover=all',c,'-lm','-o',exe]);
 const specials=[-Infinity,-Number.MAX_VALUE,-2,-1-Number.EPSILON,-1,-1+Number.EPSILON,-.5,-Number.MIN_VALUE,-0,0,Number.MIN_VALUE,2**-1022,.5,1-Number.EPSILON/2,1,1+Number.EPSILON,2,Number.MAX_VALUE,Infinity,NaN,-1075,-1074,-1022,-53,-3,-2,-1,.25,1.5,3,53,1023,1024,2**31,2**53,2**64];
 const pairs=specials.flatMap(x=>specials.map(y=>[x,y]));
 let state=0x12345678;function rand(){state=(Math.imul(state,1664525)+1013904223)>>>0;return state;}
 const bits=Buffer.alloc(8);function dbl(){bits.writeUInt32LE(rand(),0);bits.writeUInt32LE(rand(),4);return bits.readDoubleLE();}
 for(let i=0;i<16000;i++){const x=dbl(),y=dbl();pairs.push([x,y],[(rand()/2**32)*8-4,(rand()/2**32)*64-32],[x,(rand()%4096-2048)/16],[1+(rand()%100-50)*Number.EPSILON,y]);}
 const input=Buffer.alloc(pairs.length*16);pairs.forEach(([x,y],i)=>{input.writeDoubleLE(x,i*16);input.writeDoubleLE(y,i*16+8);});
 const out=run(exe,[],{input});assert.equal(out.length,pairs.length*8);
 const wc=path.join(dir,'pow.c'),w=path.join(dir,'pow.wasm');
 fs.writeFileSync(wc,'typedef __UINT64_TYPE__ uint64_t;typedef __UINT32_TYPE__ uint32_t;typedef __INT32_TYPE__ int32_t;\n#define UINT64_C(x) x##ULL\n#define memcpy __builtin_memcpy\n#define sqrt __builtin_sqrt\n#define fabs __builtin_fabs\n#define NAN __builtin_nan("")\n'+nativePowC+'\ndouble run(double x,double y){return axs_pow(x,y);}\n');
 run(clang,['--target=wasm32','-O3','-fno-fast-math','-ffp-contract=off','-nostdlib','-Wl,--no-entry','-Wl,--export=run',wc,'-o',w]);
 const wasm=(await WebAssembly.instantiate(fs.readFileSync(w))).instance.exports.run;
 for(const [i,[x,y]] of pairs.entries()){const ref=x**y,v=out.readDoubleLE(i*8);assert(Object.is(v,ref),'native '+x+' ** '+y+': '+v+' != '+ref);assert(Object.is(wasm(x,y),ref),'wasm '+x+' ** '+y);checks+=2;}
 const cir=compileIR(file,{semanticAudit:true}),cirWasm=compileIR(file,{target:'wasm',semanticAudit:true});
 assert.deepEqual(cir.cir,cirWasm.cir);
 const require=createRequire(import.meta.url);
 const nativeCir=require(linkAddon(cir,path.join(dir,'pow-cir.node'),{opt:'3'})).run;
 const wasmCir=(await WebAssembly.instantiate(fs.readFileSync(linkIR(cirWasm,path.join(dir,'pow-cir.wasm'),{target:'wasm',opt:'3'})))).instance.exports.run;
 const wasmO0=(await WebAssembly.instantiate(fs.readFileSync(linkIR(cirWasm,path.join(dir,'pow-cir-o0.wasm'),{target:'wasm',opt:'0'})))).instance.exports.run;
 for(const [x,y] of pairs){const expected=x**y;for(const f of [nativeCir,wasmCir,wasmO0]){assert(Object.is(f(x,y),expected),'CIR pow '+x+' ** '+y);checks++;}assert(Object.is(interpret(cir.cir,'run',[x,y]).value,expected));checks++;}
 for(const mutate of [x=>{x.dst.kind='bool';},x=>{x.right.kind='bool';},x=>{x.right.reg=999999;},x=>{x.operator='pow';}]){
  const bad=structuredClone(cir.cir),op=bad.functions[0].body.find(x=>x.op==='binary'&&x.operator==='**');assert(op);mutate(op);assert.throws(()=>invoke(['--verify-cir'],JSON.stringify(bad)));checks++;
 }
 const cases=[
 'function f(a:number[],k:number):number{return a.reduce((s,x,i)=>s+x*k+i,0);}export function run(n:number):number{return f([n,2,3],n);}',
 'function f(a:number[]):number{return a.reduce((s,x,i)=>s+x**i,0);}export function run(n:number):number{return f([n,2,n]);}',
 'function f(a:number[],k:number):number{return a.reduce((s,x)=>x>k?s+x:s-x,-0);}export function run(n:number):number{return f([n,-0,3],2);}',
 'function f(a:number[]):number{return a.reduce(s=>s+1,0);}export function run(n:number):number{return f([n,1,2]);}',
 'function f(a:number[]):number{return a.reduce((s,x)=>Math.max(s,x),-0);}export function run(n:number):number{return f([n,-0,3]);}'
 ];
 for(const [i,source] of cases.entries()){
  fs.writeFileSync(file,source);const ref=(await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'))).run;
  const g=compileRegionGraph(file,{entries:['run'],referenceLoops:true,denseArrays:true,nativeVectors:true,semanticAudit:true});
  const bin=linkRegionGraph(g,path.join(dir,'r'+i),{entry:'run'});
  const ws=await Promise.all(['0','3'].map(async opt=>(await import(pathToFileURL(linkRegionGraph(g,path.join(dir,'r'+i+'-O'+opt+'.wasm'),{target:'wasm',opt})+'.mjs').href)).run));
  for(const n of specials){const r=run(bin,[Object.is(n,-0)?'-0':String(n)],{encoding:'utf8'}).trim(),v=/^[+-]?nan$/i.test(r)?NaN:/^-inf$/i.test(r)?-Infinity:/^\+?inf$/i.test(r)?Infinity:Number(r);assert(Object.is(v,ref(n)),i+' '+n+' '+v+' != '+ref(n));checks++;for(const w of ws){assert(Object.is(w(n),ref(n)),i+' WASM '+n);checks++;}}
 }
 const invalid=structuredClone(graph.hir);
 const op=invalid.functions[0].body.find(x=>x.op==='return').value;assert.equal(op.operator,'**');
 for(const right of [{op:'bool',value:true},{op:'var',id:999999},{op:'num',bits:'0'}]){
  const bad=structuredClone(invalid);bad.functions[0].body.find(x=>x.op==='return').value.right=right;assert.throws(()=>compileGraphHIR(bad,{semanticAudit:true}));checks++;
 }
 const bad=[
 'function f(a:number[]):number{return a.reduce((s,x)=>{a[0]=x;return s+x;},0);}export function run(n:number):number{return f([n,1]);}',
 'function f(a:number[],k:number):number{return a.reduce((s,x)=>s+(k+=x),0);}export function run(n:number):number{return f([n,1],2);}',
 'function f(a:number[]):number{return a.reduce((s,x)=>s+x);}export function run(n:number):number{return f([n,1]);}'
 ];
 for(const source of bad){fs.writeFileSync(file,source);assert.throws(()=>compileRegionGraph(file,{entries:['run'],referenceLoops:true,denseArrays:true,semanticAudit:true}));checks++;}
 console.log('G25_POW_REDUCE '+JSON.stringify({checks,powPairs:pairs.length,denseCases:cases.length,rejected:bad.length,wasmScope:'full CIR and Graph checked native/WASM, including O0 and O3 WASM',v8:process.versions.v8}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
