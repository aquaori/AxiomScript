import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {aggregateBatchSpecs} from './aggregate-batch.mjs';
import {persistentFacade} from './persistent-class.mjs';
import {typedSnapshotSource} from './typed-snapshot.mjs';
import {emitValueFunction} from './static-facade.mjs';
import {writeWasmValueFacade,writeWasmPersistentFacade} from './wasm-value.mjs';
const aggregateDecl=f=>'export function '+f.name+'_aggregate_batch(input: Float64Array, output: Float64Array, tags: Float64Array): void;';
const batchDecl=f=>'export function '+f.name+'_batch(input: Float64Array, output: Float64Array'+Array.from({length:f.buffers||0},(_,i)=>', shared'+i+': Float64Array').join('')+'): void;';
const type=k=>k==='num'?'number':k==='bool'?'boolean':k==='byte_buffer'?'Uint8Array':'Float64Array';
const paramType=p=>p.kind==='rest_num'?'number':p.kind==='typed_snapshot'?p.type:p.kind==='tuple'?'readonly ['+p.fields.map(f=>type(f.kind)).join(', ')+']':p.kind==='record_array'?'ReadonlyArray<'+paramType({...p,kind:'record'})+'>':p.kind==='nullable_record'?paramType({...p,kind:'record'})+' | null':p.kind==='record'?'{ '+p.fields.map(f=>'readonly '+JSON.stringify(f.name)+': '+type(f.kind)).join('; ')+' }':type(p.kind);
function writeValueFacade(result,out,valueABI,specializedFacade=false,reuseResultBuffer=false,dynamicResult=false,lookup=false,recordArray=false){
  if(!valueABI.length)return;
  const logical=new Map(valueABI.map(f=>[f.name,f]));
  const specs=result.exports.map(f=>logical.get(f.name)||{name:f.name,ret:f.ret,params:f.params.map(kind=>({kind}))});
  const source=[
    "import {createRequire} from 'node:module';",
    "import {types} from 'node:util';",
    ...(lookup?["const own=Object.hasOwn,enumerable=Function.call.bind(Object.prototype.propertyIsEnumerable),getter=Function.call.bind(Object.prototype.__lookupGetter__);"]:[]),
    "const raw=createRequire(import.meta.url)("+JSON.stringify('./'+path.basename(out))+");",
    "const specs="+JSON.stringify(specs)+";",
    ...(specs.some(f=>f.params.some(p=>p.kind==='typed_snapshot'))?[typedSnapshotSource]:[]),
    "function recordValues(v,fields,exactOwn=false){",
    "  if(!v||typeof v!=='object'||types.isProxy(v))throw new TypeError('AXS value record requires a non-proxy plain data object');",
    "  const proto=Object.getPrototypeOf(v);",
    "  if(proto!==Object.prototype&&proto!==null)throw new TypeError('AXS value record prototype');",
    "  if(exactOwn){const keys=Reflect.ownKeys(v);if(keys.length!==fields.length||keys.some((k,i)=>k!==fields[i].name))throw new TypeError('AXS record spread requires exact ordered own fields');}",
    "  return fields.map(f=>{",
    "    const d=Object.getOwnPropertyDescriptor(v,f.name);",
    "    if(!d||!Object.hasOwn(d,'value')||exactOwn&&!d.enumerable||typeof d.value!==(f.kind==='num'?'number':'boolean'))throw new TypeError('AXS value record field '+f.name);",
    "    return d.value;",
    "  });",
    "}",
    "function flatten(spec,args){",
    "  const rest=spec.params.findIndex(p=>p.kind==='rest_num');",
    "  if(rest>=0?(rest!==spec.params.length-1||args.length<rest):args.length!==spec.params.length)throw new TypeError('AXS argument count mismatch');",
    "  const values=[];",
    "  for(let i=0;i<spec.params.length;i++){",
    "    const p=spec.params[i],v=args[i];",
    "    if(p.kind==='rest_num'){const n=args.length-i;if(n>10000000)throw new RangeError('AXS numeric rest capacity');const packed=new Float64Array(n);for(let j=0;j<n;j++){const x=args[i+j];if(typeof x!=='number')throw new TypeError('AXS numeric rest element');packed[j]=x;}values.push(packed);break;}",
    "    if(p.kind==='typed_snapshot'){values.push(p.borrowBytes?typedBorrow(v,p.type):typedSnapshot(v,p.type));continue;}",
    "    if(p.kind==='tuple'){",
    "      if(!v||types.isProxy(v)||!Array.isArray(v)||Object.getPrototypeOf(v)!==Array.prototype||v.length!==p.fields.length||Object.hasOwn(v,Symbol.iterator))throw new TypeError('AXS tuple requires a fixed dense plain array');",
    "      for(let j=0;j<p.fields.length;j++){const d=Object.getOwnPropertyDescriptor(v,String(j));if(!d||!Object.hasOwn(d,'value')||typeof d.value!==(p.fields[j].kind==='num'?'number':'boolean'))throw new TypeError('AXS tuple element');values.push(d.value);}",
    "      continue;",
    "    }",
    "    if(p.kind==='record_array'){",
    "      if(!v||types.isProxy(v)||!Array.isArray(v)||Object.getPrototypeOf(v)!==Array.prototype)throw new TypeError('AXS record array requires a dense plain array');",
    "      const stride=p.fields.length,len=v.length;",
    "      if(len>Math.floor(10000000/stride))throw new RangeError('AXS record array capacity');",
    "      const packed=new Float64Array(len*stride);",
    "      for(let j=0;j<len;j++){",
    "        const d=Object.getOwnPropertyDescriptor(v,String(j));",
    "        if(!d||!Object.hasOwn(d,'value'))throw new TypeError('AXS record array requires own data elements');",
    "        packed.set(recordValues(d.value,p.fields),j*stride);",
    "      }",
    "      values.push(packed);continue;",
    "    }",
    "    if(p.kind==='nullable_record'){values.push(v!==null,...(v===null?p.fields.map(f=>f.kind==='bool'?false:0):recordValues(v,p.fields,p.exactOwn)));continue;}",
    "    if(p.kind==='record'){values.push(...recordValues(v,p.fields,p.exactOwn));continue;}",
    "    values.push(v);",
    "  }",
    "  for(const pair of spec.identityPairs??[])values.push(args[pair.left]===args[pair.right]);",
    "  return values;",
    "}"
  ];
  source.push("function invoke(spec,args){const values=flatten(spec,args);if(!spec.output)return raw[spec.name](...values);const o=spec.output;if(o.kind==='numeric_array'){let b=new Float64Array(128),n=raw[spec.name](...values,b);if(!Number.isSafeInteger(n)||n<0||n>o.maxElements)throw new RangeError('AXS result array capacity');if(n>b.length){b=new Float64Array(n);if(raw[spec.name](...values,b)!==n)throw new Error('AXS result replay length mismatch');}return Array.from(b.subarray(0,n));}const b=new Float64Array(o.fields.length);const ok=raw[spec.name](...values,b);if(o.aliases?.includes(ok-2))return args[ok-2];if(o.aliases?.length&&ok!==0&&ok!==1)throw new Error('AXS aggregate alias status');if(!ok){if(o.nullable)return null;throw new Error('AXS aggregate output failed');}const xs=o.fields.map((f,i)=>f.kind==='bool'?b[i]!==0:b[i]);return o.kind==='tuple'?xs:Object.fromEntries(o.fields.map((f,i)=>[f.name,xs[i]]));}");
  specs.forEach((f,i)=>{const code=specializedFacade&&emitValueFunction(f,i,{reuseResultBuffer,dynamicResult,lookup,recordArray});if(code)source.push(code);else source.push("const fn"+i+"=(...args)=>invoke(specs["+i+"],args);","export {fn"+i+" as "+f.name+"};");});
  for(const [i,f] of (result.batch_exports||[]).entries()){
    if(logical.has(f.name))continue; // raw record batches use the flattened ABI, not the logical facade.
    source.push("const bulk"+i+"=raw["+JSON.stringify(f.name+'_batch')+"];","export {bulk"+i+" as "+f.name+"_batch};");
  }
  const aggregateBatches=aggregateBatchSpecs(result.exports,valueABI);
  for(const [i,f] of aggregateBatches.entries())source.push('const agg'+i+'=raw['+JSON.stringify(f.name+'_aggregate_batch')+'];','export {agg'+i+' as '+f.name+'_aggregate_batch};');
  fs.writeFileSync(out+'.mjs',source.join('\n')+'\n');
  fs.writeFileSync(out+'.d.mts',specs.map(f=>'export function '+f.name+'('+f.params.map((p,i)=>(p.kind==='rest_num'?'...':'')+'arg'+i+': '+paramType(p)+(p.kind==='rest_num'?'[]':'')).join(', ')+'): '+(f.output?(f.output.kind==='numeric_array'?'number[]':f.output.kind==='tuple'?'['+f.output.fields.map(f=>type(f.kind)).join(', ')+']':'{ '+f.output.fields.map(f=>JSON.stringify(f.name)+': '+type(f.kind)).join('; ')+' }')+(f.output.nullable?' | null':''):type(f.ret))+';').concat((result.batch_exports||[]).filter(f=>!logical.has(f.name)).map(batchDecl)).concat(aggregateBatches.map(aggregateDecl)).join('\n')+'\n');
}
export function writeMetadata(result,out,target,{lto=false,specializedFacade=false,reuseResultBuffer=false,dynamicResult=false,lookup=false,fastReserve=false,wasmLookup=false,recordArray=false,nativeStateHandle=false,wasmPersistentOwner=false}={}){
  const hash=s=>createHash('sha256').update(s).digest('hex');
  const valueABI=result.hir?.value_abi||[];
  const aggregateBatches=target==='addon'?aggregateBatchSpecs(result.exports,valueABI):[];
  const meta={version:1,target,linkOptions:{lto,specializedFacade,reuseResultBuffer,...(dynamicResult?{dynamicResult:true}:{}),...(lookup?{lookup:true}:{}),...(fastReserve?{fastReserve:true}:{}),...(recordArray?{recordArray:true}:{}),...(nativeStateHandle?{nativeStateHandle:true}:{}),...(wasmPersistentOwner?{wasmPersistentOwner:true}:{})},aggregateBatches,persistentABI:result.hir?.persistent_abi??null,exports:result.exports,batchExports:result.batch_exports||[],valueABI,checkedNative:!!result.checked_native,dependencies:result.hir?.dependencies||null,effects:result.effects||null,llvmSha256:hash(result.llvm),binarySha256:hash(fs.readFileSync(out))};
  fs.writeFileSync(out+'.manifest.json',JSON.stringify(meta,null,2)+'\n');
  if(target==='wasm'){writeWasmValueFacade(result,out);writeWasmPersistentFacade(result,out);if(wasmLookup){writeWasmValueFacade(result,out,{lookup:true,suffix:'.lookup'});writeWasmValueFacade(result,out,{lookup:'tuple',suffix:'.shape'});writeWasmPersistentFacade(result,out,{lookup:true,fastReserve:true,suffix:'.lookup'});}}
  if(target==='addon'){
    const declarations=result.exports.map(f=>'export function '+f.name+'('+f.params.map((k,i)=>'arg'+i+': '+type(k)).join(', ')+'): '+type(f.ret)+';');
    for(const f of result.batch_exports||[])declarations.push(batchDecl(f));
    for(const f of aggregateBatches)declarations.push(aggregateDecl(f));
    fs.writeFileSync(out+'.d.ts',declarations.join('\n')+'\n');
    writeValueFacade(result,out,valueABI,specializedFacade,reuseResultBuffer,dynamicResult,lookup,recordArray);
    const facade=persistentFacade(result,out,{specializedFacade,lookup,fastReserve,nativeStateHandle});if(facade)fs.writeFileSync(out+'.class.mjs',facade);
  }
}
