// Multiple independent private record vectors share a fixed scalar header.
// Each compiled method gets disjoint checked borrowed buffers in declaration
// order. Host code only owns capacity and marshals the original logical ABI;
// all state changes are executed by the compiled method.
import path from 'node:path';
const ident=x=>typeof x==='string'&&/^[$A-Za-z_][$A-Za-z0-9_]*$/.test(x);
export function validateMultiPersistent(p,exports){
 if(!p||!ident(p.className)||!Array.isArray(p.fields)||!Array.isArray(p.vectors)||p.vectors.length<1||p.vectors.length>16||p.headerLength!==p.fields.length+p.vectors.length||!Array.isArray(p.methods)||!p.methods.length)throw Error('invalid multi-vector state layout');
 const names=new Set();
 for(const [i,f] of p.fields.entries()){
  if(!ident(f.name)||names.has(f.name)||f.offset!==i||!['num','bool'].includes(f.kind)||typeof f.initial!=='number'||f.kind==='bool'&&f.initial!==0&&f.initial!==1)throw Error('invalid multi-vector scalar field');
  names.add(f.name);
 }
 for(const [i,v] of p.vectors.entries()){
  if(!ident(v.name)||names.has(v.name)||v.index!==i||v.countOffset!==p.fields.length+i||!Array.isArray(v.fields)||v.width!==v.fields.length||v.width<1||v.width>32||!Number.isSafeInteger(v.maxElements)||v.maxElements<4||v.maxElements*v.width>10000000||new Set(v.fields.map(f=>f.name)).size!==v.width||v.fields.some(f=>!ident(f.name)||f.name==='__proto__'||f.kind!=='num'))throw Error('invalid multi-vector field');
  names.add(v.name);
 }
 const methods=new Set();
 for(const m of p.methods){
  if(!ident(m.name)||!ident(m.exportName)||methods.has(m.name)||['constructor','dispose','__proto__','prototype'].includes(m.name)||!['void','bool','records'].includes(m.kind)||!Array.isArray(m.appendBounds)||m.appendBounds.length!==p.vectors.length||m.appendBounds.some((x,i)=>!Number.isSafeInteger(x)||x<0||x>p.vectors[i].maxElements)||!Array.isArray(m.params))throw Error('invalid multi-vector method');
  methods.add(m.name);
  const fields=m.params.flatMap(x=>x.kind==='record'?x.fields?.map(f=>f.kind)??['invalid']:[x.kind]);
  if(fields.some(k=>!['num','bool'].includes(k))||m.kind==='records'&&(!Number.isSafeInteger(m.resultVector)||!p.vectors[m.resultVector]||m.appendBounds.some(Boolean)))throw Error('invalid multi-vector method ABI');
  const sig=exports.find(f=>f.name===m.exportName);
  const expected=['buffer',...p.vectors.map(()=> 'buffer'),...fields,...(m.kind==='records'?['buffer']:[])];
  if(!sig||sig.ret!=='num'||JSON.stringify(sig.params)!==JSON.stringify(expected))throw Error('multi-vector native signature mismatch');
 }
}
const packSource=`function pack(m,args){if(args.length>m.params.length)throw new TypeError('AXS persistent method arity');const out=[];for(let i=0;i<m.params.length;i++){const p=m.params[i],v=args[i]===undefined&&Object.hasOwn(p,'default')?p.default:args[i];if(p.kind==='num'||p.kind==='bool'){if(typeof v!==(p.kind==='num'?'number':'boolean'))throw new TypeError('AXS persistent scalar argument');out.push(v);continue;}if(!v||typeof v!=='object'||types.isProxy(v)||![Object.prototype,null].includes(Object.getPrototypeOf(v)))throw new TypeError('AXS persistent record argument');if(p.exactOwn){const ks=Reflect.ownKeys(v);if(ks.length!==p.fields.length||ks.some((k,j)=>k!==p.fields[j].name))throw new TypeError('AXS persistent spread shape');}for(const f of p.fields){const d=Object.getOwnPropertyDescriptor(v,f.name);if(!d||!Object.hasOwn(d,'value')||p.exactOwn&&!d.enumerable||typeof d.value!==(f.kind==='num'?'number':'boolean'))throw new TypeError('AXS persistent record field');out.push(d.value);}}return out;}`;
export function multiPersistentFacade(result,out,{wasm=false}={}){
 const p=result.hir.persistent_abi;validateMultiPersistent(p,result.exports);
 const src=[wasm?"import fs from 'node:fs';import {types} from 'node:util';":"import {createRequire} from 'node:module';import {types} from 'node:util';",
  wasm?"const module=new WebAssembly.Module(fs.readFileSync(new URL("+JSON.stringify('./'+path.basename(out))+",import.meta.url)));if(WebAssembly.Module.imports(module).length)throw Error('AXS WASM imports forbidden');":"const raw=createRequire(import.meta.url)("+JSON.stringify('./'+path.basename(out))+");",
  "const spec="+JSON.stringify(p)+";",
  packSource,
  "export class "+p.className+" {",
  " #header;#data;#caps=spec.vectors.map(()=>4);",
 ];
 if(wasm)src.push(
  " #raw;#base;#offsets;",
  " #ensure(end){if(!Number.isSafeInteger(end)||end<this.#base||end-this.#base>192*1024*1024||end>0x7fffffff)throw new RangeError('AXS persistent WASM memory budget');const mem=this.#raw.memory;if(end>mem.buffer.byteLength)mem.grow(Math.ceil((end-mem.buffer.byteLength)/65536));}",
  " #layout(caps){let end=this.#base+spec.headerLength*8;const offsets=spec.vectors.map((v,i)=>{const p=end;end+=caps[i]*v.width*8;return p;});return {end,offsets};}",
  " #views(){const buf=this.#raw.memory.buffer;this.#header=new Float64Array(buf,this.#base,spec.headerLength);this.#data=spec.vectors.map((v,i)=>new Float64Array(buf,this.#offsets[i],this.#caps[i]*v.width));}",
  " constructor(){if(arguments.length)throw new TypeError('AXS persistent constructor arity');this.#raw=new WebAssembly.Instance(module).exports;this.#base=Number(this.#raw.__heap_base?.value);if(!Number.isSafeInteger(this.#base)||this.#base<0||this.#base%8||!(this.#raw.memory instanceof WebAssembly.Memory))throw Error('AXS WASM state ABI');const {end,offsets}=this.#layout(this.#caps);this.#ensure(end);this.#offsets=offsets;this.#views();for(const f of spec.fields)this.#header[f.offset]=f.initial;}",
  " dispose(){this.#header=null;this.#data=null;this.#raw=null;}",
  // Relocate backwards, so growing earlier vectors never clobbers later
  // source vectors. Offsets only move to the right. TypedArray.copyWithin
  // has memmove semantics. Refresh views after any memory.grow.
  " #grow(caps){const {end,offsets}=this.#layout(caps);this.#ensure(end);const all=new Float64Array(this.#raw.memory.buffer);for(let i=spec.vectors.length-1;i>=0;i--){const old=this.#offsets[i]/8,to=offsets[i]/8,n=this.#caps[i]*spec.vectors[i].width;all.copyWithin(to,old,old+n);all.fill(0,to+n,to+caps[i]*spec.vectors[i].width);}this.#offsets=offsets;this.#caps=caps;this.#views();}",
  " #call(m,args,len){const a=[this.#base,spec.headerLength];for(const [i,v] of spec.vectors.entries())a.push(this.#offsets[i],this.#caps[i]*v.width);a.push(...args);let out;if(m.kind==='records'){const v=spec.vectors[m.resultVector],{end}=this.#layout(this.#caps);this.#ensure(end+len*v.width*8);this.#views();out=new Float64Array(this.#raw.memory.buffer,end,len*v.width);a.push(end,len*v.width);}const status=this.#raw[m.exportName](...a);return {status,out};}"
 );
 else src.push(
  " constructor(){if(arguments.length)throw new TypeError('AXS persistent constructor arity');this.#header=new Float64Array(spec.headerLength);for(const f of spec.fields)this.#header[f.offset]=f.initial;this.#data=spec.vectors.map(v=>new Float64Array(4*v.width));}",
  " dispose(){this.#header=null;this.#data=null;}",
  " #grow(caps){const next=this.#data.map((b,i)=>{if(caps[i]===this.#caps[i])return b;const n=new Float64Array(caps[i]*spec.vectors[i].width);n.set(b);return n;});this.#data=next;this.#caps=caps;}",
  " #call(m,args,len){const a=[this.#header,...this.#data,...args];let out;if(m.kind==='records'){out=new Float64Array(len*spec.vectors[m.resultVector].width);a.push(out);}const status=raw[m.exportName](...a);return {status,out};}"
 );
 src.push(
  " #invoke(m,args){if(!this.#header)throw Error('AXS persistent instance disposed');const values=pack(m,args);const lengths=spec.vectors.map((v,i)=>{const n=this.#header[v.countOffset];if(!Number.isSafeInteger(n)||n<0||n>this.#caps[i])throw Error('AXS persistent vector invariant');return n;});const caps=spec.vectors.map((v,i)=>{const need=lengths[i]+m.appendBounds[i];if(need>v.maxElements)throw new RangeError('AXS persistent vector capacity');return need<=this.#caps[i]?this.#caps[i]:Math.min(v.maxElements,Math.max(need,this.#caps[i]*2));});if(caps.some((c,i)=>c!==this.#caps[i]))this.#grow(caps);const len=m.kind==='records'?lengths[m.resultVector]:0;let result;try{result=this.#call(m,values,len);const s=result.status;if(m.kind==='void'?s!==1:m.kind==='bool'?s!==0&&s!==1:s!==len)throw Error('AXS persistent state contract violation');}catch(e){this.dispose();throw e;}if(m.kind==='bool')return result.status===1;if(m.kind==='records'){const v=spec.vectors[m.resultVector],out=result.out,rows=new Array(len);for(let j=0;j<len;j++)rows[j]=Object.fromEntries(v.fields.map((f,k)=>[f.name,out[j*v.width+k]]));return rows;}}",
  ...p.methods.map((m,i)=>" "+m.name+"(...args){return this.#invoke(spec.methods["+i+"],args);}"),
  "}"
 );
 return src.join('\n')+'\n';
}
