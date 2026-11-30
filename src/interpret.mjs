// Bounded reference interpreter for CIR; not used by native codegen.
// Use only with independently verified CIR. Explicit heap effects are executed.
export function interpret(module,name,args,{fuel=1000000,depthLimit=128}={}){
  const funcs=new Map(module.functions.map(f=>[f.name,f]));
  let steps=0,allocations=0,releases=0,live=0,peak=0;
  function tick(){if(++steps>fuel)throw Error('interpreter fuel exhausted');}
  function call(name,args,depth){
    if(depth>depthLimit)throw Error('interpreter recursion budget exceeded');
    const f=funcs.get(name);if(!f||args.length!==f.params.length)throw Error('invalid call');
    const regs=new Map(),slots=new Map(),heap=new Map();
    const get=(map,k)=>{if(!map.has(k))throw Error('missing runtime value '+k);return map.get(k);};
    const scalar=s=>get(regs,s.reg);
    const val=v=>v.kind==='ref'?get(heap,v.object):v.kind==='null'?null:scalar(v);
    for(let i=0;i<args.length;i++){const p=f.params[i];if(p.kind==='buffer'||p.kind==='byte_buffer'?!(args[i] instanceof (p.kind==='buffer'?Float64Array:Uint8Array))||!(args[i].buffer instanceof ArrayBuffer)||args[i].length>10000000:typeof args[i]!== (p.kind==='num'?'number':'boolean'))throw Error('argument kind mismatch');regs.set(p.reg,args[i]);}
    function block(xs){
      for(const x of xs){tick();switch(x.op){
        case 'number':regs.set(x.dst,Buffer.from(x.bits,'hex').readDoubleBE());break;
        case 'boolean':regs.set(x.dst,x.value);break;
        case 'unary':{
          const v=scalar(x.value),ops={'-':()=>-v,'!':()=>!v,'~':()=>~v,
            abs:()=>Math.abs(v),sqrt:()=>Math.sqrt(v),floor:()=>Math.floor(v),ceil:()=>Math.ceil(v),trunc:()=>Math.trunc(v),round:()=>Math.round(v),
            to_u8:()=>v&255,to_i8:()=>v<<24>>24,to_u16:()=>v&65535,to_i16:()=>v<<16>>16,to_u32:()=>v>>>0,to_i32:()=>v|0,to_f32:()=>Math.fround(v)};
          if(!Object.hasOwn(ops,x.operator))throw Error('invalid unary operation');
          regs.set(x.dst.reg,ops[x.operator]());break;
        }
        case 'binary':{
          const a=scalar(x.left),b=scalar(x.right);
          const ops={'+':()=>a+b,'-':()=>a-b,'*':()=>a*b,'/':()=>a/b,'%':()=>a%b,'**':()=>a**b,'<':()=>a<b,'>':()=>a>b,'<=':()=>a<=b,'>=':()=>a>=b,'min':()=>Math.min(a,b),'max':()=>Math.max(a,b),'&&':()=>a&&b,'||':()=>a||b,'===':()=>a===b,'!==':()=>a!==b,'&':()=>a&b,'|':()=>a|b,'^':()=>a^b,'<<':()=>a<<b,'>>':()=>a>>b,'>>>':()=>a>>>b,'imul':()=>Math.imul(a,b)};
          if(!Object.hasOwn(ops,x.operator))throw Error('invalid binary operation');
          regs.set(x.dst.reg,ops[x.operator]());break;
        }
        case 'select':regs.set(x.dst.reg,scalar(x.cond)?scalar(x.yes):scalar(x.no));break;
        case 'owned_alloc':{
          const n=Math.trunc(scalar(x.length)||0);if(n<0||n>4096)throw RangeError('AXS owned length contract');
          if(heap.has(x.object))throw Error('double allocation');heap.set(x.object,new Map([['$axs$owned64',new Float64Array(n)]]));allocations++;live++;peak=Math.max(peak,live);break;
        }
        case 'owned_length':regs.set(x.dst.reg,get(get(heap,x.object),'$axs$owned64').length);break;
        case 'owned_load':regs.set(x.dst.reg,get(get(heap,x.object),'$axs$owned64')[scalar(x.index)]??scalar(x.fallback));break;
        case 'owned_store':get(get(heap,x.object),'$axs$owned64')[scalar(x.index)]=scalar(x.value);break;
        case 'alloc':if(heap.has(x.object))throw Error('double allocation');heap.set(x.object,new Map());allocations++;live++;peak=Math.max(peak,live);break;
        case 'store':get(heap,x.object).set(x.field,val(x.value));break;
        case 'load':regs.set(x.dst.reg,get(get(heap,x.object),x.field));break;
        case 'index_load':{const i=scalar(x.index),f=get(heap,x.object);regs.set(x.dst.reg,Number.isInteger(i)&&i>=0&&i<x.len?get(f,'$axs$'+i):scalar(x.fallback));break;}
        case 'index_store':{const i=scalar(x.index);if(Number.isInteger(i)&&i>=0&&i<x.len)get(heap,x.object).set('$axs$'+i,scalar(x.value));break;}
        case 'buffer_length':regs.set(x.dst.reg,scalar(x.buffer).length);break;
        case 'record_load':{
          const b=scalar(x.buffer),i=scalar(x.index);
          if(!Number.isInteger(i)||i<0||b.length%x.stride!==0||i>=b.length/x.stride)throw new TypeError('AXS record index');
          regs.set(x.dst.reg,b[i*x.stride+x.field]);break;
        }
        case 'buffer_load':regs.set(x.dst.reg,scalar(x.buffer)[scalar(x.index)]??scalar(x.fallback));break;
        case 'buffer_store':scalar(x.buffer)[scalar(x.index)]=scalar(x.value);break;
        case 'read_ref':if(get(get(heap,x.object),x.field)!==val(x.value))throw Error('reference identity mismatch');break;
        case 'release':{
          const dropped=new Set(x.drop.map(id=>get(heap,id)));
          for(const [id,o] of heap)if(!x.drop.includes(id))for(const v of o.values())if(dropped.has(v))throw Error('retained object has released edge');
          for(const id of x.drop){if(!heap.delete(id))throw Error('double release');releases++;live--;}break;
        }
        case 'call':regs.set(x.dst.reg,call(x.function,x.args.map(scalar),depth+1));break;
        case 'join':case 'if':{const r=block(scalar(x.cond)?x.yes:x.no);if(r)return r;break;}
        case 'slot_init':case 'slot_store':slots.set(x.slot,scalar(x.value));break;
        case 'slot_load':regs.set(x.dst.reg,get(slots,x.slot));break;
        case 'loop':while(true){tick();if(block(x.header))throw Error('invalid loop header');if(!scalar(x.cond))break;const r=block(x.body);if(r?.kind==='break')break;if(r?.kind!=='continue')throw Error('invalid loop backedge');}break;
        case 'continue':return {kind:'continue'};
        case 'break':return {kind:'break'};
        case 'return':return {kind:'return',value:scalar(x.value)};
        default:throw Error('unsupported CIR opcode '+x.op);
      }}
    }
    const r=block(f.body);if(r?.kind!=='return'||heap.size!==0)throw Error('invalid return or live objects');
    return r.value;
  }
  const value=call(name,args,0);
  return {value,steps,allocations,releases,peakLiveObjects:peak};
}
