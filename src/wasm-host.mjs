// Explicit borrowed buffers: handles belong to one instance; view() refreshes
// after memory.grow. Raw exports are not exposed by this helper.
export function createWasmHost(instance,exports,{maxBytes=128*1024*1024}={}){
  const w=instance.exports,memory=w.memory,base=Number(w.__heap_base?.value);
  if(!(memory instanceof WebAssembly.Memory)||!Number.isSafeInteger(base)||base<0||base%8)throw Error('AXS WASM buffer ABI required');
  if(!Number.isSafeInteger(maxBytes)||maxBytes<0||maxBytes>0x7fffffff-base)throw Error('invalid host memory budget');
  let next=base;
  const handles=new WeakSet(),specs=new Map(exports.map(f=>[f.name,f]));
  const check=h=>{if(!h||typeof h!=='object'||!handles.has(h))throw Error('foreign WASM buffer handle');if(h.offset+h.length*8>memory.buffer.byteLength)throw Error('buffer outside memory');return h;};
  const view=h=>{h=check(h);return new Float64Array(memory.buffer,h.offset,h.length);};
  function alloc(length){
    if(!Number.isSafeInteger(length)||length<0||length>10000000)throw Error('invalid Float64Array length');
    const end=next+length*8;
    if(end-base>maxBytes)throw Error('WASM host allocation budget exceeded');
    if(end>memory.buffer.byteLength)memory.grow(Math.ceil((end-memory.buffer.byteLength)/65536));
    const h=Object.freeze({offset:next,length});handles.add(h);next=end;view(h).fill(0);return h;
  }
  function call(name,...args){
    const f=specs.get(name);if(!f||typeof w[name]!=='function'||args.length!==f.params.length)throw Error('invalid WASM function/arity');
    const flat=[];
    for(let i=0;i<args.length;i++){
      const k=f.params[i],a=args[i];
      if(k==='buffer'){const h=check(a);flat.push(h.offset,h.length);}
      else if(k==='num'&&typeof a==='number')flat.push(a);
      else if(k==='bool'&&typeof a==='boolean')flat.push(Number(a));
      else throw Error('invalid WASM argument type');
    }
    const result=w[name](...flat);return f.ret==='bool'?result!==0:result;
  }
  return Object.freeze({alloc,view,call});
}
