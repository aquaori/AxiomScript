// Snapshot transport only: no source-specific logic. A single invocation
// owns all serialized bytes. Object identities are interned by reference,
// including shared subobjects and cycles, and never retained across calls.
import {types as utilTypes} from 'node:util';
const MAX_BYTES=16*1024*1024,MAX_NODES=262144;
const fail=m=>{throw new TypeError('AXS read-only graph: '+m);};
const objectProtoKeys=new Set(['constructor','__defineGetter__','__defineSetter__','hasOwnProperty','__lookupGetter__','__lookupSetter__','isPrototypeOf','propertyIsEnumerable','toString','valueOf','__proto__','toLocaleString']);
export function encodeReadOnlySnapshot(args,withObjects=false,mutableObjects=false){
 if(!Array.isArray(args)||args.length>64)fail('invalid arguments');
 if(Reflect.ownKeys(Object.prototype).some(k=>typeof k!=='string'||!objectProtoKeys.has(k)))fail('modified object prototype');
 if(Reflect.ownKeys(Array.prototype).some(k=>typeof k==='string'&&/^(0|[1-9][0-9]*)$/.test(k)))fail('modified array prototype');
 const objects=new Map(),nodes=[],queue=[],payload=[];let bytes=0;
 function chunk(buf){if(bytes+buf.length>MAX_BYTES)throw new RangeError('AXS snapshot capacity');const off=bytes;bytes+=buf.length;payload.push(buf);return off;}
 function str(s){if(s.length>MAX_BYTES/2)throw new RangeError('AXS snapshot string capacity');return chunk(Buffer.from(s,'utf16le'));}
 function intern(v){
  if(v!==null&&typeof v==='object'){
   if(utilTypes.isProxy(v))fail('proxy objects unsupported');
   if(objects.has(v))return objects.get(v);
  }
  if(nodes.length>=MAX_NODES)throw new RangeError('AXS snapshot node capacity');
  const i=nodes.length;nodes.push(null);
  if(v===undefined)nodes[i]={tag:0};
  else if(v===null)nodes[i]={tag:1};
  else if(typeof v==='number')nodes[i]={tag:2,num:v};
  else if(typeof v==='boolean')nodes[i]={tag:3,num:Number(v)};
  else if(typeof v==='string')nodes[i]={tag:4,len:v.length,offset:str(v)};
  else if(typeof v==='object'){
   const array=Array.isArray(v),proto=Object.getPrototypeOf(v);
   if(array?proto!==Array.prototype:proto!==Object.prototype&&proto!==null)fail('only plain records and arrays supported');
   objects.set(v,i);queue.push({i,v,array});
  }else fail('unsupported input value');
  return i;
 }
 const roots=args.map(intern);
 for(let q=0;q<queue.length;q++){
  const {i,v,array}=queue[q];
  if(array){
   const len=v.length;
   if(!Number.isSafeInteger(len)||len>MAX_NODES)throw new RangeError('AXS snapshot array capacity');
   const keys=Reflect.ownKeys(v);
   if(keys.length!==len+1||keys.some(k=>typeof k!=='string'||k!=='length'&&(!/^(0|[1-9][0-9]*)$/.test(k)||Number(k)>=len)))fail('dense plain array required');
   const data=Buffer.alloc(len*4);
   for(let j=0;j<len;j++){
    const d=Object.getOwnPropertyDescriptor(v,String(j));
    if(!d||!Object.hasOwn(d,'value')||withObjects&&!d.enumerable)fail('array holes, accessors or nonenumerable elements unsupported');
    data.writeUInt32LE(intern(d.value),j*4);
   }
   nodes[i]={tag:5,len,offset:chunk(data)};
  }else{
   const keys=Reflect.ownKeys(v);
   if(keys.length>1024||keys.some(k=>typeof k!=='string'||k.length>1024))fail('record property limit or symbol property');
   if(mutableObjects&&!Object.isExtensible(v))fail('inout record must be extensible');
   const data=Buffer.alloc(keys.length*12);
   for(let j=0;j<keys.length;j++){
    const key=keys[j],d=Object.getOwnPropertyDescriptor(v,key);
    if(!d||!Object.hasOwn(d,'value')||withObjects&&!d.enumerable||mutableObjects&&!d.writable)fail('record accessors, nonenumerable or readonly fields unsupported');
    data.writeUInt32LE(str(key),j*12);data.writeUInt32LE(key.length,j*12+4);data.writeUInt32LE(intern(d.value),j*12+8);
   }
   // Record keys are offsets within the payload; patch them once the
   // final node table size is known.
   const offset=chunk(data);nodes[i]={tag:6,len:keys.length,offset,records:data};
  }
 }
 const base=16+roots.length*4+nodes.length*24,total=base+bytes;
 if(total>MAX_BYTES)throw new RangeError('AXS snapshot capacity');
 const out=Buffer.alloc(base);
 out.writeUInt32LE(0x31584752,0);out.writeUInt32LE(nodes.length,4);out.writeUInt32LE(roots.length,8);out.writeUInt32LE(total,12);
 roots.forEach((r,j)=>out.writeUInt32LE(r,16+4*j));
 for(let i=0;i<nodes.length;i++){
  const n=nodes[i],at=16+roots.length*4+24*i;
  out.writeUInt32LE(n.tag,at);
  if(n.tag===2)out.writeDoubleLE(n.num,at+16);
  else if(n.tag===3)out.writeUInt32LE(n.num,at+16);
  else if(n.tag>=4){out.writeUInt32LE(n.len,at+4);out.writeUInt32LE(base+n.offset,at+8);}
  if(n.tag===6)for(let j=0;j<n.len;j++)n.records.writeUInt32LE(base+n.records.readUInt32LE(j*12),j*12);
 }
 const bytesOut=Buffer.concat([out,...payload],total);
 if(!withObjects)return bytesOut;
 const refs=[];for(const [v,i] of objects)refs[i]=v;return {bytes:bytesOut,objects:refs};
}

