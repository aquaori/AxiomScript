// An opt-in freestanding persistent ABI. Each JS instance owns one WASM
// instance. Header, vector extent and capacity reservations remain private
// to the native module; source transitions still call verified CIR.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {validateMultiPersistent} from './multi-persistent-facade.mjs';
import {emitSnapshot} from './static-facade.mjs';
const bits=x=>{const b=Buffer.alloc(8);b.writeDoubleBE(x);return b.toString('hex');};
const scalar=k=>k==='num'||k==='bool';
const ident=x=>typeof x==='string'&&/^[A-Za-z_][A-Za-z0-9_]*$/.test(x);
function schema(result){
 const p=result.hir?.persistent_abi;
 if(!p||!Array.isArray(p.vectors))throw Error('WASM owner requires persistent vector ABI');
 validateMultiPersistent(p,result.exports);
 if(!ident(p.className)||p.headerLength>4096||p.methods.some(m=>!ident(m.name)||!ident(m.exportName)||m.params.some(q=>q.kind==='record'&&(!q.fields.length||q.fields.length>32||q.fields.some(f=>typeof f.name!=='string'||!scalar(f.kind)))||Object.hasOwn(q,'default')&&(!scalar(q.kind)||typeof q.default!==(q.kind==='num'?'number':'boolean')))))throw Error('invalid WASM owner ABI');
 if(/@(?:malloc|calloc|realloc|free)\s*\(/.test(result.llvm))throw Error('WASM owner requires non-allocating borrowed-buffer CIR');
 return p;
}
const ctype=k=>k==='num'?'double':'int32_t';
const exportAttr=n=>'__attribute__((export_name("'+n+'")))';
export function wasmPersistentOwnerC(result){
 const p=schema(result),vs=p.vectors,n=vs.length,h=p.headerLength;
 const c=[
 '#include <stdint.h>','#include <stddef.h>',
 'extern unsigned char __heap_base;',
 'static double header['+h+'];static uint32_t caps['+n+'],offsets['+n+'],end,output;static int live;',
 'static const uint32_t widths['+n+']={'+vs.map(v=>v.width)+'},maxima['+n+']={'+vs.map(v=>v.maxElements)+'},counts['+n+']={'+vs.map(v=>v.countOffset)+'};',
 'static uint32_t base(void){return (uint32_t)(uintptr_t)&__heap_base;}',
 // Preserve the prior 192 MiB per-instance total buffer budget, including
 // the logical header, and stay in the signed wasm32 offset domain.
 'static int ensure(uint64_t e){if(e>UINT32_C(0x7fffffff)||e<base()||e-base()+'+(h*8)+'u>192u*1024u*1024u)return 0;size_t pages=__builtin_wasm_memory_size(0),need=(size_t)((e+65535u)/65536u);return need<=pages||__builtin_wasm_memory_grow(0,need-pages)!=(size_t)-1;}',
 'static int layout(const uint32_t*c,uint32_t*o,uint32_t*e){uint64_t pos=base();for(uint32_t i=0;i<'+n+';i++){if(c[i]<4||c[i]>maxima[i]||pos>UINT32_C(0x7fffffff))return 0;o[i]=(uint32_t)pos;pos+=(uint64_t)c[i]*widths[i]*8u;}if(pos>UINT32_C(0x7fffffff)||!ensure(pos))return 0;*e=(uint32_t)pos;return 1;}',
 'static int length(uint32_t i,uint32_t*out){double x=header[counts[i]];if(!(x>=0.0&&x<=(double)caps[i]))return 0;uint32_t v=(uint32_t)x;if(x!=(double)v)return 0;*out=v;return 1;}',
 'static int reserve(uint32_t i,uint32_t bound){uint32_t len;if(!length(i,&len))return -3;if(bound>maxima[i]-len)return -2;uint32_t need=len+bound;if(need<=caps[i])return 0;uint32_t nc['+n+'],no['+n+'],ne;for(uint32_t j=0;j<'+n+';j++)nc[j]=caps[j];uint32_t next=caps[i]*2u;if(next<need)next=need;if(next>maxima[i])next=maxima[i];nc[i]=next;if(!layout(nc,no,&ne))return -2;for(uint32_t j='+n+';j-- >0;){size_t old=(size_t)caps[j]*widths[j]*8u,now=(size_t)nc[j]*widths[j]*8u;unsigned char*dst=(unsigned char*)(uintptr_t)no[j];__builtin_memmove(dst,(void*)(uintptr_t)offsets[j],old);__builtin_memset(dst+old,0,now-old);}for(uint32_t j=0;j<'+n+';j++){caps[j]=nc[j];offsets[j]=no[j];}end=ne;return 0;}',
 exportAttr('__axs_owner_create')+' int create(void){if(live)return -3;for(uint32_t i=0;i<'+n+';i++)caps[i]=4;if(!layout(caps,offsets,&end))return -2;__builtin_memset(header,0,sizeof(header));__builtin_memset((void*)(uintptr_t)base(),0,end-base());',
 ...p.fields.map(f=>'{union{uint64_t u;double d;}v={.u=UINT64_C(0x'+bits(f.initial)+')};header['+f.offset+']=v.d;}'),
 'live=1;output=0;return 0;}',
 exportAttr('__axs_owner_dispose')+' void dispose(void){live=0;output=0;}',
 exportAttr('__axs_owner_output')+' uint32_t output_offset(void){return live?output:0;}'
 ];
 for(const [i,m] of p.methods.entries()){
  const lanes=m.params.flatMap(q=>q.kind==='record'?q.fields.map(f=>f.kind):[q.kind]),types=lanes.map(ctype),names=types.map((k,j)=>k+' a'+j);
  const sig=['double*','uint32_t',...vs.flatMap(()=>['double*','uint32_t']),...types,...(m.kind==='records'?['double*','uint32_t']:[])];
  c.push('extern double axs_fn_'+m.exportName+'('+sig.join(',')+');');
  c.push(exportAttr('__axs_owner_call_'+i)+' int32_t call_'+i+'('+ (names.join(',')||'void')+'){if(!live)return -4;');
  for(const [j,k] of lanes.entries())if(k==='bool')c.push('if(a'+j+'!=0&&a'+j+'!=1)return -3;');
  for(const [j,b] of m.appendBounds.entries())if(b)c.push('{int s=reserve('+j+','+b+');if(s)return s;}');
  const args=['header',h+'u',...vs.flatMap((v,j)=>['(double*)(uintptr_t)offsets['+j+']','caps['+j+']*'+v.width+'u']),...lanes.map((_,j)=>'a'+j)];
  if(m.kind==='records'){
   const j=m.resultVector,v=vs[j];
   c.push('uint32_t len;if(!length('+j+',&len))return -3;uint32_t slots=len*'+v.width+'u;if(!ensure((uint64_t)end+(uint64_t)slots*8u))return -2;');
   args.push('(double*)(uintptr_t)end','slots');
  }
  c.push('double r=axs_fn_'+m.exportName+'('+args.join(',')+');');
  if(m.kind==='records')c.push('if(r!=(double)len){live=0;return -3;}output=end;return (int32_t)len;}');
  else if(m.kind==='bool')c.push('if(r!=0.0&&r!=1.0){live=0;return -3;}return (int32_t)r;}');
  else c.push('if(r!=1.0){live=0;return -3;}return 0;}');
 }
 return c.join('\n')+'\n';
}
export function writeWasmPersistentOwner(result,out,binary){
 const bytes=fs.readFileSync(binary),p=schema(result),module=new WebAssembly.Module(bytes);
 if(WebAssembly.Module.imports(module).length)throw Error('WASM owner must be freestanding');
 const exports=new Set(WebAssembly.Module.exports(module).map(x=>x.name));
 for(const name of ['memory','__axs_owner_create','__axs_owner_dispose','__axs_owner_output',...p.methods.map((_,i)=>'__axs_owner_call_'+i)])if(!exports.has(name))throw Error('missing WASM owner export '+name);
 const src=[
 "import fs from 'node:fs';import {types} from 'node:util';",
 "const own=Object.hasOwn,enumerable=Function.call.bind(Object.prototype.propertyIsEnumerable),getter=Function.call.bind(Object.prototype.__lookupGetter__);",
 "const module=new WebAssembly.Module(fs.readFileSync(new URL("+JSON.stringify('./'+path.basename(binary))+",import.meta.url)));",
 "export class "+p.className+" {",
 " #raw;constructor(){if(arguments.length)throw new TypeError('AXS persistent constructor arity');this.#raw=new WebAssembly.Instance(module).exports;if(this.#raw.__axs_owner_create()!==0){this.#raw=null;throw new RangeError('AXS persistent WASM capacity');}}",
 " dispose(){if(this.#raw){this.#raw.__axs_owner_dispose();this.#raw=null;}}"
 ];
 for(const [i,m] of p.methods.entries()){
  const params=m.params.map((_,j)=>'a'+j),args=[],lines=[m.name+'('+params.join(',')+'){if(!this.#raw)throw new Error("AXS persistent instance disposed");if(arguments.length>'+params.length+')throw new TypeError("AXS persistent method arity");'];
  for(const [j,q] of m.params.entries()){
   const a=params[j];if(Object.hasOwn(q,'default'))lines.push('if('+a+'===undefined)'+a+'='+ (q.kind==='num'?(Number.isNaN(q.default)?'NaN':Object.is(q.default,-0)?'-0':String(q.default)):String(q.default))+';');
   if(scalar(q.kind))lines.push('if(typeof '+a+'!=='+JSON.stringify(q.kind==='num'?'number':'boolean')+')throw new TypeError("AXS persistent scalar argument");');
   const s=emitSnapshot(q,a,'p'+j,{lookup:true});if(!s)throw Error('invalid WASM owner parameter');lines.push(...s.lines);args.push(...s.args);
  }
  lines.push('let r;try{r=this.#raw.__axs_owner_call_'+i+'('+args.join(',')+');}catch(e){this.dispose();throw e;}if(r===-2)throw new RangeError("AXS persistent WASM capacity");if(r<0){this.dispose();throw new Error("AXS persistent state contract violation");}');
  if(m.kind==='bool')lines.push('return r===1;');
  if(m.kind==='records'){const v=p.vectors[m.resultVector];lines.push('const out=new Float64Array(this.#raw.memory.buffer,this.#raw.__axs_owner_output(),r*'+v.width+'),rows=new Array(r);for(let j=0;j<r;j++){const k=j*'+v.width+';rows[j]={'+v.fields.map((f,k)=>JSON.stringify(f.name)+':out[k+'+k+']').join(',')+'};}return rows;');}
  src.push(...lines,'}');
 }
 src.push('}');fs.writeFileSync(out+'.owner.class.mjs',src.join('\n')+'\n');
 fs.writeFileSync(out+'.owner.json',JSON.stringify({binary:path.basename(binary),sha256:createHash('sha256').update(bytes).digest('hex'),sourceSha256:createHash('sha256').update(wasmPersistentOwnerC(result)).digest('hex'),scope:'private one-instance arena; separate ordinary WASM module preserved'},null,2)+'\n');
}
