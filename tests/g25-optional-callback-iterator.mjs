import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {spawnSync} from 'node:child_process';import {pathToFileURL} from 'node:url';
import {ts} from '../src/compiler.mjs';import {compileRegionGraph,compileGraphHIR,linkRegionGraph} from '../src/region-graph.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-g25-value-')),file=path.join(dir,'source.ts');
const options={entries:['run'],denseArrays:true,referenceLoops:true,dynamicMaps:true,semanticAudit:true,nativeVectors:true};
const args=[-Infinity,-9,-2,-1,-0,0,0.25,1,2,3,4,9,NaN,Infinity,Number.MIN_VALUE,Number.MAX_VALUE];
const cases=[
 // Optional return, implicit undefined, default evaluation and explicit undefined.
 'function pick(x:number,b:boolean):number|undefined{if(b)return x;}function f(x?:number):number{return x??17;}function g(x:number,y=3):number{return x+y;}export function run(n:number):number{let x:number|undefined;if(n>0)x=pick(n,true);else x=pick(n,n===0);return g(f(x),undefined)+f()+g(n,x);}',
 'function f(n:number):number|undefined{for(const x of [n,2,3]){if(x>2)return x;}}export function run(n:number):number{const x=f(n);return x!==undefined?x:7;}',
 'function f(x:number|undefined,y:number|undefined):number{return (Object.is(x,y)?1:0)+(x===y?2:0)+(x!==undefined?4:0)+(y!==undefined?8:0);}export function run(n:number):number{return f(n,-0)+16*f(undefined,n)+256*f(NaN,n)+4096*f(undefined,undefined);}',
 'function f(x:number|undefined):number{return x?Math.sqrt(x):x??9;}export function run(n:number):number{return f(n)+f(undefined);}',
 'function f(x:number|undefined):number{return Number(x);}export function run(n:number):number{return n>0?f(n):f(undefined);}',
 'function f(n:number):number|undefined{return n>0?n:undefined;}export function run(n:number):number{let k=1;const v=f(n)??++k;return v+k;}',
 // All extra callback arguments must be evaluated left to right.
 'function f(a:number[],fn:(x:number,...rest:unknown[])=>number):number{let i=0,s=0;for(const x of a){s+=fn(x,i++,++i,a);s+=i;}return s;}export function run(n:number):number{return f([n,2,3],(x:number)=>x*2)+f([n,2,3],(x:number)=>x-1);}',
 'function add(a:number,b:number):number{return a+b;}function f(a:number[],fn:(x:number,y:number,...rest:unknown[])=>number=add):number{let s=0;for(const x of a)s+=fn(x,2);return s+fn.length;}export function run(n:number):number{return f([n,2,3])+f([n,2],(x:number,y:number)=>x-y);}',
 'function f(a:number[],fn?:((x:number,...rest:unknown[])=>number)):number{let s=0;if(fn===undefined){for(const x of a)s+=x;}else{for(const x of a)s+=fn(x);}return s;}function g(a:number[],fn?:((x:number,...rest:unknown[])=>number)):number{return f(a,fn);}export function run(n:number):number{return g([n,2,3])+g([n,2],(x:number)=>x*2)+g([n],undefined);}',
 'export function run(n:number):number{let x=n;let y=x++ + ++x;return (x=2*y)+x;}',
 // Iterator value has a real undefined tag after exhaustion.
 'function f(a:number[]):number{const it=a[Symbol.iterator]();let value:number|undefined,done:boolean|undefined;let s=0;while(({value,done}=it.next())){if(done)break;s+=value??17;}const {value:last,done:end}=it.next();return s+(end?1:0)+(last??9);}export function run(n:number):number{return f([n,2,3])+f([]);}',
 'function f(a:number[]):number{const it=a[Symbol.iterator]();const {value:first,done:d}=it.next();const {value:second,done:e}=it.next();return (first??11)+(second??13)+(d?1:0)+(e?2:0);}export function run(n:number):number{return f([n])+f([]);}',
 // SameValueZero Set keys and SameValue Object.is are distinct.
 'function f(x:number|undefined):number{const s=new Set<number|undefined>();s.add(undefined);s.add(NaN);s.add(-0);s.add(x);const a=s.size;const b=s.has(x);const c=s.delete(undefined);const d=s.has(undefined);s.add(0);return a*100+(b?10:0)+(c?1:0)+(d?1000:0)+s.size;}export function run(n:number):number{return f(n)+f(undefined);}',
 'function f(x:number|undefined):number{const m=new Map<number|undefined,number>();m.set(undefined,1);m.set(NaN,2);m.set(-0,3);m.set(x,4);const v=m.get(x)??17;const a=m.delete(x);return v+m.size+(a?10:0)+(m.get(undefined)??0)+(m.get(NaN)??0);}export function run(n:number):number{return f(n)+f(undefined);}',
];
let checks=0,sanitizerChecks=0;
const parse=s=>/^[+-]?nan$/i.test(s)?NaN:/^-inf$/i.test(s)?-Infinity:/^\+?inf$/i.test(s)?Infinity:Number(s);
try{
 for(const [i,source] of cases.entries()){
  fs.writeFileSync(file,source);
  const js=(await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText).toString('base64'))).run;
  const r=compileRegionGraph(file,options);
  const native=linkRegionGraph(r,path.join(dir,'case'+i),{entry:'run'});
  if(process.platform==='linux'&&process.env.AXS_G25_SANITIZE==='1'){
   const bin=native+'-san';
   const cc=spawnSync(process.env.CLANG||'clang',['-O1','-g','-fsanitize=address,undefined','-fno-sanitize-recover=all','-fno-fast-math','-ffp-contract=off',native+'.c','-lm','-o',bin],{encoding:'utf8',timeout:60000});
   assert.equal(cc.status,0,cc.stderr);
   for(const n of args){
    const run=spawnSync(bin,[Object.is(n,-0)?'-0':String(n)],{encoding:'utf8',timeout:10000,env:{...process.env,ASAN_OPTIONS:'detect_leaks=1:halt_on_error=1'}});
    assert.equal(run.status,0,run.stderr);assert(Object.is(parse(run.stdout.trim()),js(n)));sanitizerChecks++;
   }
  }
  const wasm=[];for(const opt of ['0','3'])wasm.push((await import(pathToFileURL(linkRegionGraph(r,path.join(dir,'case'+i+'-'+opt+'.wasm'),{target:'wasm',opt})+'.mjs').href)).run);
  for(const n of args){
   const expected=js(n),res=spawnSync(native,[Object.is(n,-0)?'-0':String(n)],{encoding:'utf8',timeout:3000});
   assert.equal(res.status,0,i+' '+n+' '+res.stderr);assert(Object.is(parse(res.stdout.trim()),expected),i+' native '+n+' '+res.stdout+' vs '+expected);checks++;
   for(const f of wasm){assert(Object.is(f(n),expected),i+' wasm '+n);checks++;}
  }
 }
 const negatives=[
  'function f(x:number|undefined):number{return x!;}export function run(n:number):number{return f(n>0?n:undefined);}',
  'function f(x:number,fn:(n:number)=>number):number{fn=(v:number)=>v+1;return fn(x);}export function run(n:number):number{return f(n,(v:number)=>v*2);}',
  'function f(x:number,fn:(n:number)=>number):number{const g=fn;return g(x);}export function run(n:number):number{return f(n,(v:number)=>v);}',
  'function f(x:number,fn:(n:number)=>number):number{return fn(x);}export function run(n:number):number{return f(n,(v:number)=>v+n);}',
  'function f(a:number[]):number{const it=a[Symbol.iterator]();const alias=it;return alias.next().value??0;}export function run(n:number):number{return f([n]);}',
  'function f(x:number|undefined):number{const r={x};return r.x??0;}export function run(n:number):number{return f(n);}',
  'export function run(n:number):number{const s=new Set<string>();s.add("x");return s.size;}',
 ];
 for(const [i,source] of negatives.entries()){fs.writeFileSync(file,source);assert.throws(()=>compileRegionGraph(file,options),undefined,'negative '+i);checks++;}
 // Independent HIR rejection: no source checker is involved here.
 const num={op:'num',bits:'3ff0000000000000'},bool={op:'bool',value:true},none={op:'opt_none'},some={op:'opt_some',value:num};
 const module=value=>({version:1,functions:[{name:'run',exported:true,params:[],ret:'num',body:[{op:'return',value}]}],inline_functions:[]});
 for(const value of [
  none,{op:'opt_value',mode:'invented',value:some},{op:'opt_value',mode:'require',value:num},
  {op:'opt_or',value:some,fallback:bool},{op:'opt_value',mode:'coerce',value:{op:'opt_some',value:bool}},
  {op:'conditional',cond:{op:'binary',operator:'===',left:some,right:none},yes:num,no:num},
  {op:'get',object:{op:'object',fields:[{name:'x',value:some}]},field:'x'},
 ]){assert.throws(()=>compileGraphHIR(module(value),{semanticAudit:true}));checks++;}
 for(const value of [
  {op:'update',id:0,operator:'+',prefix:true},{op:'assign_expr',id:0,value:num},
 ]){const m=module(value);m.functions[0].body.unshift({op:'let',id:0,mutable:false,value:num});assert.throws(()=>compileGraphHIR(m,{semanticAudit:true}));checks++;}
 const invalidMap=module(num);invalidMap.functions[0].body.unshift({op:'map_init',id:0},{op:'map_set_optional',id:0,key:num,value:num});assert.throws(()=>compileGraphHIR(invalidMap,{semanticAudit:true}));checks++;
 console.log('G25_OPTIONAL_CALLBACK_ITERATOR '+JSON.stringify({checks,sanitizerChecks,fixtures:cases.length,negative:negatives.length,scope:'native/WASM O0/O3, tagged numbers, default/omitted callbacks, effect ordering, dense iterators, optional Map/Set keys, independent HIR rejection'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
