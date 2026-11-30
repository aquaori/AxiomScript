// Explicit persistent class SDK; the compiler reads the original checked
// class AST. All engine state transitions execute in native CIR.
import path from 'node:path';
import {compileIR} from './axs.mjs';
import {emitPersistentMethod} from './static-facade.mjs';
import {multiPersistentFacade} from './multi-persistent-facade.mjs';
export function compilePersistentClass(file,{className,methods,projectRoot=path.dirname(path.resolve(file)),projectConfig,...opts}={}){
 if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(className??'')||!Array.isArray(methods)||!methods.length||new Set(methods).size!==methods.length||methods.some(m=>!/^[A-Za-z_][A-Za-z0-9_]*$/.test(m)))throw Error('invalid persistent class selection');
 return compileIR(file,{...opts,entries:methods.map(m=>'__axs_persist_'+className+'_'+m),persistentClass:className,projectRoot,projectConfig,batch:false,semanticAudit:true});
}
export function persistentFacade(result,out,{specializedFacade=false,lookup=false,fastReserve=false,nativeStateHandle=false}={}){
 const p=result.hir?.persistent_abi;if(!p)return null;
 if(p.vectors?.length>1){
  if(!nativeStateHandle)return multiPersistentFacade(result,out);
  const src=["import {createRequire} from 'node:module';import {types} from 'node:util';",...(lookup?["const own=Object.hasOwn,enumerable=Function.call.bind(Object.prototype.propertyIsEnumerable),getter=Function.call.bind(Object.prototype.__lookupGetter__);"]:[]),"const raw=createRequire(import.meta.url)("+JSON.stringify('./'+path.basename(out))+");","const spec="+JSON.stringify(p)+";","export class "+p.className+" {"," #handle;constructor(){if(arguments.length)throw new TypeError('AXS persistent constructor arity');this.#handle=raw.__axs_state_create();}"," dispose(){if(this.#handle){raw.__axs_state_dispose(this.#handle);this.#handle=null;}}"];
  for(const [i,m] of p.methods.entries())src.push(emitPersistentMethod({...m,recordFields:m.kind==='records'?p.vectors[m.resultVector].fields:[]},i,{lookup,nativeStateHandle:true}));
  src.push('}');return src.join('\n')+'\n';
 }
 if(nativeStateHandle){
  const src=["import {createRequire} from 'node:module';import {types} from 'node:util';",...(lookup?["const own=Object.hasOwn,enumerable=Function.call.bind(Object.prototype.propertyIsEnumerable),getter=Function.call.bind(Object.prototype.__lookupGetter__);"]:[]),"const raw=createRequire(import.meta.url)("+JSON.stringify('./'+path.basename(out))+");","const spec="+JSON.stringify(p)+";","export class "+p.className+" {"," #handle;constructor(){if(arguments.length)throw new TypeError('AXS persistent constructor arity');this.#handle=raw.__axs_state_create();}"," dispose(){if(this.#handle){raw.__axs_state_dispose(this.#handle);this.#handle=null;}}"];
  for(const [i,m] of p.methods.entries())src.push(emitPersistentMethod({...m,recordFields:p.vector.fields},i,{lookup,nativeStateHandle:true}));
  src.push('}');return src.join('\n')+'\n';
 }
 const src=[
 "import {createRequire} from 'node:module';import {types} from 'node:util';",
 ...(lookup?["const own=Object.hasOwn,enumerable=Function.call.bind(Object.prototype.propertyIsEnumerable),getter=Function.call.bind(Object.prototype.__lookupGetter__);"]:[]),
 "const raw=createRequire(import.meta.url)("+JSON.stringify('./'+path.basename(out))+");",
 "const spec="+JSON.stringify(p)+";",
 "function pack(m,args){if(args.length>m.params.length)throw new TypeError('AXS persistent method arity');const out=[];for(let i=0;i<m.params.length;i++){const p=m.params[i],v=args[i]===undefined&&Object.hasOwn(p,'default')?p.default:args[i];if(p.kind==='num'||p.kind==='bool'){if(typeof v!==(p.kind==='num'?'number':'boolean'))throw new TypeError('AXS persistent scalar argument');out.push(v);continue;}if(!v||typeof v!=='object'||types.isProxy(v)||![Object.prototype,null].includes(Object.getPrototypeOf(v)))throw new TypeError('AXS persistent record argument');if(p.exactOwn){const ks=Reflect.ownKeys(v);if(ks.length!==p.fields.length||ks.some((k,j)=>k!==p.fields[j].name))throw new TypeError('AXS persistent spread shape');}for(const f of p.fields){const d=Object.getOwnPropertyDescriptor(v,f.name);if(!d||!Object.hasOwn(d,'value')||p.exactOwn&&!d.enumerable||typeof d.value!==(f.kind==='num'?'number':'boolean'))throw new TypeError('AXS persistent record field');out.push(d.value);}}return out;}",
 "export class "+p.className+" {",
 " #header=new Float64Array(spec.headerLength);#data=new Float64Array(4*spec.vector.width);",
 " constructor(){if(arguments.length)throw new TypeError('AXS persistent constructor arity');for(const f of spec.fields)this.#header[f.offset]=f.initial;}",
 " dispose(){this.#header=null;this.#data=null;}",
 " #invoke(m,args){if(!this.#header)throw new Error('AXS persistent instance disposed');const values=pack(m,args),w=spec.vector.width,len=this.#header[spec.countOffset],need=len+m.appendBound;if(need>spec.vector.maxElements)throw new RangeError('AXS persistent vector capacity');if(need*w>this.#data.length){const next=new Float64Array(Math.min(spec.vector.maxElements,Math.max(need,this.#data.length/w*2))*w);next.set(this.#data);this.#data=next;}const a=[this.#header,this.#data,...values];let out;if(m.kind==='records'){out=new Float64Array(len*w);a.push(out);}let status;try{status=raw[m.exportName](...a);if(!Number.isInteger(status)||status<0||m.kind==='void'&&status!==1||m.kind==='bool'&&status!==0&&status!==1||m.kind==='records'&&status!==len)throw new Error('AXS persistent state contract violation');}catch(e){this.dispose();throw e;}if(m.kind==='void'){if(status!==1)throw new Error('AXS persistent status');return;}if(m.kind==='bool'){if(status!==0&&status!==1)throw new Error('AXS persistent status');return status===1;}if(status!==len)throw new Error('AXS persistent copy count');return Array.from({length:len},(_,i)=>Object.fromEntries(spec.vector.fields.map((f,j)=>[f.name,out[i*w+j]])));}"
 ];
 if(specializedFacade){
  src.push(" #reserve(bound){const w=spec.vector.width,len=this.#header[spec.countOffset],need=len+bound;if(need>spec.vector.maxElements)throw new RangeError('AXS persistent vector capacity');if(need*w>this.#data.length){const next=new Float64Array(Math.min(spec.vector.maxElements,Math.max(need,this.#data.length/w*2))*w);next.set(this.#data);this.#data=next;}return len;}");
  for(const [i,m] of p.methods.entries())src.push(emitPersistentMethod({...m,recordFields:p.vector.fields},i,{lookup,fastReserve}));
 }else for(const [i,m] of p.methods.entries())src.push(" "+m.name+"(...args){return this.#invoke(spec.methods["+i+"],args);}");
 src.push("}");return src.join('\n')+'\n';
}
