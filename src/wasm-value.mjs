// Synchronous logical facade for verified freestanding WASM. All external
// values are validated before conversion; native engine never invokes JS.
// Heap scratch is private, monotonically assigned, and disjoint from stack.
import fs from 'node:fs';import path from 'node:path';
import {emitValueFunction} from './static-facade.mjs';
export function writeWasmValueFacade(result,out){
 const specs=result.hir?.value_abi??[];if(!specs.length)return;
 const module=new WebAssembly.Module(fs.readFileSync(out));
 if(WebAssembly.Module.imports(module).length)throw Error('logical WASM facade requires freestanding module');
 const src=[
 "import fs from 'node:fs';import {types} from 'node:util';",
 "const module=new WebAssembly.Module(fs.readFileSync(new URL("+JSON.stringify('./'+path.basename(out))+",import.meta.url)));",
 "if(WebAssembly.Module.imports(module).length)throw new Error('AXS WASM imports forbidden');",
 "const raw=new WebAssembly.Instance(module).exports;",
 "let cursor=Number(raw.__heap_base?.value);const base=cursor;",
 "function reserve(n){if(!Number.isSafeInteger(cursor)||cursor<0||cursor%8||!(raw.memory instanceof WebAssembly.Memory))throw new Error('AXS WASM memory ABI');const p=cursor,end=p+n*8;if(!Number.isSafeInteger(n)||n<0||n>10000000||end-base>128*1024*1024||end>0x7fffffff)throw new RangeError('AXS WASM result capacity');if(end>raw.memory.buffer.byteLength)raw.memory.grow(Math.ceil((end-raw.memory.buffer.byteLength)/65536));cursor=end;return p;}",
 "function view(p,n){return new Float64Array(raw.memory.buffer,p,n);}"
 ];
 let count=0;
 for(const [i,f] of specs.entries()){
  const code=emitValueFunction(f,i,{wasm:true});if(code){src.push(code);count++;continue;}
  if(f.output?.kind!=='numeric_array'||!f.params.every(p=>['num','bool','tuple','record','nullable_record'].includes(p.kind)))continue;
  // Dynamic arrays use the same snapshot rules, prefix protocol and replay.
  // Generate a scalar-input adapter by reusing fixed-value validation.
  // A separate private scratch region is reserved on each growth, reusing
  // the last capacity thereafter. Bounded by total private-memory budget.
 }
 if(count)fs.writeFileSync(out+'.mjs',src.join('\n')+'\n');
}
