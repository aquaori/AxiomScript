import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {compileIR,linkIR,invoke} from '../src/axs.mjs';
import {interpret} from '../src/interpret.mjs';
import {ts} from '../src/compiler.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-ir-'));
const run=(cmd,args)=>{const p=spawnSync(cmd,args,{encoding:'utf8',timeout:10000});if(p.error||p.status!==0)throw Error(p.error?.message||p.stderr||'native failure');return p.stdout.trim();};
const arg=x=>typeof x==='boolean'?String(Number(x)):Object.is(x,-0)?'-0':String(x);
const normal=s=>/^[-+]?nan$/i.test(s)?NaN:/^\+?inf(?:inity)?$/i.test(s)?Infinity:/^-inf(?:inity)?$/i.test(s)?-Infinity:Number(s);
let native=0,wasm=0,interpreted=0,rejected=0;
try{
  for(const filename of ['graph.ts','loops.ts']){
    const file=path.join(root,'examples',filename);
    const js=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText).toString('base64'));
    const a=compileIR(file),b=compileIR(file,{target:'wasm'});
    assert.deepEqual(a.cir,b.cir);
    assert.match(invoke(['--verify-cir'],JSON.stringify(a.cir)),/verified CIR/);
    const exe=linkIR(a,path.join(dir,filename+'.native'),{dispatch:true});
    const w=linkIR(b,path.join(dir,filename+'.wasm'),{target:'wasm'});
    const {module,instance}=await WebAssembly.instantiate(fs.readFileSync(w));
    assert.deepEqual(WebAssembly.Module.imports(module),[]);
    const cases=[];
    if(filename==='graph.ts'){
      for(const x of [-10,-0,0,0.1,5,100,1e100]){
        for(const name of ['cycle','identity','distinct','reassigned'])cases.push([name,[x]]);
        for(const flag of [true,false])for(const name of ['frontier','detached'])cases.push([name,[flag,x]]);
        for(const y of [-2,-0,0,3])for(const name of ['numeric','divide'])cases.push([name,[x,y]]);
      }
    }else{
      for(const n of [0,1,2,5,10,20]){
        for(const name of ['sumSquares','cyclicLoop','nested','factorial'])cases.push([name,[n]]);
        for(const flag of [true,false])cases.push(['branchLoop',[flag,n]]);
      }
      cases.push(['invert',[true]],['invert',[false]],['negativeZero',[]]);
    }
    for(const [name,args] of cases){
      const v=js[name](...args);const expected=typeof v==='boolean'?Number(v):v;
      const interpretedResult=interpret(a.cir,name,args);assert(Object.is(interpretedResult.value,v));assert.equal(interpretedResult.allocations,interpretedResult.releases);interpreted++;
      assert(Object.is(normal(run(exe,[name,...args.map(arg)])),expected),'native '+name+' '+args);native++;
      assert(Object.is(instance.exports[name](...args.map(x=>typeof x==='boolean'?Number(x):x)),expected),'wasm '+name+' '+args);wasm++;
    }
    const bad=structuredClone(a.cir);
    function strip(xs){for(let i=0;i<xs.length;i++){const x=xs[i];if(x.op==='release'){xs.splice(i,1);return true;}if(x.op==='if'&&(strip(x.yes)||strip(x.no)))return true;if(x.op==='loop'&&strip(x.body))return true;}return false;}
    assert(bad.functions.some(f=>strip(f.body)));
    assert.throws(()=>invoke(['--verify-cir'],JSON.stringify(bad)));rejected++;
  }
  for(const code of [
    'export function f(n:number):number { let a={x:1};const alias=a;while(n>0){a={x:n};n--;}return a.x+alias.x;}',
    'export function f(n:number):number { outer: while(n>0){break outer;} return 0; }',
    'export function f(n:number):number { return Math.sqrt(n); }',
    'export function f(n:number):number { return (n as any); }',
    'export function f(n:number):number { const a={get x(){return n}};return a.x;}'
  ]){
    const p=path.join(dir,'bad.ts');fs.writeFileSync(p,code);assert.throws(()=>compileIR(p));rejected++;
  }
  const report={native,wasm,interpreted,rejected,backend:'direct LLVM IR',proof:'CIR independent replay'};
  console.log(JSON.stringify(report,null,2));
  if(process.env.AXS_IR_REPORT)fs.writeFileSync(process.env.AXS_IR_REPORT,JSON.stringify(report,null,2)+'\n');
}finally{fs.rmSync(dir,{recursive:true,force:true});}
