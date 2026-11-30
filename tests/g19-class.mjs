import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {ts} from '../src/compiler.mjs';import {compileRegionGraph,linkRegionGraph} from '../src/region-graph.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-class-')),file=path.join(dir,'source.ts');let checks=0;
const run=(bin,args)=>{const r=spawnSync(bin,args.map(x=>Object.is(x,-0)?'-0':String(x)),{encoding:'utf8',timeout:30000,env:{...process.env,ASAN_OPTIONS:'detect_leaks=1:halt_on_error=1',UBSAN_OPTIONS:'halt_on_error=1'}});assert.equal(r.status,0,r.stderr||String(r.error));return r.stdout.trim();};
const number=x=>/^[+-]?nan$/i.test(x)?NaN:/^-inf$/i.test(x)?-Infinity:/^\+?inf$/i.test(x)?Infinity:Number(x);
try{
 const cases=[
 'class Acc{constructor(private x:number){}add(v:number){this.x+=v;}get(){return this.x;}} export function run(n:number):number{const a=new Acc(n);a.add(3);a.add(5);return a.get();}',
 'class Acc{private y=7;constructor(private x:number){}add(v:number){this.x+=v;this.y*=2;}get(){return this.x+this.y;}} export function run(n:number):number{const a=new Acc(n),b=a,c=new Acc(n);b.add(3);return a.get()-c.get()+(a===b?1:0)+(a===c?100:0);}',
 'class Acc{constructor(private x:number){}add(v:number){this.x+=v;}twice(v:number){this.add(v);this.add(v);}get(){return this.x;}} export function run(n:number):number{const a=new Acc(n);a.twice(5);return a.get();}',
 'class Counter{x=0;inc(){this.x+=1;}get(){return this.x;}} export function run(n:number):number{const c=new Counter();for(let i=0;i<n;i++)c.inc();return c.get();}',
 'class Acc{constructor(private x:number){}get(){return this.x;}} export function run(n:number):number{const a=new Acc(n);return a.get();}'
 ];
 for(const [i,s] of cases.entries()){
  fs.writeFileSync(file,s);const ref=(await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'))).run;
  const r=compileRegionGraph(file,{entries:['run'],nativeClasses:true,referenceLoops:true,semanticAudit:true}),bin=linkRegionGraph(r,path.join(dir,'case'+i),{entry:'run'}),san=bin+'-san';
  run(process.env.CLANG||'clang',['-O1','-fsanitize=address,undefined',bin+'.c','-lm','-o',san]);
  for(const n of [0,1,7,-3,0.5,-0,NaN])for(const exe of [bin,san]){assert(Object.is(number(run(exe,[n])),ref(n)),i+' '+n);checks++;}
 }
 const bad=[
 'class A{constructor(public x:number){}get(){return this.x;}} export function run(n:number):number{const a=new A(n);const f=a.get;return f();}',
 'class A{constructor(public x:number){}get(){return this.x;}} export function run(n:number):number{let a=new A(n);return a.get();}',
 'class A{constructor(public x:number){}get(){return this.x;}} export function run(n:number):number{const a={x:n,get(){return 99;}} as A;return a.get();}',
 'class A{constructor(public x:number){this.x+=1;}get(){return this.x;}} export function run(n:number):number{const a=new A(n);return a.get();}',
 'class A{x=0;} class B extends A{} export function run(n:number):number{const a=new B();return a.x;}'
 ];
 for(const s of bad){fs.writeFileSync(file,s);assert.throws(()=>compileRegionGraph(file,{entries:['run'],nativeClasses:true}));checks++;}
 console.log('G19_CLASS '+JSON.stringify({checks,negative:bad.length,asanUbsan:true,scope:'closed scalar-field class, exact receiver, no external refs or inheritance'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
