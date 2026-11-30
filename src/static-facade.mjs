// Source generation for a checked, static logical ABI. No user-supplied
// code executes during packing; own descriptors are read exactly once.
// All field names go through JSON string quoting.
export function emitSnapshot(p,v,prefix,{lookup=false}={}){
 const lines=[],args=[],field=(name,kind,exact)=>{
  const t=prefix+'_'+args.length,key=JSON.stringify(name);
  if(lookup===true||lookup==='tuple'&&p.kind==='tuple'){
   // Proxy was rejected and the prototype is plain. An own accessor
   // with a defined getter is rejected before property access; one
   // with an undefined getter reads undefined, then fails the scalar
   // check. No getter/setter invocation or inherited-property read.
   lines.push('if(!'+(exact?'enumerable':'own')+'('+v+','+key+')||getter('+v+','+key+')!==undefined)throw new TypeError("AXS snapshot field");','const '+t+'='+v+'['+key+'];if(typeof '+t+'!=='+JSON.stringify(kind==='num'?'number':'boolean')+')throw new TypeError("AXS snapshot field");');args.push(t);return;
  }
  lines.push('const '+t+'=Object.getOwnPropertyDescriptor('+v+','+key+');',
   'if(!'+t+'||!Object.hasOwn('+t+',"value")||'+(exact?'!'+t+'.enumerable||':'')+'typeof '+t+'.value!=='+JSON.stringify(kind==='num'?'number':'boolean')+')throw new TypeError("AXS snapshot field");');
  args.push(t+'.value');
 };
 if(p.kind==='num'||p.kind==='bool'||p.kind==='buffer')return {lines,args:[v]};
 if(!['record','nullable_record','tuple'].includes(p.kind))return null;
 if(p.kind==='nullable_record'){
  const present=prefix+'_present';lines.push('const '+present+'='+v+'!==null;');
  const record=emitSnapshot({...p,kind:'record'},v,prefix+'_rec',{lookup});
  const slots=p.fields.map((f,i)=>prefix+'_slot'+i);
  lines.push(...slots.map((s,i)=>'let '+s+'='+(p.fields[i].kind==='num'?'0':'false')+';'),
   'if('+present+'){',...record.lines,...slots.map((s,i)=>s+'='+record.args[i]+';'),'}');
  return {lines,args:[present,...slots]};
 }
 if(p.kind==='tuple')lines.push('if(!'+v+'||types.isProxy('+v+')||!Array.isArray('+v+')||Object.getPrototypeOf('+v+')!==Array.prototype||'+v+'.length!=='+p.fields.length+'||Object.hasOwn('+v+',Symbol.iterator))throw new TypeError("AXS tuple requires fixed dense plain array");');
 else{
  lines.push('if(!'+v+'||typeof '+v+'!=="object"||types.isProxy('+v+'))throw new TypeError("AXS plain record required");',
   'const '+prefix+'_proto=Object.getPrototypeOf('+v+');if('+prefix+'_proto!==Object.prototype&&'+prefix+'_proto!==null)throw new TypeError("AXS plain record prototype");');
  if(p.exactOwn){
   const ks=prefix+'_keys';lines.push('const '+ks+'=Reflect.ownKeys('+v+');if('+ks+'.length!=='+p.fields.length+p.fields.map((f,i)=>'||'+ks+'['+i+']!=='+JSON.stringify(f.name)).join('')+')throw new TypeError("AXS exact ordered record fields");');
  }
 }
 for(const f of p.fields)field(f.name,f.kind,p.kind==='record'&&p.exactOwn);
 return {lines,args};
}
export function emitValueFunction(f,i,{reuseResultBuffer=false,wasm=false,dynamicResult=false,lookup=false,recordArray=false}={}){
 if(f.output?.kind==='numeric_array'&&!wasm&&!dynamicResult)return null;
 if((wasm||f.output?.kind==='numeric_array')&&f.params.some(p=>p.kind==='buffer')||f.params.some(p=>p.kind==='record_array')&&(!recordArray||f.output))return null;
 const params=f.params.map((_,j)=>'a'+j),decls=f.params.map((p,j)=>(p.kind==='rest_num'?'...':'')+'a'+j),lines=[],args=[];
 const o=f.output,name='fn'+i,call='native'+i,prefix=['const '+call+'=raw['+JSON.stringify(f.name)+'];'];
 for(const [j,p] of f.params.entries()){
  const v=params[j];
  if(p.kind==='rest_num'){
   if(j!==f.params.length-1)return null;
   const pack='restPack'+j,len='restLen'+j;
   lines.push('const '+len+'='+v+'.length;if('+len+'>10000000)throw new RangeError("AXS numeric rest capacity");','const '+pack+'=new Float64Array('+len+');for(let k=0;k<'+len+';k++){const x='+v+'[k];if(typeof x!=="number")throw new TypeError("AXS numeric rest element");'+pack+'[k]=x;}');
   if(wasm){const cap='restCap'+i+'_'+j,scratch='restScratch'+i+'_'+j;prefix.push('let '+cap+'=128,'+scratch+'=reserve('+cap+');');lines.push('if('+len+'>'+cap+'){'+scratch+'=resize('+scratch+','+len+');'+cap+'='+len+';}view('+scratch+','+cap+').set('+pack+');');args.push(scratch,len);}else args.push(pack);
   continue;
  }
  if(p.kind==='typed_snapshot'){
   const pack='typedPack'+j;lines.push('const '+pack+'='+(p.borrowBytes?'typedBorrow':'typedSnapshot')+'('+v+','+JSON.stringify(p.type)+');');
   if(wasm){const cap='typedCap'+i+'_'+j,scratch='typedScratch'+i+'_'+j;prefix.push('let '+cap+'=128,'+scratch+'=reserve('+cap+');');if(p.borrowBytes){lines.push('const need'+j+'=Math.ceil('+pack+'.length/8);if(need'+j+'>'+cap+'){'+scratch+'=resize('+scratch+',need'+j+');'+cap+'=need'+j+';}new Uint8Array(raw.memory.buffer,'+scratch+','+pack+'.length).set('+pack+');');}else lines.push('if('+pack+'.length>'+cap+'){'+scratch+'=resize('+scratch+','+pack+'.length);'+cap+'='+pack+'.length;}view('+scratch+','+cap+').set('+pack+');');args.push(scratch,pack+'.length');}else args.push(pack);
   continue;
  }
  if(p.kind==='record_array'){
   // The previous ABI validates every element and every declared field
   // before entering native code. Keep that exact check, but remove the
   // per-row temporary arrays, map callbacks and Float64Array.set calls.
   const base='p'+j,scratch='inputScratch'+i+'_'+j,cap='inputCap'+i+'_'+j,len=base+'_len',size=base+'_size',row=base+'_row',pos=base+'_pos',dst=base+'_dst',width=p.fields.length,max=Math.floor(10000000/width);
   lines.push('if(!'+v+'||types.isProxy('+v+')||!Array.isArray('+v+')||Object.getPrototypeOf('+v+')!==Array.prototype)throw new TypeError("AXS record array requires dense plain array");',
    'const '+len+'='+v+'.length; if('+len+'>'+max+')throw new RangeError("AXS record array capacity");','const '+size+'='+len+'*'+width+';');
   if(wasm){
    prefix.push('let '+cap+'='+width+'*32,'+scratch+'=reserve('+cap+');');
    lines.push('if('+size+'>'+cap+'){const next=Math.min('+max+'*'+width+',Math.max('+size+',2*'+cap+'));'+scratch+'=resize('+scratch+',next);'+cap+'=next;}','const '+dst+'=view('+scratch+','+cap+');');
    args.push(scratch,size);
   }else{
    prefix.push('let '+scratch+'=new Float64Array('+width+'*32);');
    lines.push('if('+size+'>'+scratch+'.length)'+scratch+'=new Float64Array(Math.min('+max+'*'+width+',Math.max('+size+',2*'+scratch+'.length)));','const '+dst+'='+scratch+';');
    args.push(dst+'.subarray(0,'+size+')');
   }
   lines.push('for(let '+pos+'=0;'+pos+'<'+len+';'+pos+'++){');
   if(lookup===true)lines.push('if(!own('+v+','+pos+')||getter('+v+','+pos+')!==undefined)throw new TypeError("AXS record array own element");','const '+row+'='+v+'['+pos+'];');
   else lines.push('const '+row+'_d=Object.getOwnPropertyDescriptor('+v+',String('+pos+'));if(!'+row+'_d||!Object.hasOwn('+row+'_d,"value"))throw new TypeError("AXS record array own element");const '+row+'='+row+'_d.value;');
   const s=emitSnapshot({...p,kind:'record'},row,base+'_field',{lookup});if(!s)return null;lines.push(...s.lines);
   for(const [k,val] of s.args.entries())lines.push(dst+'['+pos+'*'+width+'+'+k+']='+val+';');
   lines.push('}');continue;
  }
  const s=emitSnapshot(p,v,'p'+j,{lookup});if(!s)return null;if(wasm&&['num','bool'].includes(p.kind))lines.push('if(typeof '+v+'!=='+JSON.stringify(p.kind==='num'?'number':'boolean')+')throw new TypeError("AXS scalar argument");');lines.push(...s.lines);args.push(...s.args);
 }
 for(const pair of f.identityPairs??[])args.push('('+params[pair.left]+'==='+params[pair.right]+')');
 if(!o)lines.push('return '+call+'('+args.join(',')+')'+(wasm&&f.ret==='bool'?'!==0':'')+';');
 else if(o.kind==='numeric_array'){
  // Same two-pass prefix protocol and maximum length as generic ABI.
  // Private capacity may grow geometrically, never retained by source.
  const scratch='scratch'+i,cap='cap'+i;
  if(wasm){prefix.push('let '+cap+'=128,'+scratch+'=reserve('+cap+');');lines.push('let n='+call+'('+[...args,scratch,cap].join(',')+');');}
  else if(reuseResultBuffer){prefix.push('let '+scratch+'=new Float64Array(128);');lines.push('let n='+call+'('+[...args,scratch].join(',')+');');}
  else lines.push('let '+scratch+'=new Float64Array(128);let n='+call+'('+[...args,scratch].join(',')+');');
  lines.push('if(!Number.isSafeInteger(n)||n<0||n>'+o.maxElements+')throw new RangeError("AXS result array capacity");');
  if(wasm)lines.push('if(n>'+cap+'){const next=Math.min('+o.maxElements+',Math.max(n,2*'+cap+'));'+scratch+'=resize('+scratch+',next);'+cap+'=next;if('+call+'('+[...args,scratch,cap].join(',')+')!==n)throw new Error("AXS result replay length mismatch");}const b=view('+scratch+','+cap+');');
  else lines.push('if(n>'+scratch+'.length){'+scratch+'=new Float64Array(Math.min('+o.maxElements+',Math.max(n,2*'+scratch+'.length)));if('+call+'('+[...args,scratch].join(',')+')!==n)throw new Error("AXS result replay length mismatch");}const b='+scratch+';');
  lines.push('const result=[];for(let j=0;j<n;j++)result.push(b[j]);return result;');
 }
 else{
  // Native calls are synchronous and never invoke JS. All external
  // argument validation precedes the call. Only copied JS scalars escape;
  // alias/null paths never expose the private scratch. No shared buffer
  // with an external caller, no retention by the verified native program.
  if(wasm){prefix.push('const scratch'+i+'=reserve('+o.fields.length+');');lines.push('const b=view(scratch'+i+','+o.fields.length+');');}
  else if(reuseResultBuffer){prefix.push('const scratch'+i+'=new Float64Array('+o.fields.length+');');lines.push('const b=scratch'+i+';');}
  else lines.push('const b=new Float64Array('+o.fields.length+');');
  lines.push('const ok='+call+'('+[...args,...(wasm?['scratch'+i,String(o.fields.length)]:['b'])].join(',')+');');
  if(o.aliases?.length){for(const j of o.aliases)lines.push('if(ok==='+String(j+2)+')return '+params[j]+';');lines.push('if(ok!==0&&ok!==1)throw new Error("AXS aggregate alias status");');}
  lines.push('if(!ok){'+(o.nullable?'return null;':'throw new Error("AXS aggregate output failed");')+'}');
  const values=o.fields.map((f,j)=>'b['+j+']'+(f.kind==='bool'?'!==0':''));
  lines.push('return '+(o.kind==='tuple'?'['+values.join(',')+']':'{'+o.fields.map((f,j)=>JSON.stringify(f.name)+':'+values[j]).join(',')+'}')+';');
 }
 const rest=f.params.findIndex(p=>p.kind==='rest_num'),arity=rest>=0?'if(arguments.length<'+rest+')throw new TypeError("AXS argument count mismatch");':'if(arguments.length!=='+params.length+')throw new TypeError("AXS argument count mismatch");';
 return [...prefix,'function '+name+'('+decls.join(',')+'){'+arity,...lines,'}','export {'+name+' as '+f.name+'};'].join('\n');
}
export function emitPersistentMethod(m,i,{wasm=false,lookup=false,fastReserve=false,nativeStateHandle=false}={}){
 const params=m.params.map((_,j)=>'a'+j),lines=[],args=[];
 for(const [j,p] of m.params.entries()){
  const v=params[j];
  if(Object.hasOwn(p,'default'))lines.push('if('+v+'===undefined)'+v+'='+JSON.stringify(p.default)+';');
  if(p.kind==='num'||p.kind==='bool')lines.push('if(typeof '+v+'!=='+JSON.stringify(p.kind==='num'?'number':'boolean')+')throw new TypeError("AXS persistent scalar argument");');
  const s=emitSnapshot(p,v,'p'+j,{lookup});if(!s)throw Error('unsupported persistent facade parameter');lines.push(...s.lines);args.push(...s.args);
 }
 if(nativeStateHandle){
  lines.push('const value=raw['+JSON.stringify('__axs_state_call_'+m.name)+'](this.#handle'+(args.length?','+args.join(','):'')+');');
  if(m.kind==='records'){const vector=Number.isSafeInteger(m.resultVector)?'spec.vectors['+m.resultVector+']':'spec.vector';lines.push('const w='+vector+'.width,len=value.length/w,rows=new Array(len);for(let j=0;j<len;j++){const k=j*w;rows[j]={'+m.recordFields.map((f,k)=>JSON.stringify(f.name)+':value[k+'+k+']').join(',')+'};}return rows;');}
  else lines.push('return value;');
  return [m.name+'('+params.join(',')+'){if(!this.#handle)throw new Error("AXS persistent instance disposed");if(arguments.length>'+params.length+')throw new TypeError("AXS persistent method arity");',...lines,'}'].join('\n');
 }
 const call=(wasm?'this.#raw':'raw')+'['+JSON.stringify(m.exportName)+']',a=wasm?['this.#base','spec.headerLength','this.#dataOffset','this.#capacity*spec.vector.width',...args]:['this.#header','this.#data',...args];
 if(!fastReserve||m.appendBound>0)lines.push('const len=this.#reserve('+m.appendBound+');');else if(m.kind==='records')lines.push('const len=this.#header[spec.countOffset];');
 if(m.kind==='records'){if(wasm){lines.push('const offset=this.#dataOffset+this.#capacity*spec.vector.width*8;this.#ensure(offset+len*spec.vector.width*8);const out=new Float64Array(this.#raw.memory.buffer,offset,len*spec.vector.width);');a.push('offset','len*spec.vector.width');}else{lines.push('const out=new Float64Array(len*spec.vector.width);');a.push('out');}}
 lines.push('let status;try{status='+call+'('+a.join(',')+');if('+ (m.kind==='void'?'status!==1':m.kind==='bool'?'status!==0&&status!==1':'status!==len')+')throw new Error("AXS persistent state contract violation");}catch(e){this.dispose();throw e;}');
 if(m.kind==='bool')lines.push('return status===1;');
 if(m.kind==='records')lines.push('const rows=new Array(len);for(let j=0;j<len;j++){const k=j*spec.vector.width;rows[j]={'+m.recordFields.map((f,k)=>JSON.stringify(f.name)+':out[k+'+k+']').join(',')+'};}return rows;');
 return [m.name+'('+params.join(',')+'){if(!this.#header)throw new Error("AXS persistent instance disposed");if(arguments.length>'+params.length+')throw new TypeError("AXS persistent method arity");',...lines,'}'].join('\n');
}
