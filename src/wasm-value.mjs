// Synchronous logical facade for verified freestanding WASM. All external
// values are validated before conversion; native engine never invokes JS.
// Heap scratch is private, monotonically assigned, and disjoint from stack.
import fs from 'node:fs';import path from 'node:path';
import {typedSnapshotSource} from './typed-snapshot.mjs';
import {emitValueFunction,emitPersistentMethod} from './static-facade.mjs';
import {multiPersistentFacade} from './multi-persistent-facade.mjs';
export function writeWasmValueFacade(result,out,{lookup=false,suffix=''}={}){
 const specs=result.hir?.value_abi??[];if(!specs.length)return;
 const module=new WebAssembly.Module(fs.readFileSync(out));
 if(WebAssembly.Module.imports(module).length)throw Error('logical WASM facade requires freestanding module');
 const src=[
 "import fs from 'node:fs';import {types} from 'node:util';",
 ...(lookup?["const own=Object.hasOwn,enumerable=Function.call.bind(Object.prototype.propertyIsEnumerable),getter=Function.call.bind(Object.prototype.__lookupGetter__);"]:[]),
 "const module=new WebAssembly.Module(fs.readFileSync(new URL("+JSON.stringify('./'+path.basename(out))+",import.meta.url)));",
 "if(WebAssembly.Module.imports(module).length)throw new Error('AXS WASM imports forbidden');",
 "const raw=new WebAssembly.Instance(module).exports;",
 ...(specs.some(f=>f.params.some(p=>p.kind==='typed_snapshot'))?[typedSnapshotSource]:[]),
 "let cursor=Number(raw.__heap_base?.value);const base=cursor;",
 "const regions=new Map(),views=new Map(),free=[];",
 "function ensure(end){if(!Number.isSafeInteger(base)||base<0||base%8||!(raw.memory instanceof WebAssembly.Memory))throw new Error('AXS WASM memory ABI');if(!Number.isSafeInteger(end)||end<base||end-base>128*1024*1024||end>0x7fffffff)throw new RangeError('AXS WASM scratch capacity');if(end>raw.memory.buffer.byteLength)raw.memory.grow(Math.ceil((end-raw.memory.buffer.byteLength)/65536));}",
 "function valid(n){if(!Number.isSafeInteger(n)||n<1||n>10000000)throw new RangeError('AXS WASM scratch length');}",
 "function reserve(n){valid(n);const i=free.findIndex(x=>x.n>=n);if(i>=0){const p=free[i].p;free[i].p+=n*8;free[i].n-=n;if(!free[i].n)free.splice(i,1);regions.set(p,n);return p;}const p=cursor,end=p+n*8;ensure(end);cursor=end;regions.set(p,n);return p;}",
 "function release(p){const n=regions.get(p);if(n===undefined)throw new Error('AXS unknown scratch');regions.delete(p);views.delete(p);free.push({p,n});free.sort((a,b)=>a.p-b.p);for(let i=1;i<free.length;){const a=free[i-1],b=free[i];if(a.p+a.n*8===b.p){a.n+=b.n;free.splice(i,1);}else i++;}const last=free.at(-1);if(last&&last.p+last.n*8===cursor){cursor=last.p;free.pop();}}",
 "function resize(p,n){valid(n);const old=regions.get(p);if(old===undefined)throw new Error('AXS unknown scratch');if(n<=old)return p;const end=p+n*8;if(p+old*8===cursor){ensure(end);cursor=end;regions.set(p,n);views.delete(p);return p;}const next=reserve(n);release(p);return next;}",
 "function view(p,n){if(regions.get(p)!==n)throw new Error('AXS scratch extent mismatch');const old=views.get(p);if(old&&old.buffer===raw.memory.buffer&&old.length===n)return old;const v=new Float64Array(raw.memory.buffer,p,n);views.set(p,v);return v;}"
 ];
 let count=0;
 for(const [i,f] of specs.entries()){
  const code=emitValueFunction(f,i,{wasm:true,lookup,recordArray:true});if(code){src.push(code);count++;continue;}
  // Unsupported logical ABI remains available only through the raw checked host.
 }
 if(count)fs.writeFileSync(out+suffix+'.mjs',src.join('\n')+'\n');
}

export function writeWasmPersistentFacade(result,out,{lookup=false,fastReserve=false,suffix=''}={}){
 const p=result.hir?.persistent_abi;if(!p)return;
 const module=new WebAssembly.Module(fs.readFileSync(out));
 if(WebAssembly.Module.imports(module).length)throw Error('persistent WASM facade requires freestanding module');
 if(p.vectors?.length>1){fs.writeFileSync(out+suffix+'.class.mjs',multiPersistentFacade(result,out,{wasm:true}));return;}
 const src=[
 "import fs from 'node:fs';import {types} from 'node:util';",
 ...(lookup?["const own=Object.hasOwn,enumerable=Function.call.bind(Object.prototype.propertyIsEnumerable),getter=Function.call.bind(Object.prototype.__lookupGetter__);"]:[]),
 "const module=new WebAssembly.Module(fs.readFileSync(new URL("+JSON.stringify('./'+path.basename(out))+",import.meta.url)));",
 "if(WebAssembly.Module.imports(module).length)throw new Error('AXS WASM imports forbidden');",
 "const spec="+JSON.stringify(p)+";",
 "export class "+p.className+" {",
 " #raw;#base;#dataOffset;#capacity=4;#header;",
 " #ensure(end){if(!Number.isSafeInteger(end)||end<this.#base||end-this.#base>192*1024*1024||end>0x7fffffff)throw new RangeError('AXS persistent WASM memory budget');const mem=this.#raw.memory;if(end>mem.buffer.byteLength){mem.grow(Math.ceil((end-mem.buffer.byteLength)/65536));this.#header=new Float64Array(mem.buffer,this.#base,spec.headerLength);}}",
 " constructor(){if(arguments.length)throw new TypeError('AXS persistent constructor arity');this.#raw=new WebAssembly.Instance(module).exports;this.#base=Number(this.#raw.__heap_base?.value);if(!Number.isSafeInteger(this.#base)||this.#base<0||this.#base%8||!(this.#raw.memory instanceof WebAssembly.Memory))throw new Error('AXS persistent WASM memory ABI');this.#dataOffset=this.#base+spec.headerLength*8;this.#ensure(this.#dataOffset+this.#capacity*spec.vector.width*8);this.#header=new Float64Array(this.#raw.memory.buffer,this.#base,spec.headerLength);this.#header.fill(0);for(const f of spec.fields)this.#header[f.offset]=f.initial;}",
 " dispose(){this.#header=null;this.#raw=null;}",
 " #reserve(bound){const len=this.#header[spec.countOffset],need=len+bound;if(need>spec.vector.maxElements)throw new RangeError('AXS persistent vector capacity');if(need>this.#capacity){const next=Math.min(spec.vector.maxElements,Math.max(need,this.#capacity*2));this.#ensure(this.#dataOffset+next*spec.vector.width*8);this.#capacity=next;}return len;}"
 ];
 for(const [i,m] of p.methods.entries())src.push(emitPersistentMethod({...m,recordFields:p.vector.fields},i,{wasm:true,lookup,fastReserve}));
 src.push("}");fs.writeFileSync(out+suffix+'.class.mjs',src.join('\n')+'\n');
}