// Decode the checked result packet; imported identities are never copied.
// Fresh result containers are allocated before their children to permit
// backreferences and cyclic clone results. Only transport is done in JS.
export function decodeRegionResult(input,objects,allowMutation=false){
 const b=Buffer.from(input);let pos=0;const owned=new Map();
 function need(n){if(!Number.isSafeInteger(n)||n<0||n>b.length-pos)fail('invalid result packet');}
 function u8(){need(1);return b[pos++];}
 function u32(){need(4);const v=b.readUInt32LE(pos);pos+=4;return v;}
 function str(){const n=u32();need(2*n);const s=b.toString('utf16le',pos,pos+2*n);pos+=2*n;return s;}
 function read(depth){
  if(depth>128)fail('result depth');
  const tag=u8();if(tag===0)return undefined;if(tag===1)return null;
  if(tag===2){need(8);const n=b.readDoubleLE(pos);pos+=8;return n;}
  if(tag===3){const n=u8();if(n>1)fail('boolean result');return !!n;}
  if(tag===4)return str();
  if(tag===7){const id=u32();if(!Object.hasOwn(objects,id))fail('invalid imported identity');return objects[id];}
  if(tag===8){const id=u32();if(!owned.has(id))fail('invalid result backreference');return owned.get(id);}
  if(tag!==5&&tag!==6)fail('invalid result tag');
  const id=u32(),len=u32();if(owned.has(id)||id>=MAX_NODES||len>MAX_NODES)fail('invalid result container');
  const v=tag===5?[]:{};owned.set(id,v);
  for(let i=0;i<len;i++){
   if(tag===5)v.push(read(depth+1));
   else {const k=str();if(Object.hasOwn(v,k))fail('duplicate result property');Object.defineProperty(v,k,{value:read(depth+1),enumerable:true,writable:true,configurable:true});}
  }return v;
 }
 const result=read(0),patches=[];
 if(pos<b.length){
  if(!allowMutation)fail('unexpected mutation packet');
  if(u8()!==9)fail('invalid mutation packet');
  const count=u32();if(count>MAX_NODES)fail('mutation count');
  const seen=new Set();
  for(let i=0;i<count;i++){const id=u32();if(!Object.hasOwn(objects,id)||seen.has(id))fail('invalid or duplicate mutation target');seen.add(id);if(b[pos]!==6)fail('mutation requires fresh record');const patch=read(0);if(!patch||Array.isArray(patch)||typeof patch!=='object')fail('invalid mutation record');patches.push([objects[id],patch]);}
 }
 if(pos!==b.length)fail('trailing result data');
 // Validate all targets and properties before any copy-out. No setters,
 // inherited property mutation, or target-dependent partial writeback.
 const writes=[];
 for(const [target,patch] of patches){
  if(!target||Array.isArray(target)||typeof target!=='object'||utilTypes.isProxy(target)||!Object.isExtensible(target))fail('invalid inout target');
  const proto=Object.getPrototypeOf(target);if(proto!==null&&proto!==Object.prototype)fail('invalid inout prototype');
  for(const key of Reflect.ownKeys(patch)){
   if(typeof key!=='string')fail('mutation symbol');
   const old=Object.getOwnPropertyDescriptor(target,key);
   if(old){if(!Object.hasOwn(old,'value')||!old.writable||!old.enumerable)fail('inout writeback rejected');}
   else if(proto&&Object.hasOwn(proto,key))fail('inout inherited property write unsupported');
   writes.push({target,key,value:patch[key],existing:!!old});
  }
 }
 for(const w of writes)Object.defineProperty(w.target,w.key,w.existing?{value:w.value}:{value:w.value,writable:true,enumerable:true,configurable:true});
 return result;
}
