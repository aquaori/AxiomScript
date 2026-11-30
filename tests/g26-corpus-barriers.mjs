import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {spawnSync} from 'node:child_process';import {pathToFileURL} from 'node:url';
import {compileGraphHIR,compileRegionGraph,linkRegionGraph} from '../src/region-graph.mjs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-g26-corpus-')),file=path.join(dir,'source.ts');
const source=`
export function overloaded(x:number):number;
export function overloaded(x:number):number { return x + 1; }

export function factorial(n:number):number {
  if(n<0) throw new RangeError(\`illegal argument: \${n}\`);
  let res=1;
  for(let i=1;i<=n;i++)res*=i;
  return res;
}
`;
let checks=0;
try{
  fs.writeFileSync(file,source);
  const factorial=compileRegionGraph(file,{entries:['factorial'],semanticAudit:true});
  assert.equal(factorial.semantic.functions.find(x=>x.name==='factorial').effects.mayFail,true);checks++;
  assert(factorial.hir.functions[0].body.some(x=>x.op==='if'&&x.yes.some(y=>y.op==='trap'&&y.code===5)));checks++;

  const native=linkRegionGraph(factorial,path.join(dir,'factorial'),{entry:'factorial',opt:'3'});
  for(const [n,expected] of [[0,1],[1,1],[5,120],[10,3628800]]){
    const r=spawnSync(native,[String(n)],{encoding:'utf8'});
    assert.equal(r.status,0);assert(Object.is(Number(r.stdout.trim()),expected));checks+=2;
  }
  const invalid=spawnSync(native,['-1'],{encoding:'utf8'});
  assert.equal(invalid.status,3);assert.match(invalid.stderr,/AXS graph error 5/);checks+=2;

  for(const opt of ['0','3']){
    const out=linkRegionGraph(factorial,path.join(dir,'factorial-O'+opt+'.wasm'),{entry:'factorial',target:'wasm',opt});
    const sdk=await import(pathToFileURL(out+'.mjs').href);
    const raw=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(out))).exports;
    for(const [n,expected] of [[0,1],[1,1],[5,120],[10,3628800]]){
      assert(Object.is(sdk.factorial(n),expected));assert(Object.is(raw.factorial(n),expected));assert.equal(raw.__axs_graph_status(),0);checks+=3;
    }
    assert.throws(()=>sdk.factorial(-1),/AXS graph error 5/);checks++;
    raw.factorial(-1);assert.equal(raw.__axs_graph_status(),5);checks++;
  }

  const overload=compileRegionGraph(file,{entries:['overloaded'],semanticAudit:true});
  const overloadNative=linkRegionGraph(overload,path.join(dir,'overload'),{entry:'overloaded'});
  const r=spawnSync(overloadNative,['41'],{encoding:'utf8'});
  assert.equal(r.status,0);assert.equal(Number(r.stdout.trim()),42);checks+=2;

  const bad=structuredClone(factorial.hir);
  const trap=bad.functions[0].body.find(x=>x.op==='if').yes.find(x=>x.op==='trap');
  trap.code=0;
  assert.throws(()=>compileGraphHIR(bad,{semanticAudit:true}),/invalid trap status/);checks++;

  for(const [name,body] of [
    ['dynamic','export function run(n:number):number { if(n<0) throw new Error(String(n)); return n; }'],
    ['object','export function run(n:number):number { if(n<0) throw ({n}); return n; }'],
  ]){
    const badFile=path.join(dir,name+'.ts');fs.writeFileSync(badFile,body);
    assert.throws(()=>compileRegionGraph(badFile,{entries:['run']}),/throw requires a built-in Error constructor|throw message must be side-effect-free scalar data/);checks++;
  }

  console.log('G26_CORPUS_BARRIERS '+JSON.stringify({checks,features:['checked throw/trap','TypeScript overload implementation selection'],native:true,wasm:['O0','O3'],independentSemanticVerifier:true,negative:3}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
