import {emitClosedGenerator} from './closed-generator.mjs';
import {proveAppendFold,emitFoldExpression} from './graph-vector-fusion.mjs';
// G2 experimental region backend. Ordinary typed HIR, no source patterns
// specific to a benchmark. Reference handles are typed, never raw addresses.
// C is an intermediate portable lowering; clang emits standalone machine code.
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {linkNative} from './pgo.mjs';
import {extractHIR} from './frontend.mjs';
import {analyzeSemanticHIR} from './semantic.mjs';
import {verifyTypedOwnership} from './typed-ownership.mjs';
import {nativeMapC} from './native-map.mjs';
import {nativeVectorC} from './native-vector.mjs';
import {nativeStableGridC} from './native-stable-grid.mjs';
import {nativePowC} from './native-pow.mjs';
import {linkWasmGraph} from './wasm-graph.mjs';
import {createHash} from 'node:crypto';
import {validateGraphState,graphStateC} from './graph-state-schema.mjs';
const hirDigest=hir=>createHash('sha256').update(JSON.stringify(hir)).digest('hex');
const fail=m=>{throw Error('AXS-G2: '+m)};
const isRef=t=>typeof t==='string'&&(t==='null'||t.startsWith('r'));
const isGridRef=t=>typeof t==='string'&&/^gridref:\d+$/.test(t);
const isHostRec=t=>typeof t==='string'&&/^hostrec:\d+$/.test(t);
const ct=t=>t==='num'?'double':t==='bool'?'int':t==='opt_num'?'AXSOptionalNum':isGridRef(t)?'AXSStableRowRef':isHostRec(t)?'uintptr_t':'size_t';
const primitive=t=>t==='num'||t==='bool';
const optionalPrefix='__axs_optional_';
const arrayPrefix='$axs$array:',arrayLength=arrayPrefix+'length',arrayKey=i=>arrayPrefix+i;
const arrayFields=keys=>{
 if(!keys.includes(arrayLength))return null;
 const n=keys.length-1;if(n<0||n>64)return null;
 const fields=Array.from({length:n},(_,i)=>arrayKey(i));
 return fields.every(k=>keys.includes(k))?fields:null;
};
function lowerDenseArrays(hir,enabled){
 function lower(x){
  if(!x||typeof x!=='object')return x;
  if(Array.isArray(x))return x.map(lower);
  if(typeof x.field==='string'&&x.field.startsWith('$axs$')||x.op==='object'&&x.fields.some(f=>typeof f.name==='string'&&f.name.startsWith('$axs$')))fail('reserved dense array field');
  if(!enabled&&x.op==='array_get')fail('dense arrays require opt-in');
  if(enabled&&(x.op==='array'||x.op==='typed_array')){
   if(!Array.isArray(x.items))fail('dense array items required');
   const n=x.op==='typed_array'&&x.length!==null?x.length:x.items.length;if(!Number.isSafeInteger(n)||n<0||n>64||x.items.length>n)fail('dense array shape limit 64');
   const zero=()=>({op:'num',bits:'0000000000000000'}),items=Array.from({length:n},(_,i)=>i<x.items.length?lower(x.items[i]):zero());
   const buf=Buffer.alloc(8);buf.writeDoubleBE(n);
   return {op:'object',fields:[...items.map((v,i)=>({name:arrayKey(i),value:v})),{name:arrayLength,value:{op:'num',bits:buf.toString('hex')}}]};
  }
  if(enabled&&x.op==='get_index'){
   if(!Number.isSafeInteger(x.index)||x.index<0||x.index>30)fail('invalid fixed dense array index');
   return {op:'get',object:lower(x.object),field:arrayKey(x.index)};
  }
  if(enabled&&x.op==='array_length')return {op:'get',object:lower(x.object),field:arrayLength};
  return Object.fromEntries(Object.entries(x).map(([k,v])=>[k,lower(v)]));
 }
 return {...hir,functions:lower(hir.functions),inline_functions:lower(hir.inline_functions??[])};
}
const bitOps={'&':'and','|':'or','^':'xor','<<':'shl','>>':'shr','>>>':'ushr','imul':'imul'};
function lowerTailRecursion(hir){
 let next=0;
 const walk=(x,fn)=>{if(!x||typeof x!=='object')return;fn(x);for(const v of Object.values(x))if(typeof v==='object')Array.isArray(v)?v.forEach(z=>walk(z,fn)):walk(v,fn);};
 walk(hir,x=>{if(Number.isSafeInteger(x.id))next=Math.max(next,x.id+1);});
 const functions=hir.functions.map(f=>{
  const tail=f.body?.at(-1),call=tail?.op==='return'&&tail.value?.op==='call'&&tail.value.function===f.name?tail.value:null;
  if(!call||call.args.length!==f.params.length||!f.params.every(p=>primitive(p.kind)))return f;
  let recursive=0;walk(f.body,x=>{if(x.op==='call'&&x.function===f.name)recursive++;});
  if(recursive!==1)return f;
  const temps=call.args.map(()=>next++),span=tail.span??'tail recursion';
  const body=[
   ...f.body.slice(0,-1),
   ...call.args.map((value,i)=>({span,op:'let',id:temps[i],mutable:false,value})),
   ...f.params.map((param,i)=>({span,op:'assign',id:param.id,value:{op:'var',id:temps[i]}})),
   {span,op:'continue'}
  ];
  return {...f,body:[{span,op:'while',cond:{op:'bool',value:true},body}]};
 });
 return {...hir,functions};
}
// Region-preserving specialization of internal reference helpers. This is
// bounded HIR inlining, not a reference ABI across separately compiled code.
function expandReferenceHelpers(hir,inlineScalar,hotCalls=null,referenceLoops=false){
 const helpers=new Map(),ordinary=new Set(hir.functions.map(f=>f.name));
 let next=0,fuel=100000;
 const walk=(x,fn)=>{if(!x||typeof x!=='object')return;fn(x);for(const v of Object.values(x))if(typeof v==='object')Array.isArray(v)?v.forEach(z=>walk(z,fn)):walk(v,fn);};
 walk(hir,x=>{if(x.op==='inline')fail('internal inline op is not accepted in input HIR');if(Number.isSafeInteger(x.id))next=Math.max(next,x.id+1);});
 for(const h of hir.inline_functions||[]){
  if(ordinary.has(h.name)||helpers.has(h.name)||!Array.isArray(h.params)||new Set(h.params).size!==h.params.length||!h.params.every(Number.isSafeInteger)||!Array.isArray(h.body)||h.body.at(-1)?.op!=='return')fail('invalid reference helper');
  if(h.paramKinds!==undefined&&(!Array.isArray(h.paramKinds)||h.paramKinds.length!==h.params.length||h.paramKinds.some(k=>k!==null&&!['num','bool','opt_num'].includes(k))))fail('invalid reference helper parameter kinds');
  for(const id of h.params)next=Math.max(next,id+1);
  helpers.set(h.name,h);
 }
 // Specialize small scalar-only helpers at call sites, but leave their
 // original exported definitions intact. Allocation-bearing functions
 // are excluded so inlining cannot silently extend region lifetimes.
 if(inlineScalar)for(const f of hir.functions){
  if(f.stateBindings||hotCalls&&!hotCalls.has(f.name))continue;
  if(!primitive(f.ret)||!f.params.every(p=>primitive(p.kind))||f.body.at(-1)?.op!=='return')continue;
  let count=0,eligible=true;
  walk(f.body,x=>{count++;if(['while','break','continue','object','owned_array','typed_array','array','inline'].includes(x.op)||x.op==='return'&&x!==f.body.at(-1))eligible=false;});
  if(eligible&&count<=256)helpers.set(f.name,{name:f.name,params:f.params.map(p=>p.id),paramKinds:f.params.map(p=>p.kind),retKind:f.ret,body:f.body});
 }
 function clone(x,map,stack){
  if(!x||typeof x!=='object')return x;
  if(--fuel<0)fail('reference helper expansion budget exceeded');
  if(Array.isArray(x))return x.map(z=>clone(z,map,stack));
  if(x.op==='call'&&helpers.has(x.function)){
   const h=helpers.get(x.function);
   if(stack.includes(h.name)||stack.length>=16||x.args.length!==h.params.length)fail('recursive or invalid reference helper');
   const args=x.args.map(z=>clone(z,map,stack)),locals=new Map();
   const fresh=id=>{if(!Number.isSafeInteger(id)||locals.has(id)||!Number.isSafeInteger(next))fail('invalid helper local');locals.set(id,next++);};
   h.params.forEach(fresh);
   const body=h.body.slice(0,-1);
   for(const node of body)walk(node,z=>{
    if(['return','inline'].includes(z.op)||!referenceLoops&&['while','break','continue'].includes(z.op))fail('reference helper requires single terminal return; loops require referenceLoops');
    if(z.op==='let'||z.op==='declare'||z.op==='map_init'||z.op==='vec_init'||z.op==='grid_init')fresh(z.id);
   });
   const scope=[...stack,h.name],expanded=clone(body,locals,scope),result=clone(h.body.at(-1).value,locals,scope);
   return {op:'inline',callee:h.name,params:h.params.map(id=>locals.get(id)),args,body:expanded,result,paramKinds:h.paramKinds,retKind:h.retKind};
  }
  const y=Object.fromEntries(Object.entries(x).map(([k,v])=>[k,clone(v,map,stack)]));
  if(map&&(x.op?.startsWith('grid_')||['let','declare','assign','var','update','assign_expr','map_init','map_set','map_delete','map_get','map_size','map_has','map_remove','map_clear','map_set_optional','map_delete_optional','map_get_optional','map_has_optional','map_remove_optional','vec_init','vec_push','vec_sort','vec_size','vec_get','vec_pop','vec_reduce','vec_search','vec_splice'].includes(x.op))){
   if(!map.has(x.id))fail('reference helper uses external local');
   y.id=map.get(x.id);
  }
  return y;
 }
 return hir.functions.map(f=>({...f,body:clone(f.body,null,[])}));
}
// Old/young reference provenance at a loop mark. OLD includes null.
// Old rows are closed under reference edges at entry. A store preserves
// closure if its receiver is definitely young or its value is old.
// Unsupported effects conservatively reject this additional optimization.
function provenanceRollback(loop,a,outer){
 const OLD=1,YOUNG=2,UNKNOWN=3;
 const ref=id=>isRef(a.bindings.get(id)?.kind);
 let alloc=false,valid=true,fuel=16384;
 const entry=new Map([...outer].filter(ref).map(id=>[id,OLD]));
 function expression(e,state,condition=false){
  if(!e||typeof e!=='object'||--fuel<0){valid=false;return UNKNOWN;}
  const sub=x=>expression(x,state,condition);
  switch(e.op){
   case 'num':case 'bool':return 0;
   case 'null':return OLD;
   case 'var':return ref(e.id)?state.get(e.id)??UNKNOWN:0;
   case 'object':
    if(condition)valid=false;alloc=true;
    for(const fld of e.fields)sub(fld.value);
    return YOUNG;
   case 'get':{const base=sub(e.object);return isRef(a.kinds.get(e))?(base===OLD?OLD:UNKNOWN):0;}
   case 'unary':sub(e.value);return 0;
   case 'binary':sub(e.left);sub(e.right);return 0;
   case 'conditional':{sub(e.cond);const y=sub(e.yes),n=sub(e.no);return y|n;}
   case 'call':for(const x of e.args)sub(x);return 0;
   default:valid=false;return UNKNOWN;
  }
 }
 function block(xs,input){
  const state=new Map(input);
  for(const x of xs){
   if(!valid||--fuel<0){valid=false;break;}
   switch(x.op){
    case 'let':{const v=expression(x.value,state);if(ref(x.id))state.set(x.id,v||UNKNOWN);break;}
    case 'declare':if(ref(x.id))state.set(x.id,UNKNOWN);break;
    case 'assign':{const v=expression(x.value,state);if(ref(x.id)){if(outer.has(x.id))valid=false;state.set(x.id,v||UNKNOWN);}break;}
    case 'set':case 'update_field':{
     const target=expression(x.object,state),value=expression(x.value,state);
     if(x.op==='set'&&isRef(a.kinds.get(x.value))&&target!==YOUNG&&value!==OLD)valid=false;
     break;}
    case 'if':{
     expression(x.cond,state);
     const y=block(x.yes,state),n=block(x.no,state);
     for(const id of state.keys())state.set(id,(y.get(id)??UNKNOWN)|(n.get(id)??UNKNOWN));
     break;}
    case 'block':{const b=block(x.body,state);for(const id of state.keys())state.set(id,b.get(id)??UNKNOWN);break;}
    case 'break':case 'continue':case 'trap':break;
    case 'return':expression(x.value,state);break;
    default:valid=false;break;
   }
  }
  return state;
 }
 expression(loop.cond,entry,true);block(loop.body,entry);
 return valid&&alloc;
}
function infer(f,signatures,readOnlyMarks,provenanceMarks,stateBindings=[],stateCallbacks=[]){
 const vars=new Map(),types=new Map(),shapes=[],byKey=new Map(),pending=[],loops=[];
 let next=0;
 const tv=()=>({id:next++,p:null,k:null,ref:false});
 const root=t=>{while(t.p)t=t.p;return t;};
 function bind(a,k){a=root(a);if(a.k&&a.k!==k)fail('incompatible types '+a.k+' / '+k);if(a.ref&&!isRef(k))fail('reference required');a.k=k;return a;}
 function ref(a){a=root(a);if(a.k&&!isRef(a.k))fail('reference required');a.ref=true;return a;}
 function unify(a,b){a=root(a);b=root(b);if(a===b)return false;if(a.k&&b.k&&a.k!==b.k)fail('incompatible types '+a.k+' / '+b.k);if(a.ref||b.ref){a.ref=true;if((a.k&&!isRef(a.k))||(b.k&&!isRef(b.k)))fail('reference required');}a.k=a.k||b.k;b.p=a;return true;}
 function shape(fields,values=null){
   const keys=fields.map(x=>x.name).sort(),dense=arrayFields(keys);
   if(!keys.length||(dense?keys.length>65:keys.length>32)||keys.some(k=>typeof k!=='string'||k==='__proto__'||k.startsWith('$axs$')&&!dense)||new Set(keys).size!==keys.length)fail('invalid fixed record shape');
   // Intern dense arrays by ordered element kinds as well as length.
   const kinds=dense?keys.map(k=>root(values.get(k)).k):null;
   if(dense&&kinds.some(k=>!k||k==='map'||k==='vector'))fail('dense array element requires concrete kind');
   const key=JSON.stringify(dense?[keys,kinds]:keys);
   if(!byKey.has(key)){const s={id:shapes.length,keys,fields:new Map(keys.map(k=>[k,tv()])),reads:new Map(keys.map(k=>[k,0]))};shapes.push(s);byKey.set(key,s);}
   return byKey.get(key);
 }
 function expr(e,env,depth=0){
   if(!e||typeof e!=='object')fail('invalid expression');
   const t=tv();types.set(e,t);
   const sub=x=>expr(x,env,depth);
   switch(e.op){
    case 'num':if(!/^[a-f0-9]{16}$/.test(e.bits))fail('invalid numeric literal');bind(t,'num');break;
    case 'bool':if(typeof e.value!=='boolean')fail('invalid bool');bind(t,'bool');break;
    case 'null':ref(t);break;
    case 'opt_none':bind(t,'opt_num');break;
    case 'opt_some':bind(sub(e.value),'num');bind(t,'opt_num');break;
    case 'opt_present':case 'opt_truth':bind(sub(e.value),'opt_num');bind(t,'bool');break;
    case 'opt_value':if(!['require','coerce'].includes(e.mode))fail('invalid optional numeric projection');bind(sub(e.value),'opt_num');bind(t,'num');break;
    case 'opt_or':bind(sub(e.value),'opt_num');bind(sub(e.fallback),'num');bind(t,'num');break;
    case 'opt_eq':case 'opt_same':bind(sub(e.left),'opt_num');bind(sub(e.right),'opt_num');bind(t,'bool');break;
    case 'assign_expr':if(!env.has(e.id)||!vars.get(e.id).mutable)fail('invalid assignment expression');unify(vars.get(e.id).t,sub(e.value));unify(t,vars.get(e.id).t);break;
    case 'update':if(!env.has(e.id)||!vars.get(e.id).mutable||!['+','-'].includes(e.operator)||typeof e.prefix!=='boolean')fail('invalid update expression');bind(vars.get(e.id).t,'num');bind(t,'num');break;
    case 'var':if(!env.has(e.id)||['map','vector','grid'].includes(root(vars.get(e.id).t).k))fail('unknown or out-of-scope variable');unify(t,vars.get(e.id).t);break;
    case 'grid_size':case 'grid_row_ref':case 'grid_row_size':case 'grid_row_get':case 'grid_row_get_optional':case 'grid_row_pop':case 'grid_row_search':{
     if(!env.has(e.id)||root(vars.get(e.id).t).k!=='grid')fail('nested vector not in scope');
     if(e.op==='grid_row_ref'){bind(sub(e.index),'num');bind(t,'gridref:'+e.id);break;}
     if(e.op!=='grid_size')bind(sub(e.ref),'gridref:'+e.id);if(e.op==='grid_row_get'||e.op==='grid_row_get_optional')bind(sub(e.index),'num');
     if(e.op==='grid_row_get'||e.op==='grid_row_pop')bind(sub(e.fallback),'num');
     if(e.op==='grid_row_search'){if(!['indexOf','includes'].includes(e.mode))fail('invalid grid search');bind(sub(e.value),'num');bind(sub(e.start),'num');}
     bind(t,e.op==='grid_row_get_optional'?'opt_num':e.op==='grid_row_search'&&e.mode==='includes'?'bool':'num');break;
    }
    case 'vec_search':{if(!env.has(e.id)||root(vars.get(e.id).t).k!=='vector'||!['indexOf','includes'].includes(e.mode))fail('invalid vector search');bind(t,e.mode==='includes'?'bool':'num');bind(sub(e.value),'num');bind(sub(e.start),'num');break;}
    case 'vec_size':case 'vec_get':case 'vec_get_optional':case 'vec_pop':case 'vec_reduce':{if(!env.has(e.id)||root(vars.get(e.id).t).k!=='vector')fail('vector not in scope');bind(t,e.op==='vec_get_optional'?'opt_num':'num');if(e.op==='vec_get'||e.op==='vec_get_optional')bind(sub(e.index),'num');if(e.op==='vec_get'||e.op==='vec_pop')bind(sub(e.fallback),'num');if(e.op==='vec_reduce'){bind(sub(e.initial),'num');const sig=signatures.get(e.function);if(!sig||sig.state||sig.ret!=='num'||sig.params.length!==2||sig.params.some(k=>k!=='num'))fail('invalid vector reducer');}break;}
    case 'map_get_optional':case 'map_has_optional':case 'map_remove_optional':
     if(!env.has(e.id)||root(vars.get(e.id).t).k!=='map')fail('map not in scope');bind(sub(e.key),'opt_num');bind(t,e.op==='map_get_optional'?'num':'bool');if(e.op==='map_get_optional')bind(sub(e.fallback),'num');break;
    case 'map_size':case 'map_get':case 'map_has':case 'map_remove':if(!env.has(e.id)||root(vars.get(e.id).t).k!=='map')fail('map not in scope');bind(t,['map_has','map_remove'].includes(e.op)?'bool':'num');if(e.op!=='map_size')bind(sub(e.key),'num');if(e.op==='map_get')bind(sub(e.fallback),'num');break;
    case 'object':{
      if(e.fields.some(f=>f.name===arrayLength)){
       const values=new Map(e.fields.map(f=>[f.name,sub(f.value)])),s=shape(e.fields,values);bind(t,'r'+s.id);for(const [k,v] of values)unify(s.fields.get(k),v);
      }else{const s=shape(e.fields);bind(t,'r'+s.id);for(const fld of e.fields)unify(s.fields.get(fld.name),sub(fld.value));}break;}
    case 'array_get':{const a=ref(sub(e.object));bind(sub(e.index),'num');pending.push({a,dense:true,t,read:true,depth});break;}
    case 'get':{const a=ref(sub(e.object));pending.push({a,key:e.field,t,read:true,depth});break;}
    case 'get_optional':case 'has_optional':{const a=ref(sub(e.object)),marker=bind(tv(),'bool');pending.push({a,key:optionalPrefix+e.field,t:marker,read:true,depth});if(e.op==='get_optional'){bind(t,'num');bind(sub(e.fallback),'num');pending.push({a,key:e.field,t,read:true,depth});}else bind(t,'bool');break;}
    case 'unary':{if(!['-','!','~','abs','sqrt','floor','ceil','trunc','round'].includes(e.operator))fail('unsupported unary');const a=sub(e.value);if(e.operator==='!'){bind(t,'bool');}else{bind(a,'num');bind(t,'num');}break;}
    case 'binary':{
      const a=sub(e.left),b=sub(e.right),op=e.operator;
      if(['+','-','*','/','%','**','min','max','hypot','<','>','<=','>='].includes(op)||Object.hasOwn(bitOps,op)){bind(a,'num');bind(b,'num');bind(t,['<','>','<=','>='].includes(op)?'bool':'num');}
      else if(['===','!=='].includes(op)){unify(a,b);bind(t,'bool');}
      else if(['&&','||'].includes(op)){bind(a,'bool');bind(b,'bool');bind(t,'bool');}
      else fail('unsupported binary '+op);break;
    }
    case 'conditional':bind(sub(e.cond),'bool');unify(t,sub(e.yes));unify(t,sub(e.no));break;
    case 'inline':{if(!Array.isArray(e.params)||e.params.length!==e.args.length)fail('invalid inline helper');const values=e.args.map(sub),scope=new Set();for(let i=0;i<values.length;i++){if(e.paramKinds?.[i])bind(values[i],e.paramKinds[i]);declare(e.params[i],values[i],true,scope);}const final=block(e.body,scope,depth);unify(t,expr(e.result,final,depth));if(e.retKind)bind(t,e.retKind);break;}
    case 'call':{const sig=signatures.get(e.function);if(!sig||sig.state&&!f.stateBindings||!Array.isArray(e.args)||e.args.length!==sig.params.length)fail('invalid scalar call');for(let i=0;i<e.args.length;i++)bind(sub(e.args[i]),sig.params[i]);bind(t,sig.ret);break;}
    case 'callback_call':{const cb=stateCallbacks[e.callback];if(!cb||cb.index!==e.callback)fail('invalid callback owner');bind(sub(e.arg),'num');bind(t,'hostrec:'+e.callback);break;}
    case 'callback_record_compare':{const cb=stateCallbacks[e.callback];if(!cb||JSON.stringify(e.fields)!==JSON.stringify(cb.fields.map((x,index)=>({...x,index}))))fail('invalid callback comparator plan');bind(sub(e.left),'hostrec:'+e.callback);bind(sub(e.right),'hostrec:'+e.callback);bind(t,'num');break;}
    default:fail('unsupported expression '+e.op+' (external effects and reference escape are forbidden)');
   }
   return t;
 }
 function declare(id,t,mutable,env){if(!Number.isSafeInteger(id)||vars.has(id))fail('duplicate binding');vars.set(id,{t,mutable});env.add(id);}
 function block(xs,parent,depth=0){
   const env=new Set(parent);
   for(const x of xs){
     const sub=e=>expr(e,env,depth);
     switch(x.op){
      case 'let':declare(x.id,sub(x.value),!!x.mutable,env);break;
      case 'grid_init':if(!Array.isArray(x.rows)||x.rows.length>4096||x.rows.some(r=>!Array.isArray(r)||r.length>64))fail('invalid grid literal');for(const r of x.rows)for(const v of r)bind(sub(v),'num');declare(x.id,bind(tv(),'grid'),false,env);break;
      case 'grid_append':case 'grid_insert_copy':case 'grid_insert_move':case 'grid_take_suffix':case 'grid_clear':case 'grid_row_clear':case 'grid_row_push':case 'grid_row_splice':
       if(!env.has(x.id)||root(vars.get(x.id).t).k!=='grid')fail('nested vector not in scope');
       if(x.op.startsWith('grid_row_')||x.op==='grid_take_suffix')bind(sub(x.ref),'gridref:'+x.id);
       if(x.op==='grid_insert_copy'||x.op==='grid_insert_move')bind(sub(x.index),'num');
       if(x.op==='grid_row_splice'){bind(sub(x.start),'num');bind(sub(x.count),'num');}
       if(x.op==='grid_take_suffix'){bind(sub(x.start),'num');declare(x.out,bind(tv(),'vector'),false,env);break;}
       if(x.op==='grid_insert_move'){if(!env.has(x.source)||root(vars.get(x.source).t).k!=='vector')fail('exclusive move source not in scope');env.delete(x.source);break;}
       if(['grid_append','grid_insert_copy','grid_row_push','grid_row_splice'].includes(x.op)){if(!Array.isArray(x.items)||x.items.length>64)fail('invalid nested vector insertion');for(const v of x.items)bind(sub(v),'num');}break;
      case 'vec_init':if(!Array.isArray(x.items))fail('invalid vector initializer');for(const v of x.items)bind(sub(v),'num');declare(x.id,bind(tv(),'vector'),false,env);break;
      case 'vec_splice':if(!env.has(x.id)||root(vars.get(x.id).t).k!=='vector')fail('vector not in scope');bind(sub(x.start),'num');bind(sub(x.count),'num');break;
      case 'vec_sort':if(!env.has(x.id)||root(vars.get(x.id).t).k!=='vector'||typeof x.descending!=='boolean')fail('invalid vector sort');break;
      case 'vec_push':if(!env.has(x.id)||root(vars.get(x.id).t).k!=='vector')fail('vector not in scope');bind(sub(x.value),'num');break;
      case 'map_init':declare(x.id,bind(tv(),'map'),false,env);break;
      case 'map_set_optional':case 'map_delete_optional':if(!env.has(x.id)||root(vars.get(x.id).t).k!=='map')fail('map not in scope');bind(sub(x.key),'opt_num');if(x.op==='map_set_optional')bind(sub(x.value),'num');break;
      case 'map_set':case 'map_delete':case 'map_clear':if(!env.has(x.id)||root(vars.get(x.id).t).k!=='map')fail('map not in scope');if(x.op!=='map_clear')bind(sub(x.key),'num');if(x.op==='map_set')bind(sub(x.value),'num');break;
      case 'declare':declare(x.id,tv(),true,env);break;
      case 'assign':if(!env.has(x.id)||!vars.get(x.id).mutable)fail('invalid assignment');unify(vars.get(x.id).t,sub(x.value));break;
      case 'delete_optional':{const a=ref(sub(x.object));pending.push({a,key:optionalPrefix+x.field,t:bind(tv(),'bool'),read:true,depth});break;}
      case 'set':case 'update_field':{
       const a=ref(sub(x.object)),t=sub(x.value);
       if(x.op==='update_field'){if(!['+','-','*','/'].includes(x.operator))fail('invalid update');bind(t,'num');}
       pending.push({a,key:x.field,t,read:x.op==='update_field',depth});break;
      }
      case 'set_dynamic_index':{
       const a=ref(sub(x.object)),t=sub(x.value);bind(sub(x.index),'num');pending.push({a,dense:true,t,read:true,depth});break;
      }
      case 'if':bind(sub(x.cond),'bool');block(x.yes,env,depth);block(x.no,env,depth);break;
      case 'block':block(x.body,env,depth);break;
      case 'while':bind(sub(x.cond),'bool');loops.push(x);block(x.body,env,depth+1);break;
      case 'break':case 'continue':if(!depth)fail('loop exit outside loop');break;
      case 'trap':if(!Number.isSafeInteger(x.code)||x.code<=0||x.code>255)fail('invalid trap status');break;
      case 'eval':sub(x.value);break;
      case 'return':bind(sub(x.value),f.ret);break;
      default:fail('unsupported statement '+x.op);
     }
   }
   return env;
 }
 const env=new Set();
 if(!primitive(f.ret)||!f.params.every(p=>primitive(p.kind)))fail('scalar ABI required');
 for(const p of f.params)declare(p.id,bind(tv(),p.kind),true,env);
 for(const b of stateBindings)declare(b.id,bind(tv(),b.kind),primitive(b.kind),env);
 block(f.body,env);
 // Shape constraints are solved after all assignments have been collected.
 // Recursive fields need no special case: the handle kind is a shape ID.
 let todo=pending.slice();
 while(todo.length){
  const rest=[];
  for(const p of todo){const k=root(p.a).k;if(!k){rest.push(p);continue;}
   if(!k.startsWith('r'))fail('field access without a concrete shape');
   const s=shapes[Number(k.slice(1))];
   if(p.dense){const fields=arrayFields(s.keys);if(!fields)fail('dynamic array index requires fixed dense shape');for(const key of fields){unify(s.fields.get(key),p.t);s.reads.set(key,s.reads.get(key)+Math.pow(4,Math.min(5,p.depth)));}continue;}
   const t=s?.fields.get(p.key);if(!t)fail('field absent from fixed shape: '+p.key);
   unify(t,p.t);if(p.read)s.reads.set(p.key,s.reads.get(p.key)+Math.pow(4,Math.min(5,p.depth)));
  }
  if(rest.length===todo.length)fail('unresolved object shape');todo=rest;
 }
 function resolved(t){const a=root(t);if(a.k)return a.k;if(a.ref)return 'null';fail('unresolved value type');}
 const kinds=new Map([...types].map(([e,t])=>[e,resolved(t)]));
 const bindings=new Map([...vars].map(([id,v])=>[id,{kind:resolved(v.t),mutable:v.mutable}]));
 const schema=shapes.map(s=>({id:s.id,fields:s.keys.map(k=>({name:k,kind:resolved(s.fields.get(k)),reads:s.reads.get(k)+(k.startsWith(optionalPrefix)?1:0)}))}));
 if(schema.some(s=>s.fields.some(f=>f.kind==='opt_num')))fail('optional numeric value cannot enter region record storage');
 // A region rollback can preserve preexisting objects even when their
 // scalar fields are read or mutated. With external handles in scope,
 // conservatively forbid all reference-valued field writes and assignments
 // to external reference bindings. No fresh handle can enter the old prefix.
 const marks=new Set(),provenance=new Set();
 for(const l of loops){
   const local=new Set(),used=new Set(),assigned=new Set();let alloc=false,refStore=false;
   const walk=v=>{if(!v||typeof v!=='object')return;
     if(v.op==='let'||v.op==='declare')local.add(v.id);
     if(v.op==='inline')v.params.forEach(id=>local.add(id));
     if(v.op==='var'||v.op==='assign')used.add(v.id);
     if(v.op==='assign')assigned.add(v.id);
     if(v.op==='set'&&isRef(kinds.get(v.value)))refStore=true;
     if(v.op==='object')alloc=true;
     for(const x of Object.values(v))if(typeof x==='object')Array.isArray(x)?x.forEach(walk):walk(x);
   };
   walk(l.body);walk(l.cond);
   // Condition allocations are excluded: their lifetime would cross the mark.
   let condAlloc=false;const ca=v=>{if(!v||typeof v!=='object')return;if(v.op==='object')condAlloc=true;for(const x of Object.values(v))if(typeof x==='object')Array.isArray(x)?x.forEach(ca):ca(x);};ca(l.cond);
   const outer=id=>!local.has(id)&&isRef(bindings.get(id)?.kind);
   if(alloc&&!condAlloc&&(![...used].some(outer)||readOnlyMarks&&!refStore&&![...assigned].some(outer)))marks.add(l);
   else if(readOnlyMarks&&provenanceMarks&&alloc&&!condAlloc&&provenanceRollback(l,{kinds,bindings},new Set([...bindings.keys()].filter(outer)))){marks.add(l);provenance.add(l);}
 }
 return {kinds,bindings,schema,marks,provenance};
}
// The resolved type certificate is replayed without union-find or shape
// discovery. The verifier checks every operation against its final kinds
// and independently audits region marks using lexical entry bindings.
function audit(f,a,signatures,stateBindings=[],stateCallbacks=[]){
 const defs=new Set();
 const kind=t=>primitive(t)||t==='opt_num'||t==='null'||isGridRef(t)||isHostRec(t)||(/^r\d+$/.test(t)&&a.schema[Number(t.slice(1))]?.id===Number(t.slice(1)));
 const same=(x,y)=>{if(x!==y)fail('resolved kind mismatch '+x+' / '+y);};
 const field=(t,k)=>{if(!/^r\d+$/.test(t))fail('audit: field base is not a concrete shape');const d=a.schema[Number(t.slice(1))]?.fields.find(f=>f.name===k);if(!d)fail('audit: absent field');return d.kind;};
 function e(x,env,forbidden){
  const t=a.kinds.get(x);if(!kind(t))fail('audit: invalid resolved kind');
  const sub=v=>e(v,env,forbidden);
  switch(x.op){
   case 'num':same(t,'num');break;
   case 'bool':same(t,'bool');break;
   case 'null':if(!isRef(t))fail('audit: null kind');break;
   case 'opt_none':same(t,'opt_num');break;
   case 'opt_some':same(sub(x.value),'num');same(t,'opt_num');break;
   case 'opt_present':case 'opt_truth':same(sub(x.value),'opt_num');same(t,'bool');break;
   case 'opt_value':if(!['require','coerce'].includes(x.mode))fail('audit: invalid optional projection');same(sub(x.value),'opt_num');same(t,'num');break;
   case 'opt_or':same(sub(x.value),'opt_num');same(sub(x.fallback),'num');same(t,'num');break;
   case 'opt_eq':case 'opt_same':same(sub(x.left),'opt_num');same(sub(x.right),'opt_num');same(t,'bool');break;
   case 'assign_expr':if(!env.has(x.id)||forbidden.has(x.id)||!a.bindings.get(x.id).mutable||!primitive(t))fail('audit: invalid scalar assignment expression');same(t,env.get(x.id));same(t,sub(x.value));break;
   case 'update':if(!env.has(x.id)||forbidden.has(x.id)||!a.bindings.get(x.id).mutable||!['+','-'].includes(x.operator)||typeof x.prefix!=='boolean')fail('audit: invalid update expression');same(env.get(x.id),'num');same(t,'num');break;
   case 'var':if(!env.has(x.id)||forbidden.has(x.id)||['map','vector','grid'].includes(env.get(x.id)))fail('audit: invalid reference scope');same(t,env.get(x.id));break;
   case 'grid_size':case 'grid_row_ref':case 'grid_row_size':case 'grid_row_get':case 'grid_row_get_optional':case 'grid_row_pop':case 'grid_row_search':
    same(env.get(x.id),'grid');if(x.op==='grid_row_ref'){same(sub(x.index),'num');same(t,'gridref:'+x.id);break;}if(x.op!=='grid_size')same(sub(x.ref),'gridref:'+x.id);if(x.op==='grid_row_get'||x.op==='grid_row_get_optional')same(sub(x.index),'num');
    if(x.op==='grid_row_get'||x.op==='grid_row_pop')same(sub(x.fallback),'num');
    if(x.op==='grid_row_search'){if(!['indexOf','includes'].includes(x.mode))fail('audit: invalid grid search');same(sub(x.value),'num');same(sub(x.start),'num');}
    same(t,x.op==='grid_row_get_optional'?'opt_num':x.op==='grid_row_search'&&x.mode==='includes'?'bool':'num');break;
   case 'vec_search':same(env.get(x.id),'vector');if(!['indexOf','includes'].includes(x.mode))fail('audit: invalid vector search mode');same(t,x.mode==='includes'?'bool':'num');same(sub(x.value),'num');same(sub(x.start),'num');break;
   case 'vec_size':case 'vec_get':case 'vec_get_optional':case 'vec_pop':case 'vec_reduce':{same(env.get(x.id),'vector');same(t,x.op==='vec_get_optional'?'opt_num':'num');if(x.op==='vec_get'||x.op==='vec_get_optional')same(sub(x.index),'num');if(x.op==='vec_get'||x.op==='vec_pop')same(sub(x.fallback),'num');if(x.op==='vec_reduce'){same(sub(x.initial),'num');const sig=signatures.get(x.function);if(!sig||sig.state||sig.ret!=='num'||sig.params.length!==2||sig.params.some(k=>k!=='num'))fail('audit: invalid vector reducer');}break;}
   case 'map_get_optional':case 'map_has_optional':case 'map_remove_optional':same(env.get(x.id),'map');same(sub(x.key),'opt_num');same(t,x.op==='map_get_optional'?'num':'bool');if(x.op==='map_get_optional')same(sub(x.fallback),'num');break;
   case 'map_size':case 'map_get':case 'map_has':case 'map_remove':same(env.get(x.id),'map');same(t,['map_has','map_remove'].includes(x.op)?'bool':'num');if(x.op!=='map_size')same(sub(x.key),'num');if(x.op==='map_get')same(sub(x.fallback),'num');break;
   case 'object':{
    if(!/^r\d+$/.test(t))fail('audit: invalid object kind');
    const fields=a.schema[Number(t.slice(1))].fields;
    if(x.fields.length!==fields.length||new Set(x.fields.map(f=>f.name)).size!==fields.length)fail('audit: incomplete initializer');
    for(const f of x.fields)same(sub(f.value),field(t,f.name));break;}
   case 'array_get':{const k=sub(x.object);if(!/^r\d+$/.test(k))fail('audit: array base');const fields=arrayFields(a.schema[Number(k.slice(1))].fields.map(f=>f.name));if(!fields)fail('audit: invalid dense shape');same(sub(x.index),'num');for(const key of fields)same(t,field(k,key));break;}
   case 'get':same(t,field(sub(x.object),x.field));break;
   case 'get_optional':case 'has_optional':{const k=sub(x.object);same(field(k,optionalPrefix+x.field),'bool');same(t,x.op==='get_optional'?'num':'bool');if(x.op==='get_optional'){same(field(k,x.field),'num');same(sub(x.fallback),'num');}break;}
   case 'unary':{const k=sub(x.value);if(x.operator==='!'){same(t,'bool');if(!primitive(k)&&!isRef(k))fail('audit: invalid truthiness');}else if(['-','~','abs','sqrt','floor','ceil','trunc','round'].includes(x.operator)){same(t,'num');same(k,'num');}else fail('audit: invalid unary');break;}
   case 'binary':{
    const l=sub(x.left),r=sub(x.right);same(l,r);
    if(['===','!=='].includes(x.operator)){if(l==='opt_num')fail('audit: optional equality requires explicit tag comparison');same(t,'bool');}
    else if(['&&','||'].includes(x.operator)){same(l,'bool');same(t,'bool');}
    else if(['<','>','<=','>='].includes(x.operator)){same(l,'num');same(t,'bool');}
    else{if(!['+','-','*','/','%','**','min','max','hypot'].includes(x.operator)&&!Object.hasOwn(bitOps,x.operator))fail('audit: unknown binary');same(l,'num');same(t,'num');}
    break;}
   case 'conditional':same(sub(x.cond),'bool');same(sub(x.yes),t);same(sub(x.no),t);break;
   case 'inline':{if(x.params.length!==x.args.length)fail('audit: inline arity');const values=x.args.map(sub),scope=new Map();for(let i=0;i<values.length;i++){if(x.paramKinds?.[i])same(values[i],x.paramKinds[i]);decl(x.params[i],values[i],scope);}const final=block(x.body,scope,forbidden,0);same(t,e(x.result,final,forbidden));if(x.retKind)same(t,x.retKind);break;}
   case 'call':{const sig=signatures.get(x.function);if(!sig||sig.state&&!f.stateBindings||x.args.length!==sig.params.length)fail('audit: call signature');same(t,sig.ret);for(let i=0;i<x.args.length;i++)same(sub(x.args[i]),sig.params[i]);break;}
   case 'callback_call':{const cb=stateCallbacks[x.callback];if(!cb||cb.index!==x.callback)fail('audit: invalid callback owner');same(sub(x.arg),'num');same(t,'hostrec:'+x.callback);break;}
   case 'callback_record_compare':{const cb=stateCallbacks[x.callback];if(!cb||JSON.stringify(x.fields)!==JSON.stringify(cb.fields.map((v,index)=>({...v,index}))))fail('audit: callback comparator plan');same(sub(x.left),'hostrec:'+x.callback);same(sub(x.right),'hostrec:'+x.callback);same(t,'num');break;}
   default:fail('audit: unsupported expression');
  }return t;
 }
 function decl(id,t,env){
  if(defs.has(id)||!a.bindings.has(id))fail('audit: duplicate or missing binding');
  same(t,a.bindings.get(id).kind);defs.add(id);env.set(id,t);
 }
 function block(xs,outer,forbidden,depth){
  const env=new Map(outer);
  for(const x of xs){
   const sub=v=>e(v,env,forbidden);
   switch(x.op){
    case 'let':decl(x.id,sub(x.value),env);break;
    case 'grid_init':if(!Array.isArray(x.rows)||x.rows.length>4096||x.rows.some(r=>!Array.isArray(r)||r.length>64))fail('audit: invalid grid literal');for(const r of x.rows)for(const v of r)same(sub(v),'num');decl(x.id,'grid',env);break;
    case 'grid_append':case 'grid_insert_copy':case 'grid_insert_move':case 'grid_take_suffix':case 'grid_clear':case 'grid_row_clear':case 'grid_row_push':case 'grid_row_splice':
     same(env.get(x.id),'grid');if(x.op.startsWith('grid_row_')||x.op==='grid_take_suffix')same(sub(x.ref),'gridref:'+x.id);if(x.op==='grid_insert_copy'||x.op==='grid_insert_move')same(sub(x.index),'num');
     if(x.op==='grid_row_splice'){same(sub(x.start),'num');same(sub(x.count),'num');}
     if(x.op==='grid_take_suffix'){same(sub(x.start),'num');decl(x.out,'vector',env);break;}
     if(x.op==='grid_insert_move'){same(env.get(x.source),'vector');env.delete(x.source);break;}
     if(['grid_append','grid_insert_copy','grid_row_push','grid_row_splice'].includes(x.op)){if(!Array.isArray(x.items)||x.items.length>64)fail('audit: invalid grid insertion');for(const v of x.items)same(sub(v),'num');}break;
    case 'vec_init':for(const v of x.items)same(sub(v),'num');decl(x.id,'vector',env);break;
    case 'vec_splice':same(env.get(x.id),'vector');same(sub(x.start),'num');same(sub(x.count),'num');break;
    case 'vec_sort':same(env.get(x.id),'vector');if(typeof x.descending!=='boolean')fail('audit: invalid sort direction');break;
    case 'vec_push':same(env.get(x.id),'vector');same(sub(x.value),'num');break;
    case 'map_init':decl(x.id,'map',env);break;
    case 'map_set_optional':case 'map_delete_optional':same(env.get(x.id),'map');same(sub(x.key),'opt_num');if(x.op==='map_set_optional')same(sub(x.value),'num');break;
    case 'map_set':case 'map_delete':case 'map_clear':same(env.get(x.id),'map');if(x.op!=='map_clear')same(sub(x.key),'num');if(x.op==='map_set')same(sub(x.value),'num');break;
    case 'declare':decl(x.id,a.bindings.get(x.id)?.kind,env);break;
    case 'assign':if(!env.has(x.id)||forbidden.has(x.id)||!a.bindings.get(x.id).mutable)fail('audit: invalid assignment');same(env.get(x.id),sub(x.value));break;
    case 'delete_optional':same(field(sub(x.object),optionalPrefix+x.field),'bool');break;
    case 'set':case 'update_field':{
     const t=field(sub(x.object),x.field);same(t,sub(x.value));if(x.op==='update_field')same(t,'num');break;}
    case 'set_dynamic_index':{
     const k=sub(x.object);if(!/^r\d+$/.test(k))fail('audit: dynamic array write base');const fields=arrayFields(a.schema[Number(k.slice(1))].fields.map(f=>f.name));if(!fields)fail('audit: invalid dense write shape');same(sub(x.index),'num');for(const key of fields)same(sub(x.value),field(k,key));break;}
    case 'if':same(sub(x.cond),'bool');block(x.yes,env,forbidden,depth);block(x.no,env,forbidden,depth);break;
    case 'block':block(x.body,env,forbidden,depth);break;
    case 'while':{
     const ban=new Set(forbidden);
     if(a.marks.has(x)){
      // Independently replay the escape obligation against lexical entry
      // roots, not the planner's local/used sets. Reference writes through
      // aliases of any entry root are conservatively prohibited.
      let touchesOld=false,storesRef=false,allocates=false;
      function scan(v,inCond){
       if(!v||typeof v!=='object')return;
       if(v.op==='object'){if(inCond)fail('audit: allocation in rollback condition');allocates=true;}
       if((v.op==='var'||v.op==='assign')&&isRef(env.get(v.id))){
        touchesOld=true;if(v.op==='assign')fail('audit: rollback assigns external reference');
       }
       if(v.op==='set'&&isRef(a.kinds.get(v.value)))storesRef=true;
       for(const y of Object.values(v))if(typeof y==='object')Array.isArray(y)?y.forEach(z=>scan(z,inCond)):scan(y,inCond);
      }
      scan(x.cond,true);scan(x.body,false);
      if(!allocates)fail('audit: empty rollback effect');
      if(touchesOld&&storesRef){
       // Replay against the actual lexical entry environment.
       if(!a.provenance.has(x)||!provenanceRollback(x,a,new Set(env.keys())))fail('audit: unsafe rollback effect');
      }
     }
     same(e(x.cond,env,ban),'bool');block(x.body,env,ban,depth+1);break;}
    case 'break':case 'continue':if(!depth)fail('audit: invalid loop exit');break;
    case 'trap':if(!Number.isSafeInteger(x.code)||x.code<=0||x.code>255)fail('audit: invalid trap status');break;
    case 'eval':sub(x.value);break;
    case 'return':same(sub(x.value),f.ret);if(!primitive(f.ret))fail('audit: escaping reference');break;
    default:fail('audit: unsupported statement');
   }
  }
  return env;
 }
 const env=new Map();for(const p of f.params)decl(p.id,p.kind,env);for(const b of stateBindings)decl(b.id,b.kind,env);block(f.body,env,new Set(),0);
 if(defs.size!==a.bindings.size)fail('audit: incomplete binding certificate');
}
// Bounded-age analysis for flat, nonescaping reference graphs. A ring is
// legal only when every reference to the row being reused has disappeared.
// Age -1 denotes null; max joins conservatively include every prior age.
// Definite assignment is checked separately from type inference, including
// untrusted HIR. A loop may execute zero times; its writes cannot initialize
// a binding after the loop. Branch joins retain every possibly-unset binding.
function auditDefinite(f){
 function read(x,unset){
  if(!x||typeof x!=='object')return;
  if((x.op==='var'||x.op==='update'||x.op==='assign_expr')&&unset.has(x.id))fail('possibly uninitialized local read');
  if(x.op==='inline'){for(const arg of x.args)read(arg,unset);const final=block(x.body,new Set());read(x.result,final);return;}
  for(const v of Object.values(x))if(typeof v==='object')Array.isArray(v)?v.forEach(z=>read(z,unset)):read(v,unset);
 }
 function block(xs,input){
  let unset=new Set(input);
  for(const x of xs)switch(x.op){
   case 'declare':unset.add(x.id);break;
   case 'let':case 'assign':read(x.value,unset);unset.delete(x.id);break;
   case 'grid_take_suffix':read(x.ref,unset);read(x.start,unset);unset.delete(x.out);break;
   case 'grid_insert_move':read(x.index,unset);if(unset.has(x.source))fail('possibly uninitialized or already moved vector');unset.add(x.source);break;
   case 'if':{read(x.cond,unset);const y=block(x.yes,unset),n=block(x.no,unset);unset=new Set([...y,...n]);break;}
   case 'block':unset=block(x.body,unset);break;
   case 'while':read(x.cond,unset);block(x.body,unset);break;
   default:read(x,unset);break;
  }
  return unset;
 }
 block(f.body,new Set());
}
function boundedRing(f,a){
 if(a.schema.length!==1||a.schema[0].fields.some(x=>isRef(x.kind)))return null;
 const allocations=[],loops=[],nodes=[];
 function scan(x){if(!x||typeof x!=='object')return;nodes.push(x);if(x.op==='object')allocations.push(x);if(x.op==='while')loops.push(x);for(const v of Object.values(x))if(typeof v==='object')Array.isArray(v)?v.forEach(scan):scan(v);}
 scan(f.body);
 // scan accepts arrays at the root as well.
 if(allocations.length!==1||loops.length!==1)return null;
 const loop=loops[0],allocation=allocations[0];
 const local=new Set(loop.body.filter(x=>x.op==='let').map(x=>x.id));
 const refs=[...a.bindings].filter(([,v])=>isRef(v.kind)).map(([id])=>id);
 const external=refs.filter(id=>!local.has(id));
 if(!external.length||a.marks.has(loop))return null;
 const reference=id=>isRef(a.bindings.get(id)?.kind);
 // Optional stable prefix: a single initially-null external root captures
 // the first allocation via an immediately following, unconditional
 // null-test. It has no other writes. Reserve row one permanently.
 let pin=null;
 const at=loop.body.findIndex(x=>['let','assign'].includes(x.op)&&x.value===allocation);
 if(at>=0){
  const capture=loop.body[at+1],target=loop.body[at].id,c=capture?.cond,write=capture?.yes?.[0];
  const root=c?.op==='binary'&&c.operator==='==='&&c.left?.op==='var'&&c.right?.op==='null'?c.left.id:null;
  if(root!==null&&root!==target&&external.includes(root)&&capture.op==='if'&&capture.yes.length===1&&capture.no.length===0&&write.op==='assign'&&write.id===root&&write.value.op==='var'&&write.value.id===target){
   const init=nodes.filter(x=>x.op==='let'&&x.id===root),writes=nodes.filter(x=>x.op==='assign'&&x.id===root);
   if(init.length===1&&init[0].value.op==='null'&&writes.length===1&&writes[0]===write)pin={id:root,branch:capture};
  }
 }
 // Reject conditional reference mutations, nested allocation, or control
 // exits. Scalar-only branches may observe references but cannot keep them.
 function scalarBlock(xs){return xs.every(x=>{
  if(x.op==='if')return scalarBlock(x.yes)&&scalarBlock(x.no);
  if(x.op==='block')return scalarBlock(x.body);
  return (x.op==='let'||x.op==='assign')&&!reference(x.id);
 });}
 function transfer(header,limit){
  const ages=new Map(header);let peak=0,allocs=0;
  for(const x of loop.body){
   if(pin&&x===pin.branch)continue; // pinned handle cannot point into reusable rows
   if(x.op==='if'||x.op==='block'){if(!scalarBlock([x]))return null;continue;}
   if(x.op!=='let'&&x.op!=='assign')return null;
   if(!reference(x.id))continue;
   const v=x.value;
   if(v===allocation){
    allocs++;
    // Age every still-referenced row before publishing the new handle.
    for(const [id,age] of ages)if(age>=0){const n=age+1;if(n>=limit)return null;ages.set(id,n);peak=Math.max(peak,n);}
    ages.set(x.id,0);
   }else if(v.op==='null')ages.set(x.id,-1);
   else if(v.op==='var'&&ages.has(v.id))ages.set(x.id,ages.get(v.id));
   else return null;
  }
  if(allocs!==1)return null;
  return {next:new Map(external.map(id=>[id,ages.get(id)??-1])),peak};
 }
 const initial=new Map(external.map(id=>[id,-1]));let header=initial;
 for(let i=0;i<65;i++){
  const t=transfer(header,65);if(!t)return null;
  const next=new Map(external.map(id=>[id,Math.max(header.get(id),t.next.get(id))]));
  if(external.every(id=>next.get(id)===header.get(id))){
   const transient=t.peak+1,capacity=transient+(pin?1:0);if(capacity>64)return null;
   // Recheck the inductive invariant at the selected transient capacity.
   const proof=transfer(header,transient);
   if(!proof||external.some(id=>proof.next.get(id)>header.get(id)))return null;
   return {allocation,capacity,pinnedSlots:pin?1:0,header:[...header],loop};
  }
  header=next;
 }
 return null;
}
// Two-generation region certificate for heterogeneous closed object graphs.
// Each shape allocates a fixed number of rows per iteration; all loop-carried roots are
// refreshed; reference edges are confined to their originating generation.
// Thus generation t-2 is unreachable when generation t overwrites it.
function closedGenerationRing(f,a){
 const nodes=[],loops=[],allocs=[];
 const scan=x=>{if(!x||typeof x!=='object')return;nodes.push(x);if(x.op==='while')loops.push(x);if(x.op==='object')allocs.push(x);for(const v of Object.values(x))if(typeof v==='object')Array.isArray(v)?v.forEach(scan):scan(v);};
 scan(f.body);
 if(loops.length!==1||allocs.length<2||nodes.some(x=>x.op==='inline'))return null;
 const l=loops[0];if(a.marks.has(l))return null;
 const inside=new Set();
 const collect=x=>{if(!x||typeof x!=='object')return;inside.add(x);for(const v of Object.values(x))if(typeof v==='object')Array.isArray(v)?v.forEach(collect):collect(v);};
 collect(l.body);
 const ref=id=>isRef(a.bindings.get(id)?.kind);
 const roots=new Set();
 for(const x of nodes){
  if(inside.has(x))continue;
  if(x.op==='object'||x.op==='assign'&&ref(x.id)||x.op==='set'&&isRef(a.kinds.get(x.value)))return null;
  if((x.op==='let'||x.op==='declare')&&ref(x.id)){
   if(x.op!=='let'||x.value.op!=='null')return null;roots.add(x.id);
  }
 }
 if(!roots.size)return null;
 const fresh=new Set(),locals=new Set(),refreshed=new Set(),entries=[],shapes=new Set();
 const newRef=e=>e?.op==='null'||e?.op==='var'&&fresh.has(e.id);
 function scalarTree(x){
  if(!x||typeof x!=='object')return true;
  if(['object','inline','while','continue','break','return'].includes(x.op))return false;
  if(['let','declare','assign'].includes(x.op)&&ref(x.id))return false;
  if(x.op==='set'&&isRef(a.kinds.get(x.value)))return false;
  return Object.values(x).every(v=>typeof v!=='object'||(Array.isArray(v)?v.every(scalarTree):scalarTree(v)));
 }
 if(!scalarTree(l.cond))return null;
 for(const x of l.body){
  if(x.op==='let'&&ref(x.id)){
   if(x.value.op==='object'){
    const kind=a.kinds.get(x.value),id=Number(kind.slice(1));
    if(!kind.startsWith('r'))return null;
    for(const fld of x.value.fields)if(isRef(a.kinds.get(fld.value))?!newRef(fld.value):!scalarTree(fld.value))return null;
    shapes.add(id);entries.push({id,allocation:x.value,capacity:2,pinnedSlots:0});
    fresh.add(x.id);
   }else if(x.value.op==='var'&&fresh.has(x.value.id)){fresh.add(x.id);}
   else return null;
   locals.add(x.id);continue;
  }
  if(x.op==='assign'&&ref(x.id)){
   if(!roots.has(x.id)||!newRef(x.value))return null;
   refreshed.add(x.id);continue;
  }
  if(x.op==='set'&&isRef(a.kinds.get(x.value))){
   if(x.object.op!=='var'||!fresh.has(x.object.id)||!newRef(x.value))return null;
   continue;
  }
  if(!scalarTree(x))return null;
 }
 if(entries.length!==allocs.length||shapes.size!==a.schema.length||[...roots].some(id=>!refreshed.has(id)))return null;
 if(allocs.some(x=>!entries.some(e=>e.allocation===x))||
    [...a.bindings].some(([id,b])=>isRef(b.kind)&&!locals.has(id)&&!roots.has(id)))return null;
 // All allocations are direct unconditional let statements. Group rows
 // of each shape into contiguous generation blocks; the cursor advances
 // once per allocation, so a capacity 2*count reuses only rows aged two
 // whole iterations, including when shapes are interleaved.
 const counts=new Map();for(const e of entries)counts.set(e.id,(counts.get(e.id)||0)+1);
 if([...counts.values()].some(n=>n>32))return null;
 for(const e of entries)e.capacity=2*counts.get(e.id);
 const regions=[...new Map(entries.map(e=>[e.id,e])).values()];
 return {entries,regions,loop:l,roots:[...roots]};
}
// Conservative integer certificates, derived only from definitions in HIR.
// The induction rule uses JS binary64 round-to-nearest: 0,+1,...,2^53
// are nonnegative exact integers; adding one at 2^53 leaves it unchanged.
function deriveIntegerFacts(f,parameterFacts=new Map()){
 const defs=new Map(),inits=new Map(),assigns=new Map(),memo=new Map(),visiting=new Set(),counterBounds=new Map();
 const M=2**53,unknownParams=new Set(f.params.map(p=>p.id));
 const add=(id,e)=>{if(!defs.has(id))defs.set(id,[]);defs.get(id).push(e);};
 const scan=x=>{if(!x||typeof x!=='object')return;
  if(x.op==='let'){add(x.id,x.value);inits.set(x.id,x.value);}
  if(x.op==='assign'){add(x.id,x.value);assigns.set(x.id,(assigns.get(x.id)||0)+1);}
  if(x.op==='inline')x.params.forEach((id,i)=>add(id,x.args[i]));
  for(const v of Object.values(x))if(typeof v==='object')Array.isArray(v)?v.forEach(scan):scan(v);
 };
 scan(f.body);
 const literal=e=>e?.op==='num'?Buffer.from(e.bits,'hex').readDoubleBE(0):null;
 const positive=(lo,hi)=>({lo,hi,positiveZero:true});
 const counters=new Set(),loopBounds=new Map(),executionCounts=new Map();
 const unit=(id,e)=>e?.op==='binary'&&e.operator==='+'&&e.left.op==='var'&&e.left.id===id&&literal(e.right)===1;
 for(const [id,init] of inits){
  const d=defs.get(id);
  if(literal(init)===0&&!Object.is(literal(init),-0)&&d.length>1&&d.length===1+(assigns.get(id)||0)&&d.slice(1).every(e=>unit(id,e)))counters.add(id);
 }
 // Structured backedge certificate. All writes to the counter must be
 // increments dominated by this loop condition, with at most one per
 // path; every path reaching the next iteration must increment once.
 // Continue lowering may have multiple syntactic increment sites.
 function paths(xs,id){
  let states=[['normal',0]];
  for(const x of xs){
   const next=[];
   for(const [kind,n] of states){
    if(kind!=='normal'){next.push([kind,n]);continue;}
    if(x.op==='if'){for(const [k,m] of [...paths(x.yes,id),...paths(x.no,id)])next.push([k,Math.min(2,n+m)]);}
    else if(x.op==='block'){for(const [k,m] of paths(x.body,id))next.push([k,Math.min(2,n+m)]);}
    else if(x.op==='continue')next.push(['back',n]);
    else if(x.op==='break'||x.op==='return')next.push(['exit',n]);
    else next.push(['normal',Math.min(2,n+(x.op==='assign'&&x.id===id?1:0))]);
   }
   states=[...new Map(next.map(x=>[x.join(':'),x])).values()];
  }
  return states;
 }
 function loops(xs){for(const x of xs){if(x.op==='while'){
   const c=x.cond,id=c?.left?.id,b=c?.right;
   if(c?.op==='binary'&&c.operator==='<'&&c.left.op==='var'&&counters.has(id)){
    const limit=b.op==='num'?literal(b):b.op==='var'&&unknownParams.has(b.id)&&!assigns.has(b.id)?parameterFacts.get(b.id)?.hi:null;
    let direct=0;
    function scan(xs){for(const z of xs){if(z.op==='assign'&&z.id===id)direct++;if(z.op==='if'){scan(z.yes);scan(z.no);}else if(z.op==='block')scan(z.body);}}
    scan(x.body);
    if(Number.isSafeInteger(limit)&&direct===assigns.get(id)){
     const ps=paths(x.body,id);
     if(ps.every(([,n])=>n<=1)){counterBounds.set(id,Math.max(0,limit));if(ps.every(([k,n])=>k==='exit'||n===1))loopBounds.set(x,BigInt(Math.max(0,limit)));}
    }
   }
   loops(x.body);
  }else if(x.op==='if'){loops(x.yes);loops(x.no);}else if(x.op==='block')loops(x.body);}}
 loops(f.body);
 // A syntactic update site can execute at most the product of enclosing
 // certified trip bounds. Unknown loops invalidate the accumulator proof.
 function counts(xs,m){for(const x of xs){
   if(x.op==='assign')executionCounts.set(x.value,m);
   else if(x.op==='if'){counts(x.yes,m);counts(x.no,m);}
   else if(x.op==='block')counts(x.body,m);
   else if(x.op==='while')counts(x.body,m===null||!loopBounds.has(x)?null:m*loopBounds.get(x));
 }}
 counts(f.body,1n);
 const maxExact=BigInt(M);
 const range=(lo,hi)=>lo>=-maxExact&&hi<=maxExact?positive(Number(lo),Number(hi)):null;
 function binding(id){
  if(unknownParams.has(id))return assigns.has(id)?null:parameterFacts.get(id)??null;
  if(counters.has(id))return positive(0,counterBounds.get(id)??M);
  if(visiting.has(id))return null;
  if(memo.has(id))return memo.get(id);
  visiting.add(id);const ds=defs.get(id);let out=null;
  if(ds?.length){
   // Exact nonnegative additive recurrence. Bounds use BigInt so a
   // binary64-rounded 2^53+1 cannot be mistaken for an exact integer.
   const init=literal(inits.get(id)),writes=ds.slice(1);
   if(Number.isSafeInteger(init)&&init>=0&&!Object.is(init,-0)&&writes.length&&ds.length===1+(assigns.get(id)||0)&&writes.every(e=>e.op==='binary'&&e.operator==='+'&&e.left.op==='var'&&e.left.id===id&&executionCounts.get(e)!=null)){
    let hi=BigInt(init),ok=true;
    for(const e of writes){const d=fact(e.right);if(!d||d.lo<0||!d.positiveZero){ok=false;break;}hi+=BigInt(d.hi)*executionCounts.get(e);if(hi>maxExact){ok=false;break;}}
    if(ok)out=range(BigInt(init),hi);
   }
   if(!out){const facts=ds.map(fact);if(facts.every(Boolean))out={lo:Math.min(...facts.map(x=>x.lo)),hi:Math.max(...facts.map(x=>x.hi)),positiveZero:facts.every(x=>x.positiveZero)};}
  }
  visiting.delete(id);memo.set(id,out);return out;
 }
 function fact(e){
  if(!e)return null;
  if(e.op==='num'){const x=literal(e);return Number.isInteger(x)&&Math.abs(x)<=M?{lo:x,hi:x,positiveZero:!Object.is(x,-0)}:null;}
  if(e.op==='var')return binding(e.id);
  if(e.op==='inline')return fact(e.result);
  if(e.op==='unary'&&e.operator==='~')return {lo:-2147483648,hi:2147483647,positiveZero:true};
  if(e.op==='binary'){
   const op=e.operator;
   if(Object.hasOwn(bitOps,op))return {lo:op==='>>>'?0:-2147483648,hi:op==='>>>'?4294967295:2147483647,positiveZero:true};
   const l=fact(e.left),r=fact(e.right);if(!l||!r)return null;
   if(op==='%'&&l.lo>=0&&l.positiveZero&&r.lo>0)return positive(0,Math.min(l.hi,r.hi-1));
   if(op==='+'&&l.positiveZero&&r.positiveZero)return range(BigInt(l.lo)+BigInt(r.lo),BigInt(l.hi)+BigInt(r.hi));
   if(op==='-'&&l.positiveZero&&r.positiveZero)return range(BigInt(l.lo)-BigInt(r.hi),BigInt(l.hi)-BigInt(r.lo));
   if(op==='*'&&l.lo>=0&&r.lo>=0&&l.positiveZero&&r.positiveZero)return range(BigInt(l.lo)*BigInt(r.lo),BigInt(l.hi)*BigInt(r.hi));
  }
  if(e.op==='conditional'){const l=fact(e.yes),r=fact(e.no);if(l&&r)return {lo:Math.min(l.lo,r.lo),hi:Math.max(l.hi,r.hi),positiveZero:l.positiveZero&&r.positiveZero};}
  return null;
 }
 return {fact,binding,counters:counters.size,boundedCounters:counterBounds.size,certifiedLoops:loopBounds.size};
}
function planFor(a,mode,prune){
 if(!['auto','aos','soa'].includes(mode))fail('invalid layout');
 return a.schema.map(s=>{
  const fields=s.fields.map(f=>({...f,stored:!prune||f.reads>0}));
  const active=fields.filter(f=>f.reads>0).length,stored=fields.filter(f=>f.stored).length;
  const followsReference=fields.some(f=>f.reads>0&&isRef(f.kind));
  // A read of a reference is a dependency for a later dereference. Favor
  // colocating hot fields along that chain. Eliminate write-only fields
  // first; do not pay for physical columns no observation can distinguish.
  const maxReads=Math.max(0,...fields.map(f=>f.reads));
  const hot=fields.filter(f=>f.stored&&f.reads>0&&f.reads*4>=maxReads).length;
  const layout=mode==='auto'?(stored>=4&&hot*2<=stored&&!followsReference&&hot>0?'soa':'aos'):mode;
  return {id:s.id,layout,fields,activeFields:active,storedFields:stored,hotFields:hot,referenceRead:followsReference};
 });
}
function verifyPlan(a,p){
 if(!Array.isArray(p)||p.length!==a.schema.length)fail('layout schema count mismatch');
 for(let i=0;i<p.length;i++){
  const s=a.schema[i],q=p[i];if(q.id!==i||!['aos','soa'].includes(q.layout)||!Array.isArray(q.fields)||q.fields.length!==s.fields.length)fail('invalid layout');
  for(let j=0;j<s.fields.length;j++){
   const logical=s.fields[j],physical=q.fields[j];
   if(physical.name!==logical.name||physical.kind!==logical.kind||typeof physical.stored!=='boolean')fail('layout field mapping mismatch');
   if(!physical.stored&&logical.reads>0)fail('layout erases an observable field');
  }
 }
}
// Separate checked emitter: all handles are one-based, zero is null,
// accesses are guarded against the current region extent, all rows fully
// initialized before publication. No raw addresses cross allocation calls.
function emitFunction(f,a,p,instrument,ring,extentChecks,integers,stackRing,group,integerStorage=false,trace=null,gc=false,stateBindings=[],signatures=new Map(),folds=new Map()){
 const rings=group?.regions??(ring?[{...ring,id:0}]:[]),byAllocation=new Map((group?.entries??rings).map(r=>[r.allocation,r])),stackIds=new Set(stackRing?rings.map(r=>r.id):[]);
 const lines=[],line=s=>lines.push(s);let seq=0;
 const stateIds=new Set(stateBindings.map(b=>b.id)),stateful=!!f.stateBindings;
 const event=(kind,shape=null,field=null,value=null)=>{if(trace){const id=trace.length;trace.push({function:f.name,kind,shape,field});line(value===null?'axs_feedback_hit('+id+');':'axs_feedback_max('+id+','+value+');');}};
 const u32=(e,v)=>integers?.fact(e)?'(uint32_t)(int64_t)('+v+')':'axs_u32('+v+')';
 const exact=e=>integerStorage&&integers?.fact(e)?.positiveZero;
 const intBinding=id=>integerStorage&&integers?.binding(id)?.positiveZero;
 const temp=(k,s,int=false)=>{const v='t'+seq++;line((k==='num'&&int?'int64_t':ct(k))+' '+v+' = '+s+';');return v;};
 const zero=k=>k==='opt_num'?'(AXSOptionalNum){0}':'0';
 const nv=(e,v)=>a.kinds.get(e)==='num'?'((double)'+v+')':v;
 const field=(e,k)=>{const t=a.kinds.get(e);if(!t?.startsWith('r'))fail('invalid field base');const i=Number(t.slice(1)),j=p[i].fields.findIndex(f=>f.name===k);if(j<0)fail('unknown field');return [i,j];};
 const marker=(i,j)=>p[i].fields.findIndex(f=>f.name===optionalPrefix+p[i].fields[j].name);
 const cell=(i,j,v)=>p[i].layout==='aos'?'r'+i+'.rows['+v+'-1].f'+j:'r'+i+'.f'+j+'['+v+'-1]';
 const guard=(i,v)=>line('if(!'+v+(extentChecks||!ring?' || '+v+'>r'+i+'.len':'')+(gc?' || !r'+i+'.alive['+v+'-1]':'')+'){*status=3;goto done;}');
 const gridRef=(x,expr)=>expr(x.ref);
 const gridRow=(x,expr)=>{const h=gridRef(x,expr),r='gr'+seq++;line('AXSVector *'+r+'=NULL;if(axs_stable_grid_row(&grid'+x.id+','+h+ ',&'+r+')!=AXS_STABLE_OK){*status=3;goto done;}');return r;};
 const gridItems=(xs,expr)=>{const vals=xs.map(v=>nv(v,expr(v)));if(!vals.length)return 'NULL';const n='items'+seq++;line('double '+n+'[] = {'+vals.join(',')+'};');return n;};
 const expr=e=>{
   const k=a.kinds.get(e);if(!k)fail('expression missing type');
   switch(e.op){
    case 'num':return exact(e)?temp(k,String(Buffer.from(e.bits,'hex').readDoubleBE(0))+'LL',true):temp(k,'axs_bits(UINT64_C(0x'+e.bits+'))');
    case 'bool':return temp(k,e.value?'1':'0');
    case 'null':return temp(k,'0');
    case 'opt_none':return temp(k,'(AXSOptionalNum){0,0}');
    case 'opt_some':{const v=expr(e.value);return temp(k,'(AXSOptionalNum){'+v+',1}');}
    case 'opt_present':{const v=expr(e.value);return temp(k,v+'.present');}
    case 'opt_truth':{const v=expr(e.value);return temp(k,'('+v+'.present && '+v+'.value!=0 && !isnan('+v+'.value))');}
    case 'opt_value':{const v=expr(e.value);if(e.mode==='require')line('if(!'+v+'.present){*status=3;goto done;}');return temp(k,e.mode==='require'?v+'.value':'('+v+'.present?'+v+'.value:NAN)');}
    case 'opt_or':{const v=expr(e.value),out=temp(k,'0');line('if('+v+'.present){'+out+'='+v+'.value;}else{');line(out+'='+expr(e.fallback)+';');line('}');return out;}
    case 'opt_eq':case 'opt_same':{const l=expr(e.left),r=expr(e.right);const eq=e.op==='opt_eq'?l+'.value=='+r+'.value':'axs_same_value('+l+'.value,'+r+'.value)';return temp(k,'('+l+'.present=='+r+'.present && (!'+l+'.present || '+eq+'))');}
    case 'var':return temp(k,'v'+e.id,exact(e));
    case 'assign_expr':{const v=expr(e.value);line('v'+e.id+' = '+v+';');return v;}
    case 'update':{const v=temp(k,'v'+e.id);line('v'+e.id+' = '+v+' '+e.operator+' 1.0;');return e.prefix?temp(k,'v'+e.id):v;}
    case 'grid_size':return temp(k,'(double)grid'+e.id+'.len');
    case 'grid_row_ref':{const x=expr(e.index),v=temp(k,'(AXSStableRowRef){0}');line('(void)axs_stable_grid_ref_at(&grid'+e.id+','+nv(e.index,x)+',&'+v+');');return v;}
    case 'grid_row_size':{const r=gridRow(e,expr);return temp(k,'(double)'+r+'->len');}
    case 'grid_row_get_optional':{const r=gridRow(e,expr),idx=expr(e.index),v=temp(k,'(AXSOptionalNum){0,0}');line('if(axs_vec_get('+r+','+nv(e.index,idx)+',&'+v+'.value))'+v+'.present=1;');return v;}
    case 'grid_row_get':case 'grid_row_pop':{
     const r=gridRow(e,expr),idx=e.op==='grid_row_get'?expr(e.index):null,v=temp(k,'0');
     line('if(!axs_vec_'+(idx===null?'pop':'get')+'('+r+(idx===null?'':','+nv(e.index,idx))+',&'+v+')){');line(v+' = '+expr(e.fallback)+';');line('}');return v;
    }
    case 'grid_row_search':{
     const r=gridRow(e,expr),v=expr(e.value),s=expr(e.start),includes=e.mode==='includes';
     return temp(k,'axs_vec_search('+r+','+nv(e.value,v)+','+nv(e.start,s)+','+(includes?1:0)+')'+(includes?'>=0':''));
    }
    case 'vec_search':{const v=expr(e.value),s=expr(e.start),includes=e.mode==='includes';return temp(k,'axs_vec_search(&vec'+e.id+','+nv(e.value,v)+','+nv(e.start,s)+','+(includes?1:0)+')'+(includes?'>=0':''));}
    case 'vec_size':return temp(k,'(double)vec'+e.id+'.len');
    case 'vec_get_optional':{const index=expr(e.index),v=temp(k,'(AXSOptionalNum){0,0}');line('if(axs_vec_get(&vec'+e.id+','+nv(e.index,index)+',&'+v+'.value))'+v+'.present=1;');return v;}
    case 'vec_get':case 'vec_pop':{const index=e.op==='vec_get'?expr(e.index):null,v=temp(k,'0');line('if(!axs_vec_'+(e.op==='vec_get'?'get':'pop')+'(&vec'+e.id+','+(index!==null?nv(e.index,index)+',':'')+'&'+v+')){');line(v+' = '+expr(e.fallback)+';');line('}');return v;}
    case 'vec_reduce':{if(folds.has(e.id))return temp(k,'fold'+e.id);if(instrument)fail('instrumented vector reducer unsupported');const init=expr(e.initial),v=temp(k,init),i='vi'+seq++;line('for(size_t '+i+'=0;'+i+'<vec'+e.id+'.len;'+i+'++){');line(v+'=axs_graph_checked_'+e.function+'(status,'+v+',vec'+e.id+'.data['+i+']);if(*status)goto done;');line('}');return v;}
    case 'map_size':return temp(k,'(double)map'+e.id+'.live');
    case 'map_has_optional':case 'map_remove_optional':{const key=expr(e.key);return temp(k,'axs_map_'+(e.op==='map_has_optional'?'has':'delete')+'_key(&map'+e.id+',axs_map_opt_key('+key+'))');}
    case 'map_get_optional':{const key=expr(e.key),v=temp(k,'0');line('if(!axs_map_get_key(&map'+e.id+',axs_map_opt_key('+key+'),&'+v+')){');line(v+' = '+expr(e.fallback)+';');line('}');return v;}
    case 'map_has':case 'map_remove':{const key=expr(e.key);return temp(k,'axs_map_'+(e.op==='map_has'?'has':'delete')+'(&map'+e.id+','+nv(e.key,key)+')');}
    case 'map_get':{const key=expr(e.key),v=temp(k,'0');line('if(!axs_map_get(&map'+e.id+','+nv(e.key,key)+',&'+v+')){');line(v+' = '+expr(e.fallback)+';');line('}');return v;}
    case 'object':{
      const i=Number(k.slice(1)),s=p[i],v=new Map();
      for(const f of e.fields)v.set(f.name,expr(f.value));
      let h;
      const reuse=byAllocation.get(e);
       if(reuse){
        h=temp(k,'ring_cursor'+i+'+1');
        line('if('+h+'>r'+i+'.len){'+(stackIds.has(i)?'':'if(!grow'+i+'(&r'+i+')){*status=2;goto done;}')+'r'+i+'.len='+h+';}');
        line('ring_cursor'+i+'='+h+'=='+reuse.capacity+'?'+reuse.pinnedSlots+':'+h+';');
      }else if(gc){
        h=temp(k,'0');line('if(r'+i+'.freeHead){'+h+'=r'+i+'.freeHead;r'+i+'.freeHead=r'+i+'.nextFree['+h+'-1];}else{if(!grow'+i+'(&r'+i+')){*status=2;goto done;}'+h+'=++r'+i+'.len;}');
        line('r'+i+'.alive['+h+'-1]=1;r'+i+'.mark['+h+'-1]=0;if(gc_since<SIZE_MAX)gc_since++;');
      }else{
        line('if(!grow'+i+'(&r'+i+')){*status=2;goto done;}');
        h=temp(k,'++r'+i+'.len');
      }
      event('alloc',i);event('peakRows',i,null,'r'+i+'.len');
      if(instrument){line('stats->objects++;');line('axs_graph_peak(stats,'+p.map(s=>'r'+s.id+'.len').join('+')+','+p.map(s=>'r'+s.id+'.cap*'+(s.layout==='aos'?'sizeof(Row'+s.id+')':(s.fields.filter(f=>f.stored).map(f=>'sizeof('+ct(f.kind)+')').join('+')||'0')).replace(/^/,'(')+')').join('+')+');');}
      for(let j=0;j<s.fields.length;j++)if(s.fields[j].stored)line(cell(i,j,h)+' = '+v.get(s.fields[j].name)+';');
      return h;
    }
    case 'array_get':{const v=expr(e.object),idx=expr(e.index),i=Number(a.kinds.get(e.object).slice(1)),fields=arrayFields(a.schema[i].fields.map(f=>f.name)),out=temp(k,'0');guard(i,v);line('if(!('+idx+'>=0 && '+idx+'<'+fields.length+') || trunc((double)'+idx+')!=(double)'+idx+'){*status=3;goto done;}');line('switch((size_t)'+idx+'){');for(const [index,key] of fields.entries()){const [,j]=field(e.object,key);line('case '+index+':');event('read',i,j);line(out+'='+cell(i,j,v)+';break;');}line('default:*status=3;goto done;}');return out;}
    case 'get':{const v=expr(e.object),[i,j]=field(e.object,e.field);guard(i,v);const m=marker(i,j);if(m>=0)line('if(!'+cell(i,m,v)+'){*status=3;goto done;}');event('read',i,j);return temp(k,cell(i,j,v));}
    case 'has_optional':case 'get_optional':{const v=expr(e.object),[i,j]=field(e.object,optionalPrefix+e.field);guard(i,v);if(e.op==='has_optional')return temp(k,cell(i,j,v));const [,payload]=field(e.object,e.field),out=temp(k,'0');line('if('+cell(i,j,v)+'){'+out+'='+cell(i,payload,v)+';}else{');line(out+'='+expr(e.fallback)+';');line('}');return out;}
    case 'unary':{const v=expr(e.value);if(['abs','sqrt','floor','ceil','trunc','round'].includes(e.operator)){const op=e.operator==='abs'?'fabs':e.operator==='round'?'axs_round':e.operator;return temp(k,op+'('+nv(e.value,v)+')');}if(e.operator==='~')return temp(k,(integerStorage?'axs_signed_i':'axs_signed')+'(~'+u32(e.value,v)+')',exact(e));if(e.operator==='!'&&a.kinds.get(e.value)==='num')return temp(k,'('+v+'==0 || isnan((double)'+v+'))');return temp(k,e.operator+'('+nv(e.value,v)+')');}
    case 'binary':{
      const l=expr(e.left),op=e.operator;
      if(op==='&&'||op==='||'){const v=temp(k,l);line('if('+ (op==='&&'?v:'!'+v)+'){');const r=expr(e.right);line(v+' = '+r+';');line('}');return v;}
      const r=expr(e.right);
      if(trace&&['===','!=='].includes(op)&&isRef(a.kinds.get(e.left))&&isRef(a.kinds.get(e.right))){line('if('+l+'=='+r+'){');event('aliasEqual');line('}else{');event('aliasDistinct');line('}');}
      if(op==='min'||op==='max')return temp(k,'axs_'+op+'('+l+','+r+')');
      if(op==='hypot')return temp(k,'hypot('+nv(e.left,l)+','+nv(e.right,r)+')');
      if(op==='%'){
       const a=integers?.fact(e.left),b=integers?.fact(e.right);
       if(a&&b&&a.lo>=0&&a.positiveZero&&b.lo>0)return temp(k,'('+ (exact(e)?'int64_t':'double') +')((uint64_t)'+l+' % (uint64_t)'+r+')',exact(e));
       return temp(k,'fmod('+l+','+r+')');
      }
      if(Object.hasOwn(bitOps,op)){
       const a=u32(e.left,l),b=u32(e.right,r);
       if(op==='imul')return temp(k,(integerStorage?'axs_signed_i':'axs_signed')+'((uint32_t)((uint64_t)('+a+')*('+b+')))',exact(e));
       if(['&','|','^'].includes(op))return temp(k,(integerStorage?'axs_signed_i':'axs_signed')+'(('+a+') '+op+' ('+b+'))',exact(e));
       if(op==='>>')return temp(k,'axs_shr_bits('+a+','+b+')',exact(e));
       if(op==='<<')return temp(k,(integerStorage?'axs_signed_i':'axs_signed')+'(('+a+') << (('+b+')&31))',exact(e));
       return temp(k,'('+(exact(e)?'int64_t':'double')+')(('+a+') >> (('+b+')&31))',exact(e));
      }
      if(op==='**'){if(e.right.op==='num'&&e.right.bits==='4000000000000000')return temp(k,nv(e.left,l)+' * '+nv(e.left,l));return temp(k,'axs_pow('+nv(e.left,l)+','+nv(e.right,r)+')');}
      if(exact(e)&&['+','-','*'].includes(op)&&exact(e.left)&&exact(e.right))return temp(k,l+' '+op+' '+r,true);
      return temp(k,nv(e.left,l)+' '+({'===':'==','!==':'!='}[op]||op)+' '+nv(e.right,r));
    }
    case 'inline':{const args=e.args.map(expr),v=temp(k,zero(k),exact(e));event('inlineCall',null,e.callee);line('{');for(let i=0;i<args.length;i++)line((a.bindings.get(e.params[i]).kind==='num'&&intBinding(e.params[i])?'int64_t':ct(a.bindings.get(e.params[i]).kind))+' v'+e.params[i]+' = '+args[i]+';');block(e.body,null);line(v+' = '+expr(e.result)+';');line('}');return v;}
    case 'call':{if(instrument)fail('instrumented scalar calls require a separate accounting protocol');const args=e.args.map(expr);event('call',null,e.function);const v=temp(k,'axs_graph_checked_'+e.function+'(status'+(signatures.get(e.function)?.state?', state':'')+(args.length?', '+args.join(', '):'')+')');line('if(*status)goto done;');return v;}
    case 'callback_call':{if(!stateful||instrument)fail('host callback requires stateful uninstrumented graph');const arg=expr(e.arg),v=temp(k,'axs_host_callback_call(state->c'+e.callback+','+nv(e.arg,arg)+')');line('if(!'+v+'){*status=5;goto done;}');return v;}
    case 'callback_record_compare':{
      if(!stateful||instrument)fail('host record compare requires stateful uninstrumented graph');const l=expr(e.left),r=expr(e.right),out=temp(k,'0');
      for(const f of e.fields){
        if(f.kind==='num'){
          const a='hn'+seq++,b='hn'+seq++;line('double '+a+'=axs_host_callback_num('+l+','+f.index+'),'+b+'=axs_host_callback_num('+r+','+f.index+');');line('if('+out+'==0 && '+a+'!='+b+')'+out+'='+a+'-'+b+';');
        }else if(f.kind==='string'){
          const c='hs'+seq++;line('int '+c+'=axs_host_callback_str_cmp('+l+','+f.index+','+r+','+f.index+');');line('if('+out+'==0 && '+c+'!=0)'+out+'=(double)'+c+';');
        }else fail('unsupported callback comparator field');
      }
      return out;
    }
    case 'conditional':{const c=expr(e.cond),v=temp(k,zero(k),exact(e));line('if('+c+'){');const y=expr(e.yes);line(v+' = '+y+';');line('}else{');const n=expr(e.no);line(v+' = '+n+';');line('}');return v;}
    default:fail('unsupported codegen expression');
   }
 };
 const restore=mark=>{if(mark!==null){for(const s of p)line('r'+s.id+'.len = m'+mark+'_'+s.id+';');if(instrument)line('stats->resets++;');}};
 const collect=scope=>{if(!gc)return;const roots=[...scope].flatMap(id=>{const k=a.bindings.get(id)?.kind;return k?.startsWith('r')?['{'+Number(k.slice(1))+',v'+id+'}']:[];});const n=seq++;line('if(gc_since>=gc_limit){GCRoot roots'+n+'[] = {'+(roots.join(',')||'{0,0}')+'};if(!gcCollect('+p.map(s=>'&r'+s.id).join(',')+',roots'+n+','+roots.length+',&gc_limit)){*status=2;goto done;}gc_since=0;}');};
 const foldPush=(id,value)=>{const p=folds.get(id);line('if(fold_len'+id+'==UINT32_MAX){*status=2;goto done;}++fold_len'+id+';fold'+id+'='+emitFoldExpression(p,'fold'+id,value)+';');};
 const block=(xs,mark=null,outerScope=new Set(),loopScope=null)=>{
  const scope=new Set(outerScope);
  for(const x of xs)switch(x.op){
   case 'grid_init':line('axs_stable_grid_clear(&grid'+x.id+');');for(const r of x.rows){const items=gridItems(r,expr),h='gh'+seq++;line('AXSStableRowRef '+h+';if(axs_stable_grid_append_copy(&grid'+x.id+','+items+','+r.length+ ',&'+h+')!=AXS_STABLE_OK){*status=2;goto done;}');}scope.add(x.id);break;
   case 'grid_append':{const items=gridItems(x.items,expr),h='gh'+seq++;line('AXSStableRowRef '+h+';if(axs_stable_grid_append_copy(&grid'+x.id+','+items+','+x.items.length+ ',&'+h+')!=AXS_STABLE_OK){*status=2;goto done;}');break;}
   case 'grid_insert_copy':{const index=expr(x.index),items=gridItems(x.items,expr),h='gh'+seq++,p='gp'+seq++;line('size_t '+p+'=axs_vec_start(grid'+x.id+'.len,'+nv(x.index,index)+');AXSStableRowRef '+h+';if(axs_stable_grid_insert_copy(&grid'+x.id+',(double)'+p+','+items+','+x.items.length+',&'+h+')!=AXS_STABLE_OK){*status=2;goto done;}');break;}
   case 'grid_insert_move':{const index=expr(x.index),h='gh'+seq++,p='gp'+seq++;line('size_t '+p+'=axs_vec_start(grid'+x.id+'.len,'+nv(x.index,index)+');AXSStableRowRef '+h+';int gst'+seq+'=axs_stable_grid_insert_move(&grid'+x.id+',(double)'+p+ ',&vec'+x.source+',&'+h+');if(gst'+seq+'!=AXS_STABLE_OK){*status=gst'+seq+'==AXS_STABLE_OOM?2:3;goto done;}');seq++;break;}
   case 'grid_take_suffix':{const h=gridRef(x,expr),r='gr'+seq++,start=expr(x.start),p='gp'+seq++,st='gst'+seq++;line('AXSVector *'+r+'=NULL;if(axs_stable_grid_row(&grid'+x.id+','+h+',&'+r+')!=AXS_STABLE_OK){*status=3;goto done;}size_t '+p+'=axs_vec_start('+r+'->len,'+nv(x.start,start)+');int '+st+'=axs_stable_grid_take_suffix(&grid'+x.id+','+h+',(double)'+p+ ',&vec'+x.out+');if('+st+'!=AXS_STABLE_OK){*status='+st+'==AXS_STABLE_OOM?2:3;goto done;}');scope.add(x.out);break;}
   case 'grid_clear':line('axs_stable_grid_clear(&grid'+x.id+');');break;
   case 'grid_row_clear':{const r=gridRow(x,expr);line(r+'->len=0;');break;}
   case 'grid_row_push':case 'grid_row_splice':{
    const r=gridRow(x,expr);
    const start=x.op==='grid_row_splice'?nv(x.start,expr(x.start)):null,count=x.op==='grid_row_splice'?nv(x.count,expr(x.count)):'0',items=gridItems(x.items,expr);
    line('if(!axs_vec_replace('+r+','+(start??'(double)'+r+'->len')+','+count+','+items+','+x.items.length+')){*status=2;goto done;}');break;
   }
   case 'vec_init':{if(folds.has(x.id)){const proof=folds.get(x.id);line('fold'+x.id+'=axs_bits(UINT64_C(0x'+proof.initial.bits+'));fold_len'+x.id+'=0;');for(const item of x.items){const v=expr(item);foldPush(x.id,nv(item,v));}}else{line('vec'+x.id+'.len=0;');for(const item of x.items){const v=expr(item);line('if(!axs_vec_push(&vec'+x.id+','+nv(item,v)+')){*status=2;goto done;}');}}scope.add(x.id);break;}
   case 'vec_splice':{const s=expr(x.start),n=expr(x.count);line('axs_vec_splice(&vec'+x.id+','+nv(x.start,s)+','+nv(x.count,n)+');');break;}
   case 'vec_sort':line('if(!axs_vec_sort(&vec'+x.id+','+(x.descending?1:0)+',status))goto done;');break;
   case 'vec_push':{const v=expr(x.value);if(folds.has(x.id))foldPush(x.id,nv(x.value,v));else line('if(!axs_vec_push(&vec'+x.id+','+nv(x.value,v)+')){*status=2;goto done;}');break;}
   case 'map_init':case 'map_clear':line('axs_map_reset(&map'+x.id+');');if(x.op==='map_init')scope.add(x.id);break;
   case 'map_set_optional':{const key=expr(x.key),v=expr(x.value);line('if(!axs_map_set_key(&map'+x.id+',axs_map_opt_key('+key+'),'+nv(x.value,v)+')){*status=2;goto done;}');break;}
   case 'map_delete_optional':{const key=expr(x.key);line('axs_map_delete_key(&map'+x.id+',axs_map_opt_key('+key+'));');break;}
   case 'map_set':{const key=expr(x.key),v=expr(x.value);line('if(!axs_map_set(&map'+x.id+','+nv(x.key,key)+','+nv(x.value,v)+')){*status=2;goto done;}');break;}
   case 'map_delete':{const key=expr(x.key);line('axs_map_delete(&map'+x.id+','+nv(x.key,key)+');');break;}
   case 'let':{const v=expr(x.value);line((a.bindings.get(x.id).kind==='num'&&intBinding(x.id)?'int64_t':ct(a.bindings.get(x.id).kind))+' v'+x.id+' = '+v+';');scope.add(x.id);break;}
   case 'declare':line((a.bindings.get(x.id).kind==='num'&&intBinding(x.id)?'int64_t':ct(a.bindings.get(x.id).kind))+' v'+x.id+(gc&&isRef(a.bindings.get(x.id).kind)?'=0':'')+';');scope.add(x.id);break;
   case 'assign':{const v=expr(x.value);line('v'+x.id+' = '+v+';');break;}
   case 'delete_optional':{const v=expr(x.object),[i,j]=field(x.object,optionalPrefix+x.field);guard(i,v);line(cell(i,j,v)+'=0;');break;}
   case 'set':case 'update_field':{const v=expr(x.object),[i,j]=field(x.object,x.field);guard(i,v);const m=marker(i,j);if(m>=0&&x.op==='update_field')line('if(!'+cell(i,m,v)+'){*status=3;goto done;}');
     event('write',i,j);if(x.op==='update_field')event('read',i,j);const old=x.op==='update_field'?temp('num',cell(i,j,v)):null;
     const rhs=expr(x.value);if(p[i].fields[j].stored)line(cell(i,j,v)+' = '+(old!==null?old+' '+x.operator+' '+rhs:rhs)+';');if(m>=0)line(cell(i,m,v)+'=1;');break;}
   case 'set_dynamic_index':{const v=expr(x.object),idx=expr(x.index),rhs=expr(x.value),i=Number(a.kinds.get(x.object).slice(1)),fields=arrayFields(a.schema[i].fields.map(f=>f.name));guard(i,v);line('if(!('+idx+'>=0 && '+idx+'<'+fields.length+') || trunc((double)'+idx+')!=(double)'+idx+'){*status=3;goto done;}');line('switch((size_t)'+idx+'){');for(const [index,key] of fields.entries()){const [,j]=field(x.object,key);line('case '+index+':');event('write',i,j);line(cell(i,j,v)+'='+rhs+';break;');}line('default:*status=3;goto done;}');break;}
   case 'if':{const c=expr(x.cond);line('if('+c+'){');event('branchTrue');block(x.yes,mark,scope,loopScope);line('}else{');event('branchFalse');block(x.no,mark,scope,loopScope);line('}');break;}
   case 'block':line('{');block(x.body,mark,scope,loopScope);line('}');break;
   case 'while':{line('for(;;){');const c=expr(x.cond);line('if(!'+c+')break;');event('loopIteration');const m=!gc&&a.marks.has(x)?seq++:null;
     if(m!==null)for(const s of p)line('size_t m'+m+'_'+s.id+' = r'+s.id+'.len;');
     block(x.body,m,scope,scope);restore(m);collect(scope);line('}');break;}
   case 'continue':restore(mark);if(gc&&loopScope)collect(loopScope);line('continue;');break;
   case 'break':restore(mark);line('break;');break;
   case 'trap':line('*status='+x.code+';goto done;');break;
   case 'eval':expr(x.value);break;
   case 'return':{const v=expr(x.value);line('result = '+v+';goto done;');break;}
   default:fail('unsupported codegen statement');
  }
 };
 const name=f.name;if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)||name.startsWith('axs_'))fail('invalid function name');
 const ret=ct(f.ret),params=f.params.map(x=>ct(x.kind)+' v'+x.id);
 line(ret+' axs_graph_checked_'+name+'(int *status'+(stateful?', AXSState *state':'')+(instrument?', AXSGraphStats *stats':'')+(params.length?', '+params.join(', '):'')+'){');
 line('*status=0; '+ret+' result=0;');if(gc)line('size_t gc_since=0,gc_limit=128;');if(instrument)line('*stats=(AXSGraphStats){0};');
 for(const [id,b] of a.bindings)if(stateIds.has(id))continue;else if(b.kind==='map')line('AXSMap map'+id+'={0};');else if(b.kind==='vector'){if(folds.has(id))line('double fold'+id+'=0;uint32_t fold_len'+id+'=0;');else line('AXSVector vec'+id+'={0};');}else if(b.kind==='grid')line('AXSStableGrid grid'+id+'={0};');
 for(const s of p)line('Region'+s.id+' r'+s.id+'={0};');
 for(const r of rings){
   const s=p[r.id],cap=r.capacity,i=r.id;
   if(stackIds.has(i)){
    if(s.layout==='aos'){line('Row'+i+' ring_rows'+i+'['+cap+'];');line('r'+i+'.rows=ring_rows'+i+';');}
    else for(let j=0;j<s.fields.length;j++)if(s.fields[j].stored){line(ct(s.fields[j].kind)+' ring_f'+i+'_'+j+'['+cap+'];');line('r'+i+'.f'+j+'=ring_f'+i+'_'+j+';');}
    line('r'+i+'.cap='+cap+';');
   }
   line('size_t ring_cursor'+i+'=0;');
 }
 block(f.body,null,new Set([...f.params.map(x=>x.id),...stateIds]));line('*status=4;');line('done:');
 for(const [id,b] of a.bindings)if(stateIds.has(id))continue;else if(b.kind==='map')line('free(map'+id+'.slots);');else if(b.kind==='vector'){if(!folds.has(id))line('free(vec'+id+'.data);');}else if(b.kind==='grid')line('axs_stable_grid_destroy(&grid'+id+');');
 for(const s of p){if(stackIds.has(s.id))continue;if(gc)line('free(r'+s.id+'.alive);free(r'+s.id+'.mark);free(r'+s.id+'.nextFree);');if(s.layout==='aos')line('free(r'+s.id+'.rows);');else for(let j=0;j<s.fields.length;j++)if(s.fields[j].stored)line('free(r'+s.id+'.f'+j+');');}
 line('return result; }');
 if(!stateful)line(ret+' axs_graph_'+name+'('+ (params.join(', ')||'void') +'){int status=0; '+(instrument?'AXSGraphStats stats; ':'')+ret+' v=axs_graph_checked_'+name+'(&status'+(instrument?', &stats':'')+(params.length?', '+f.params.map(x=>'v'+x.id).join(', '):'')+');if(status)abort();return v;}');
 const code=lines.join('\n');
 const prefix={num:'v',bool:'v',vector:'vec',grid:'grid',map:'map'};
 const replacements=new Map(stateBindings.map(b=>[prefix[b.kind]+b.id,'(state->s'+b.slot+')']));
 return code.replace(/\b(?:v|vec|grid|map)\d+\b/g,k=>replacements.get(k)??k);
}
function declarations(p,ring,group,initialCapacity=new Map(),gc=false){
 const capacities=new Map((group?.entries??(ring?[{...ring,id:0}]:[])).map(r=>[r.id,r.capacity]));
 const l=[];
 for(const s of p){const i=s.id,stored=s.fields.map((f,j)=>({...f,j})).filter(f=>f.stored);
  if(s.layout==='aos')l.push('typedef struct {'+(stored.map(f=>ct(f.kind)+' f'+f.j+';').join('')||'unsigned char unused;')+'} Row'+i+';');
  l.push('typedef struct {size_t len,cap;'+(gc?'size_t freeHead;unsigned char *alive,*mark;size_t *nextFree;':'')+(s.layout==='aos'?'Row'+i+' *rows;':stored.map(f=>ct(f.kind)+' *f'+f.j+';').join(''))+'} Region'+i+';');
  l.push('static int grow'+i+'(Region'+i+' *r){if(r->len<r->cap)return 1;if(r->cap>SIZE_MAX/2)return 0;size_t n=r->cap?r->cap*2:'+(capacities.get(i)??initialCapacity.get(i)??32)+';');
  const cols=s.layout==='aos'?[['rows','Row'+i]]:stored.map(f=>['f'+f.j,ct(f.kind)]);
  if(gc)cols.push(['alive','unsigned char'],['mark','unsigned char'],['nextFree','size_t']);
  for(const [name,t] of cols)l.push('if(n>SIZE_MAX/sizeof('+t+'))return 0;'+t+' *p_'+name+'=realloc(r->'+name+',n*sizeof('+t+'));if(!p_'+name+')return 0;r->'+name+'=p_'+name+';');
  l.push('r->cap=n;return 1;}');
 }
 if(gc){
  // Iterative precise mark-sweep at loop backedges. All roots are current
  // lexical reference bindings; checked scalar ABI prevents external roots.
  // Queue capacity is bounded by physical row counts, each row marked once.
  const params=p.map(s=>'Region'+s.id+' *r'+s.id).join(','),args=p.map(s=>'r'+s.id).join(',');
  l.push('typedef struct {size_t shape,handle;} GCRoot;');
  l.push('static int gcMark('+params+',GCRoot *q,size_t *tail,size_t cap,size_t shape,size_t h){if(!h)return 1;switch(shape){');
  for(const s of p){const i=s.id;l.push('case '+i+':if(h>r'+i+'->len||!r'+i+'->alive[h-1])return 0;if(r'+i+'->mark[h-1])return 1;if(*tail>=cap)return 0;r'+i+'->mark[h-1]=1;q[(*tail)++]=(GCRoot){'+i+',h};return 1;');}
  l.push('default:return 0;}}');
  l.push('static int gcCollect('+params+',const GCRoot *roots,size_t n,size_t *limit){size_t cap=0,tail=0,live=0;');
  for(const s of p){const i=s.id;l.push('if(r'+i+'->len>SIZE_MAX-cap)return 0;cap+=r'+i+'->len;if(r'+i+'->len)memset(r'+i+'->mark,0,r'+i+'->len);');}
  l.push('if(cap>SIZE_MAX/sizeof(GCRoot))return 0;GCRoot *q=malloc((cap?cap:1)*sizeof(GCRoot));if(!q)return 0;for(size_t i=0;i<n;i++)if(!gcMark('+args+',q,&tail,cap,roots[i].shape,roots[i].handle))goto fail;');
  l.push('for(size_t head=0;head<tail;head++){size_t h=q[head].handle;switch(q[head].shape){');
  for(const s of p){const i=s.id;l.push('case '+i+':');for(const [j,f] of s.fields.entries())if(f.stored&&f.kind?.startsWith('r')){const cell=s.layout==='aos'?'r'+i+'->rows[h-1].f'+j:'r'+i+'->f'+j+'[h-1]';l.push('if(!gcMark('+args+',q,&tail,cap,'+Number(f.kind.slice(1))+','+cell+'))goto fail;');}l.push('break;');}
  l.push('default:goto fail;}}');
  for(const s of p){const i=s.id;l.push('r'+i+'->freeHead=0;for(size_t i=0;i<r'+i+'->len;i++){if(r'+i+'->alive[i]&&r'+i+'->mark[i]){live++;continue;}r'+i+'->alive[i]=0;r'+i+'->nextFree[i]=r'+i+'->freeHead;r'+i+'->freeHead=i+1;}');}
  l.push('free(q);*limit=live/2>128?live/2:128;return 1;fail:free(q);return 0;}');
 }
 return l.join('\n');
}
export function compileGraphHIR(hir,{layout='auto',plan,instrument=false,prune=true,ringReuse=true,extentChecks=false,integerFacts=true,inlineScalar=true,ringStack=true,bitwiseBits=true,readOnlyMarks=true,generationRing=true,provenanceMarks=true,integerStorage=false,guardedIntegers=false,feedback=false,semanticProfile=null,localGC=false,referenceLoops=false,semanticAudit=false,vectorFusion=true}={}){
 const state=validateGraphState(hir);
 if(state&&(instrument||feedback||localGC||guardedIntegers||semanticProfile))fail('unsupported state instrumentation or optimization');
 const semantic=semanticAudit||hir.features?.denseArrays||hir.features?.stableGrid||state?analyzeSemanticHIR(hir):null;
 const typedOwnership=hir.native_classes?.length?verifyTypedOwnership(hir):null;
 if(hir.version!==1||!Array.isArray(hir.functions)||!hir.functions.length)fail('unsupported HIR module or reference-valued call');
 if(hir.value_abi?.length)fail('value ABI is not supported by graph backend');
 const functions=[],chunks=[],signatures=new Map(),edges=new Map(),trace=[];
 if(localGC&&(instrument||feedback||guardedIntegers||semanticProfile))fail('localGC ablation must use generic graph backend');
 if(feedback&&(instrument||guardedIntegers||semanticProfile))fail('feedback collection requires generic uninstrumented baseline');
 if(semanticProfile&&(semanticProfile.version!==1||semanticProfile.hir!==hirDigest(hir)||!Array.isArray(semanticProfile.functions)||!Array.isArray(semanticProfile.events)))fail('semantic profile mismatch');
 const callEvents=semanticProfile?.events.filter(e=>['call','inlineCall'].includes(e.kind))??[];
 const callCounts=new Map();for(const e of callEvents)if(typeof e.field==='string'&&Number.isSafeInteger(e.count)&&e.count>=0)callCounts.set(e.field,(callCounts.get(e.field)||0)+e.count);
 const hotCalls=callEvents.length?new Set([...callCounts].filter(([,n])=>n>=64).map(([name])=>name)):null;
 const expanded=expandReferenceHelpers(lowerTailRecursion(lowerDenseArrays(hir,hir.features?.denseArrays===true)),inlineScalar,hotCalls,referenceLoops);
 if(guardedIntegers&&(!integerStorage||!integerFacts||instrument))fail('guarded integers require integerStorage, integerFacts and no instrumentation');
 if(expanded.some(f=>f.name.startsWith('__axs_guard_fast_')||f.name.startsWith('__axs_guard_generic_')))fail('reserved guard symbol');
 for(const f of expanded){
  if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(f.name)||f.name.startsWith('axs_')||signatures.has(f.name)||!primitive(f.ret)||!f.params.every(p=>primitive(p.kind)))fail('invalid scalar ABI or function name');
  signatures.set(f.name,{params:f.params.map(p=>p.kind),ret:f.ret,state:!!f.stateBindings});
  const calls=new Set();const scan=x=>{if(!x||typeof x!=='object')return;if(x.op==='call'||x.op==='vec_reduce')calls.add(x.function);for(const v of Object.values(x))if(typeof v==='object')Array.isArray(v)?v.forEach(scan):scan(v);};scan(f.body);edges.set(f.name,calls);
 }
 const visiting=new Set(),done=new Set();
 function visit(n){if(done.has(n))return;if(visiting.has(n)||!edges.has(n))fail('recursive or unresolved graph scalar call');visiting.add(n);for(const v of edges.get(n))visit(v);visiting.delete(n);done.add(n);}
 for(const n of edges.keys())visit(n);
 if(state)for(const f of expanded){
  const walk=(x,nested=false)=>{if(!x||typeof x!=='object')return;
   if(x.op==='call'&&signatures.get(x.function)?.state&&nested)fail('stateful call inside collection expression');
   const block=nested||typeof x.op==='string'&&/^(grid_|vec_|map_)/.test(x.op);
   for(const v of Object.values(x))if(typeof v==='object')Array.isArray(v)?v.forEach(z=>walk(z,block)):walk(v,block);
  };walk(f.body);
 }
 for(const f of expanded){
  const stateBindings=state?.bindings.get(f.name)??[],stateCallbacks=state?.callbacks??[];const a=infer(f,signatures,readOnlyMarks,provenanceMarks,stateBindings,stateCallbacks);let extended=!!f.stateBindings;function inspect(x,inInline=false){if(!x||typeof x!=='object')return;const inside=inInline||x.op==='inline';if(inside&&x.op==='while'||typeof x.op==='string'&&(x.op.startsWith('vec_')||x.op.startsWith('grid_')||x.op==='array_get'||x.op==='set_dynamic_index'||x.op==='update'||x.op==='assign_expr'||x.op.startsWith('opt_')||x.op.startsWith('map_')&&x.op.endsWith('_optional')))extended=true;for(const v of Object.values(x))if(typeof v==='object')Array.isArray(v)?v.forEach(z=>inspect(z,inside)):inspect(v,inside);}inspect(f.body);if(extended){if(localGC)fail('reference helper loops require whole-call region lifetime, not localGC');a.marks.clear();a.provenance.clear();}audit(f,a,signatures,stateBindings,stateCallbacks);auditDefinite(f);
  const folds=vectorFusion&&!instrument&&!feedback&&!semanticProfile&&!localGC?proveAppendFold(f,expanded):new Map();
  // The reducer has not necessarily appeared in emission order. Audit it
  // independently before any earlier producer can use a fused reducer.
  for(const proof of folds.values()){const r=expanded.find(x=>x.name===proof.reducer),ra=infer(r,signatures,readOnlyMarks,provenanceMarks);audit(r,ra,signatures);auditDefinite(r);}
  let foldIntegerSafe=folds.size>0;
  const inspectFold=x=>{if(!x||typeof x!=='object')return;if(typeof x.op==='string'&&(x.op==='inline'||x.op==='update'||x.op==='assign_expr'||x.op.startsWith('grid_')||x.op.startsWith('map_')||x.op.startsWith('opt_')||x.op.startsWith('vec_')&&!folds.has(x.id)||x.op==='array_get'))foldIntegerSafe=false;for(const v of Object.values(x))if(typeof v==='object')Array.isArray(v)?v.forEach(inspectFold):inspectFold(v);};inspectFold(f.body);
  const p=plan?structuredClone(plan.find(x=>x.name===f.name)?.schemas):planFor(a,layout,prune);
  const prof=semanticProfile?.functions.find(x=>x.name===f.name),initialCapacity=new Map();
  if(semanticProfile&&!plan&&layout==='auto')for(const schema of p){
   const events=semanticProfile.events.filter(e=>e.function===f.name&&e.shape===schema.id),counts=schema.fields.map((_,j)=>events.filter(e=>e.kind==='read'&&e.field===j).reduce((sum,e)=>sum+(Number.isSafeInteger(e.count)&&e.count>=0?e.count:0),0));
   const total=counts.reduce((x,y)=>x+y,0),max=Math.max(0,...counts),hot=counts.filter(x=>x>0&&x*4>=max).length;
   if(total>=64&&schema.storedFields>=4&&!schema.referenceRead)schema.layout=hot*2<=schema.storedFields?'soa':'aos';
   const peak=Math.max(0,...events.filter(e=>e.kind==='peakRows'&&Number.isSafeInteger(e.count)&&e.count>0).map(e=>e.count));
   if(peak>32)initialCapacity.set(schema.id,Math.min(4096,2**Math.ceil(Math.log2(peak))));
  }
  for(const shape of a.schema)for(const field of shape.fields)if(field.name.startsWith(optionalPrefix)){const payload=shape.fields.find(x=>x.name===field.name.slice(optionalPrefix.length));if(!hir.features?.optionalRecords||field.kind!=='bool'||payload?.kind!=='num')fail('invalid optional-field certificate');}
  verifyPlan(a,p);
  const gc=localGC&&p.length>0;
  const ring=!extended&&!gc&&ringReuse?boundedRing(f,a):null,group=!extended&&!gc&&ringReuse&&generationRing&&!ring?closedGenerationRing(f,a):null,integers=integerFacts&&(!extended||foldIntegerSafe)?deriveIntegerFacts(f):null;
  // Conservative upper bound: at most eight bytes per stored scalar field,
  // including row padding. Keep this local frame contribution <= 4096 B.
  // Larger rings retain the original checked heap-backed implementation.
  const rings=group?.regions??(ring?[{...ring,id:0}]:[]);
   const stackRing=!!(rings.length&&ringStack&&rings.reduce((n,r)=>n+r.capacity*Math.max(1,p[r.id].fields.filter(x=>x.stored).length)*8,0)<=4096);
  const ranges=new Map();
  for(const [i,param] of f.params.entries())if(param.kind==='num'){
   const b=prof?.parameters?.[i];
   if(semanticProfile){if(b&&Number.isSafeInteger(b.samples)&&b.samples>=4&&b.i32===b.samples&&Number.isInteger(b.lo)&&Number.isInteger(b.hi)&&b.lo>=-2147483648&&b.hi<=2147483647&&b.lo<=b.hi)ranges.set(param.id,{lo:b.lo,hi:b.hi,positiveZero:true});}
   else if(guardedIntegers)ranges.set(param.id,{lo:-2147483648,hi:2147483647,positiveZero:true});
  }
  const guarded=(!extended||foldIntegerSafe)&&guardedIntegers&&ranges.size>0;
  if(guarded&&feedback)fail('feedback and guards cannot combine');
  functions.push({appendFoldProofs:[...folds].map(([id,p])=>({id,reducer:p.reducer,appendSites:p.appendSites,initialItems:p.initialItems})),nativeGrids:[...a.bindings.values()].filter(b=>b.kind==='grid').length,nativeVectors:[...a.bindings.values()].filter(b=>b.kind==='vector').length,nativeMaps:[...a.bindings.values()].filter(b=>b.kind==='map').length,referenceLoops:extended,profileHotCalls:hotCalls?[...hotCalls]:null,localGC:!!gc,feedbackRanges:[...ranges],profileCapacity:[...initialCapacity],guardedIntegers:!!guarded,generationRing:group?{capacities:group.regions.map(r=>({shape:r.id,capacity:r.capacity})),roots:group.roots}:null,ringStorage:rings.length?(stackRing?'stack':'heap'):null,integerCounters:integers?.counters??0,boundedIntegerCounters:integers?.boundedCounters??0,certifiedIntegerLoops:integers?.certifiedLoops??0,integerStorage:!!(integerStorage&&integers),ringCapacity:ring?.capacity??null,pinnedSlots:ring?.pinnedSlots??0,ringHeader:ring?.header??null,name:f.name,exported:f.exported,params:f.params.map(x=>x.kind),ret:f.ret,schemas:p,iterationMarks:a.marks.size,provenanceMarks:a.provenance.size});
  // Different functions may use different schemas; scope generated helpers
  // via deterministic function prefix, not user-controlled identifiers.
  const prefix='g'+functions.length+'_';
  let text=declarations(p,ring,group,initialCapacity,gc)+'\n';
  if(!guarded)text+=emitFunction(f,a,p,instrument,ring,extentChecks,integers,stackRing,group,integerStorage,feedback?trace:null,gc,stateBindings,signatures,folds);
  else{
   const generic='__axs_guard_generic_'+f.name,fast='__axs_guard_fast_'+f.name;
   const facts=ranges;
   const fastFacts=deriveIntegerFacts(f,facts);functions.at(-1).fastBoundedCounters=fastFacts.boundedCounters;functions.at(-1).fastCertifiedLoops=fastFacts.certifiedLoops;
   text+=emitFunction({...f,name:generic},a,p,false,ring,extentChecks,integers,stackRing,group,integerStorage,null,false,stateBindings,signatures,folds)+'\n';
   text+=emitFunction({...f,name:fast},a,p,false,ring,extentChecks,fastFacts,stackRing,group,true,null,false,stateBindings,signatures,folds)+'\n';
   const params=f.params.map(x=>ct(x.kind)+' v'+x.id),args=f.params.map(x=>'v'+x.id),guard=f.params.filter(x=>ranges.has(x.id)).map(x=>{const b=ranges.get(x.id),v='v'+x.id;return '(axs_i32_guard('+v+') && '+v+'>='+b.lo+'.0 && '+v+'<='+b.hi+'.0)';}).join(' && ');
   text+=ct(f.ret)+' axs_graph_checked_'+f.name+'(int *status'+(params.length?', '+params.join(', '):'')+'){return ('+guard+')?axs_graph_checked_'+fast+'(status'+(args.length?', '+args.join(', '):'')+'):axs_graph_checked_'+generic+'(status'+(args.length?', '+args.join(', '):'')+');}\n';
   text+=ct(f.ret)+' axs_graph_'+f.name+'('+ (params.join(', ')||'void') +'){int status=0; '+ct(f.ret)+' v=axs_graph_checked_'+f.name+'(&status'+(args.length?', '+args.join(', '):'')+');if(status)abort();return v;}\n';
  }
  chunks.push(text.replace(/\b(Region\d+|Row\d+|grow\d+|GCRoot|gcMark|gcCollect)\b/g,prefix+'$1'));
 }
 if(new Set(functions.map(f=>f.name)).size!==functions.length||!functions.some(f=>f.exported))fail('invalid exports');
 const prototypes=instrument?'':([...signatures].map(([n,s])=>ct(s.ret)+' axs_graph_checked_'+n+'(int *'+(s.state?', AXSState *':'')+(s.params.length?', '+s.params.map(ct).join(', '):'')+');').join('\n')+'\n');
 const legacyU32='if(!isfinite(x)||x==0)return 0;double y=fmod(trunc(x),4294967296.0);if(y<0)y+=4294967296.0;return (uint32_t)y;';
 // For finite normal binary64, x = sign * significand * 2^(e-52).
 // e<0 truncates to zero; e>=84 has no low 32 bits (also covers NaN/Inf).
 // All shifts below are in [0,52] or [0,31]; unsigned negation is modulo 2^32.
 const bitU32='uint64_t u;memcpy(&u,&x,8);unsigned e=(unsigned)((u>>52)&2047);if(e<1023||e>=1107)return 0;unsigned k=e-1023;uint64_t m=(u&UINT64_C(0xfffffffffffff))|UINT64_C(0x10000000000000);uint32_t r=k<52?(uint32_t)(m>>(52-k)):(uint32_t)m<<(k-52);return u>>63?UINT32_C(0)-r:r;';
 const numeric='static int axs_i32_guard(double x){return x>=-2147483648.0&&x<=2147483647.0&&trunc(x)==x&&(x!=0.0||!signbit(x));}\nstatic uint32_t axs_u32(double x){if(x>=-4294967296.0&&x<4294967296.0)return (uint32_t)(int64_t)x;'+(bitwiseBits?bitU32:legacyU32)+'}\nstatic int64_t axs_signed_i(uint32_t x){return x>=UINT32_C(2147483648)?(int64_t)x-INT64_C(4294967296):(int64_t)x;}\nstatic double axs_signed(uint32_t x){return (double)axs_signed_i(x);}\nstatic double axs_and(double a,double b){return axs_signed(axs_u32(a)&axs_u32(b));}\nstatic double axs_or(double a,double b){return axs_signed(axs_u32(a)|axs_u32(b));}\nstatic double axs_xor(double a,double b){return axs_signed(axs_u32(a)^axs_u32(b));}\nstatic double axs_shl(double a,double b){return axs_signed(axs_u32(a)<<(axs_u32(b)&31));}\nstatic double axs_ushr(double a,double b){return (double)(axs_u32(a)>>(axs_u32(b)&31));}\nstatic double axs_shr_bits(uint32_t x,uint32_t b){uint32_t n=b&31;uint32_t y=x>>n;if(n&&(x&UINT32_C(2147483648)))y|=UINT32_MAX<<(32-n);return axs_signed(y);}\n';
 const pre='typedef struct {double value; int present;} AXSOptionalNum;\n#include <stdint.h>\n#include <float.h>\n_Static_assert(sizeof(double)==8 && DBL_MANT_DIG==53 && DBL_MAX_EXP==1024, "binary64 required");\n#include <stddef.h>\n#include <stdlib.h>\n#include <string.h>\n#include <math.h>\n'+(state?.callbacks?.length?'extern uintptr_t axs_host_callback_call(uintptr_t,double);\nextern double axs_host_callback_num(uintptr_t,uint32_t);\nextern int axs_host_callback_str_cmp(uintptr_t,uint32_t,uintptr_t,uint32_t);\n':'')+'static double axs_round(double x){double f=floor(x);return copysign(x-f>=0.5?f+1.0:f,x);}\nstatic int axs_same_value(double a,double b){return (a==b&&(a!=0.0||!!signbit(a)==!!signbit(b)))||(isnan(a)&&isnan(b));}\nstatic double axs_bits(uint64_t u){double d;memcpy(&d,&u,8);return d;}\nstatic double axs_min(double a,double b){if(isnan(a)||isnan(b))return NAN;if(a==0&&b==0)return signbit(a)||signbit(b)?-0.0:0.0;return a<b?a:b;}\nstatic double axs_max(double a,double b){if(isnan(a)||isnan(b))return NAN;if(a==0&&b==0)return signbit(a)&&signbit(b)?-0.0:0.0;return a>b?a:b;}\n';
 const feedbackCode=feedback?'static uint64_t axs_feedback_counts['+Math.max(1,trace.length)+'];\nstatic void axs_feedback_hit(size_t i){if(axs_feedback_counts[i]<UINT64_MAX)axs_feedback_counts[i]++;}\nstatic void axs_feedback_max(size_t i,size_t n){if(n>axs_feedback_counts[i])axs_feedback_counts[i]=n;}\nuint64_t axs_feedback_value(size_t i){return i<'+trace.length+'?axs_feedback_counts[i]:0;}\n':'';
 const usesGrid=functions.some(f=>f.nativeGrids)||state?.fields.some(f=>f.kind==='grid');
 return {version:1,backend:'region-graph-c',...(state?{state:{className:state.className,fields:state.fields,methods:state.methods,...(state.callbacks?.length?{callbacks:state.callbacks}:{}),...(state.ctor?{ctor:state.ctor}:{})}}:{}),...(semantic?{semantic}:{}),...(typedOwnership?{typedOwnership}:{}),instrument,feedback,feedbackEvents:trace,hir,functions,c:pre+(chunks.some(c=>c.includes('axs_pow('))?nativePowC:'')+numeric+(functions.some(f=>f.nativeMaps)||state?.fields.some(f=>f.kind==='map')?nativeMapC:'')+((functions.some(f=>f.nativeVectors)||usesGrid||state?.fields.some(f=>f.kind==='vector'))?nativeVectorC:'')+(usesGrid?nativeStableGridC:'')+graphStateC(state)+feedbackCode+(instrument?'typedef struct {size_t objects,resets,peakLive,peakBytes;} AXSGraphStats;\nstatic void axs_graph_peak(AXSGraphStats *s,size_t live,size_t bytes){if(live>s->peakLive)s->peakLive=live;if(bytes>s->peakBytes)s->peakBytes=bytes;}\n':'')+prototypes+chunks.join('\n'),proofBoundary:'fixed-shape typed HIR; scalar ABI; acyclic scalar calls and bounded internal reference helper specialization; no external references; checked handles; stable grid slot+epoch row identity with explicit move ownership; function/iteration region lifetime and bounded-age ring; not end-to-end formally verified'};
}
export function compileRegionGraph(file,{entries,dynamicMaps=false,optionalRecords=false,nativeClasses=false,finiteStringKeys=false,nativeVectors=false,inferJS=false,denseArrays=false,projectRoot,projectConfig,...opts}={}){
 let hir;
 try{hir=extractHIR(file,{entries,graphNumeric:true,dynamicMaps,optionalRecords,nativeClasses,finiteStringKeys,nativeVectors,inferJS,denseArrays,projectRoot,projectConfig});}
 catch(error){
  // Separate verified AOT path; never bypass a failed HIR verifier.
  if(!entries?.length||!nativeVectors||!denseArrays||!(opts.referenceLoops||dynamicMaps)||!String(error.message).includes('unsupported generic, generator or async semantics')||opts.instrument||opts.feedback||opts.localGC||opts.semanticProfile||opts.plan||opts.graphStateClass)throw error;
  hir=extractHIR(file,{entries,projectRoot,projectConfig,readonlyGraph:'generator'});
  return {...emitClosedGenerator(hir),hir};
 }
 return compileGraphHIR(hir,{...opts,referenceLoops:opts.referenceLoops||dynamicMaps});
}
export function linkRegionGraph(result,out,{entry,opt='3',pgoTrain,target='native'}={}){
 if(result.state)fail('stateful Graph requires state link ABI');
 if(target==='wasm'){if(pgoTrain)fail('WASM graph does not support native PGO');return linkWasmGraph(result,out,{entry,opt});}
 if(target!=='native')fail('unsupported Graph target');
 if(result.instrument||result.feedback)fail('instrumented graph requires explicit stats driver');
 if(!/^[0-3]$/.test(String(opt)))fail('invalid optimization level');
 const f=result.functions.find(f=>f.exported&&(!entry||f.name===entry));if(!f)fail('unknown entry');
 out=path.resolve(out);fs.mkdirSync(path.dirname(out),{recursive:true});
 const args=f.params.map((k,i)=>k==='bool'?'(strtod(argv['+(i+1)+'],0)!=0)':'strtod(argv['+(i+1)+'],0)');
 const wrapper='\n#include <stdio.h>\nint main(int argc,char **argv){if(argc!='+(args.length+1)+')return 2;int status=0;double v=axs_graph_checked_'+f.name+'(&status'+(args.length?', '+args.join(', '):'')+');if(status){fprintf(stderr,"AXS graph error %d\\n",status);return 3;}printf("%.17g\\n",v);return 0;}\n';
 fs.writeFileSync(out+'.c',result.c+wrapper);fs.writeFileSync(out+'.graph.json',JSON.stringify({functions:result.functions,proofBoundary:result.proofBoundary},null,2));
 linkNative(['-O'+opt,'-fno-fast-math','-ffp-contract=off',out+'.c',...(process.platform==='win32'?[]:['-lm'])],out,{pgoTrain});
 return out;
}
