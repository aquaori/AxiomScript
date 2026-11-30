import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {pathToFileURL} from 'node:url';import {compileRegionGraph,linkRegionGraph} from '../src/region-graph.mjs';
import {ts} from '../src/compiler.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-graph-wasm-')),file=path.join(dir,'source.ts');
const source=`
function work(a:number[]):number {return a.reduce((s,v,i)=>s+v**2+i,0);}
export function run(n:number):number {
 let s=0;
 for(let i=0;i<n;i++){s+=work([i%17,i%13,i%7]);}
 return s;
}
export function grids(n:number):number {
 const a:number[][]=[];let s=0;
 for(let i=0;i<n;i++){a.push([]);a[i].push(i%31);a[i].push(i%17);}
 for(let i=0;i<a.length;i++){s+=a[i][0]??0;s+=a[i][1]??0;}
 return s;
}
export function truth(x:number):boolean{return x>0;}
`;
let checks=0;
try{
 fs.writeFileSync(file,source);
 const js=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'));
 const graph=compileRegionGraph(file,{entries:['run','grids','truth'],denseArrays:true,nativeVectors:true,referenceLoops:true,semanticAudit:true});
 for(const opt of ['0','3']){
  const out=linkRegionGraph(graph,path.join(dir,'graph'+opt+'.wasm'),{target:'wasm',opt});
  const mod=new WebAssembly.Module(fs.readFileSync(out));assert.deepEqual(WebAssembly.Module.imports(mod),[]);
  const raw=new WebAssembly.Instance(mod).exports;
  const sdk=await import(pathToFileURL(out+'.mjs').href);
  for(const name of ['run','grids'])for(const n of [0,1,2,33,1000,5000,20000]){
   const expected=js[name](n);assert(Object.is(sdk[name](n),expected));checks++;
   assert(Object.is(raw[name](n),expected));assert.equal(raw.__axs_graph_status(),0);checks+=2;
  }
  const before=raw.memory.buffer.byteLength;
  for(let i=0;i<8;i++){assert.equal(raw.run(20000),js.run(20000));assert.equal(raw.grids(20000),js.grids(20000));checks+=2;}
  assert.equal(raw.memory.buffer.byteLength,before,'repeated operation must reuse freed capacity');checks++;
  assert.equal(sdk.truth(1),true);assert.equal(sdk.truth(-0),false);assert.throws(()=>sdk.truth('1'),TypeError);assert.throws(()=>sdk.truth(1,2),TypeError);checks+=4;
 }
 console.log('G25_GRAPH_WASM '+JSON.stringify({checks,scope:'full scalar WASM graph, memory growth and reuse, nested vectors, strict boundary, O0/O3'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
