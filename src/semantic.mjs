// G18.1: shared structured semantic vocabulary for HIR v1.
// Reports are conservative diagnostics, NOT proofs authorizing reclamation,
// alias elimination or code motion. Existing CIR/Graph verifiers remain mandatory.
import {createHash} from 'node:crypto';
import {extractHIR} from './frontend.mjs';
import {validateGraphState} from './graph-state-schema.mjs';
import {summarizeHeapEffects} from './heap-effects.mjs';
const fail=(at,why)=>{throw Error('semantic '+at+': '+why);};
const id=x=>Number.isSafeInteger(x)&&x>=0&&x<=0xffffffff;
const name=x=>typeof x==='string'&&x.length>0&&x.length<=4096;
const kinds=new Set(['num','bool','buffer','byte_buffer']);
const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const array=(x,at)=>{if(!Array.isArray(x))fail(at,'expected array');return x;};
const schema=(x,at,required,optional=[])=>{
 if(!obj(x))fail(at,'expected object');
 for(const k of required)if(!Object.hasOwn(x,k))fail(at,'missing '+k);
 for(const k of Object.keys(x))if(!required.includes(k)&&!optional.includes(k))fail(at,'unknown field '+k);
};
const exprSpec={
 num:['bits'],bool:['value'],null:[],var:['id'],update:['id','operator','prefix'],assign_expr:['id','value'],opt_none:[],opt_some:['value'],opt_present:['value'],opt_truth:['value'],opt_value:['value','mode'],opt_or:['value','fallback'],opt_eq:['left','right'],opt_same:['left','right'],object:['fields'],array:['items'],typed_array:['items','length'],owned_array:['length'],
 index_or:['object','index','fallback'],get:['object','field'],get_index:['object','index'],array_get:['object','index'],array_length:['object'],record_load:['buffer','index','stride','field'],
 conditional:['cond','yes','no'],unary:['operator','value'],binary:['operator','left','right'],call:['function','args'],callback_call:['callback','arg'],callback_record_compare:['callback','left','right','fields'],
 grid_size:['id'],grid_row_ref:['id','index'],grid_row_size:['id','ref'],grid_row_get:['id','ref','index','fallback'],grid_row_get_optional:['id','ref','index'],grid_row_pop:['id','ref','fallback'],grid_row_search:['id','ref','mode','value','start'],
 vec_search:['id','mode','value','start'],vec_size:['id'],vec_get:['id','index','fallback'],vec_get_optional:['id','index'],vec_pop:['id','fallback'],vec_reduce:['id','function','initial'],map_size:['id'],map_get:['id','key','fallback'],map_has:['id','key'],map_remove:['id','key'],map_get_optional:['id','key','fallback'],map_has_optional:['id','key'],map_remove_optional:['id','key'],
 get_optional:['object','field','fallback'],has_optional:['object','field']
};
const stmtSpec={
 let:['id','mutable','value'],declare:['id'],assign:['id','value'],set:['object','field','value'],
 set_index:['object','index','value'],set_dynamic_index:['object','index','value'],update_field:['object','field','operator','value'],
 if:['cond','yes','no'],while:['cond','body'],block:['body'],return:['value'],trap:['code'],eval:['value'],break:[],continue:[],
 grid_init:['id','rows'],grid_append:['id','items'],grid_insert_copy:['id','index','items'],grid_insert_move:['id','index','source'],grid_take_suffix:['id','ref','start','out'],grid_clear:['id'],grid_row_clear:['id','ref'],grid_row_push:['id','ref','items'],grid_row_splice:['id','ref','start','count','items'],
 vec_splice:['id','start','count'],vec_init:['id','items'],vec_push:['id','value'],vec_sort:['id','descending'],map_init:['id'],map_set:['id','key','value'],map_delete:['id','key'],map_clear:['id'],map_set_optional:['id','key','value'],map_delete_optional:['id','key'],delete_optional:['object','field']
};
const unary=new Set(['-','!','~','to_u8','to_u16','to_u32','to_i8','to_i16','to_i32','to_f32','abs','sqrt','floor','ceil','trunc','round']),binary=new Set(['+','-','*','/','%','<','<=','>','>=','===','!==','&&','||','&','|','^','<<','>>','>>>','**','min','max','hypot','imul','==','!=']);
const flags=['mayAllocate','mayFail','mayLoop','mayReturnReference','mayMutateReference'];
const sets=['reads','writes','calls'];
const effect=()=>Object.fromEntries([...flags.map(k=>[k,false]),...sets.map(k=>[k,new Set()])]);
function merge(a,b){let changed=false;for(const k of flags)if(b[k]&&!a[k]){a[k]=true;changed=true;}for(const k of sets)for(const v of b[k])if(!a[k].has(v)){a[k].add(v);changed=true;}return changed;}
const serial=e=>Object.fromEntries([...flags.map(k=>[k,e[k]]),...sets.map(k=>[k,[...e[k]].sort()])]);
function hash(x){return createHash('sha256').update(JSON.stringify(x)).digest('hex');}
// Independent forward must-initialization over the structured statement CFG.
// Reachability is conservative (no value feasibility assumptions). On normal
// edges, a declaration without an initializer kills its previous fact, even
// on re-entry into a loop. At merges only facts present on every path survive.
function definiteInitialization(f,edges,transfers){
 const succ=new Map();
 for(const {from,to,kind} of edges){if(kind==='may-fail')continue;const a=succ.get(from)??[];a.push(to);succ.set(from,a);}
 const state=new Map([['entry',new Set([...f.params,...f.stateBindings].map(p=>p.id))]]),queue=['entry'],queued=new Set(queue);
 let cursor=0,work=0;
 while(cursor<queue.length){
  const n=queue[cursor++];queued.delete(n);
  const before=state.get(n),out=new Set(before),t=transfers.get(n);
  work+=1+before.size;if(work>2000000)fail(f.name,'definite initialization analysis budget exceeded');
  if(t?.kill!==undefined)out.delete(t.kill);
  if(t?.gen!==undefined)out.add(t.gen);
  for(const to of succ.get(n)??[]){
   const old=state.get(to),next=old?new Set([...old].filter(x=>out.has(x))):new Set(out);
   work+=1+next.size+(old?.size??0);if(work>2000000)fail(f.name,'definite initialization analysis budget exceeded');
   if(!old||old.size!==next.size){state.set(to,next);if(!queued.has(to)){queue.push(to);queued.add(to);}}
  }
 }
 for(const [n,t] of transfers){const before=state.get(n);if(!before)continue;for(const x of t.reads)if(!before.has(x))fail(f.name+' '+n,'possibly uninitialized binding '+x);}
 return {reachableNodes:state.size,normalFallthrough:state.has('fallthrough'),work};
}
export function analyzeSemanticHIR(hir){
 if(!obj(hir)||hir.version!==1||!Array.isArray(hir.functions)||!hir.functions.length)fail('module','unsupported HIR version or empty functions');
 const owner=validateGraphState(hir);
 const signatures=new Map(),rows=[];
 for(const [inline,fs] of [[false,hir.functions],[true,hir.inline_functions??[]]])for(const f of array(fs,'functions')){
  if(!obj(f)||!name(f.name)||signatures.has(f.name)||!Array.isArray(f.params)||!Array.isArray(f.body))fail('function','invalid or duplicate signature');
  if(!inline&&(!kinds.has(f.ret)||typeof f.exported!=='boolean'))fail(f.name,'unsupported signature');
  const params=f.params.map(p=>{if(inline){if(!id(p))fail(f.name,'invalid inline parameter');return {id:p,kind:'unknown'};}if(!obj(p)||!id(p.id)||!kinds.has(p.kind))fail(f.name,'invalid parameter');return {id:p.id,kind:p.kind};});
  if(new Set(params.map(p=>p.id)).size!==params.length)fail(f.name,'duplicate parameter');
  const row={name:f.name,stateBindings:owner?.bindings.get(f.name)??[],inline,exported:!inline&&f.exported,params,ret:inline?'unknown':f.ret,body:f.body};signatures.set(f.name,row);rows.push(row);
 }
 const results=[];
 for(const f of rows){
  const stateSlots=new Map(f.stateBindings.map(b=>[b.id,b.slot]));
  const allocatedIds=new Set([...f.params,...f.stateBindings].map(p=>p.id)),direct=effect(),nodes=[],callSites=[];
  const nodeEffects=new Map(), edges=[],transfers=new Map(),mutable=new Map([...f.params.map(p=>[p.id,true]),...f.stateBindings.map(p=>[p.id,p.kind==='num'||p.kind==='bool'])]);
  const env0=new Map([...f.params.map(p=>[p.id,'value']),...f.stateBindings.map(p=>[p.id,['vector','grid','map'].includes(p.kind)?p.kind:'value'])]);
  const declare=(env,n,kind,at)=>{if(!id(n)||allocatedIds.has(n))fail(at,'duplicate or invalid binding');allocatedIds.add(n);env.set(n,kind);};
  const lookup=(env,n,kind,at)=>{if(!id(n)||!env.has(n)||(kind&&env.get(n)!==kind))fail(at,'invalid binding scope or category '+n);};
  function expression(x,env,e,at,depth=0){
   if(depth>256||!obj(x)||!Object.hasOwn(exprSpec,x.op))fail(at,'unsupported expression '+x?.op);
   schema(x,at,['op',...exprSpec[x.op]],['span']);
   const sub=(v,k)=>expression(v,env,e,at+'.'+k,depth+1),field=()=>{if(!name(x.field))fail(at,'invalid field');return x.field;};
   const rowref=(v,owner,k)=>{
    if(v?.op==='grid_row_ref'){if(v.id!==owner)fail(at+'.'+k,'row reference owner mismatch');sub(v,k);return;}
    if(v?.op==='var'){lookup(env,v.id,'gridref:'+owner,at+'.'+k);e.localReads.add(v.id);return;}
    fail(at+'.'+k,'stable row reference required');
   };
   const hostrec=(v,callback,k)=>{
    if(v?.op==='callback_call'){if(v.callback!==callback)fail(at+'.'+k,'callback record owner mismatch');sub(v,k);return;}
    if(v?.op==='var'){lookup(env,v.id,'hostrec:'+callback,at+'.'+k);e.localReads.add(v.id);return;}
    fail(at+'.'+k,'callback record required');
   };
   switch(x.op){
    case 'num':if(typeof x.bits!=='string'||!/^[0-9a-f]{16}$/i.test(x.bits))fail(at,'invalid binary64 bits');break;
    case 'bool':if(typeof x.value!=='boolean')fail(at,'invalid boolean');break;
    case 'null':case 'opt_none':break;
    case 'opt_some':case 'opt_present':case 'opt_truth':sub(x.value,'value');break;
    case 'opt_value':if(!['require','coerce'].includes(x.mode))fail(at,'invalid optional numeric mode');sub(x.value,'value');if(x.mode==='require')e.mayFail=true;break;
    case 'opt_or':sub(x.value,'value');sub(x.fallback,'fallback');break;
    case 'opt_eq':case 'opt_same':sub(x.left,'left');sub(x.right,'right');break;
    case 'var':lookup(env,x.id,'value',at);e.localReads.add(x.id);if(stateSlots.has(x.id))e.reads.add('state:'+stateSlots.get(x.id));break;
    case 'assign_expr':if(stateSlots.has(x.id)){e.writes.add('state:'+stateSlots.get(x.id));e.mayMutateReference=true;}lookup(env,x.id,'value',at);if(!mutable.get(x.id))fail(at,'invalid scalar assignment expression');e.localReads.add(x.id);sub(x.value,'value');break;
    case 'update':if(stateSlots.has(x.id)){e.reads.add('state:'+stateSlots.get(x.id));e.writes.add('state:'+stateSlots.get(x.id));e.mayMutateReference=true;}lookup(env,x.id,'value',at);if(!mutable.get(x.id)||!['+','-'].includes(x.operator)||typeof x.prefix!=='boolean')fail(at,'invalid scalar update');e.localReads.add(x.id);break;
    case 'object':{const seen=new Set();for(const [i,v] of array(x.fields,at).entries()){schema(v,at,['name','value']);if(!name(v.name)||seen.has(v.name))fail(at,'invalid or duplicate object field');seen.add(v.name);sub(v.value,'fields.'+i);}e.mayAllocate=e.mayFail=true;break;}
    case 'array':case 'typed_array':array(x.items,at).forEach((v,i)=>sub(v,'items.'+i));if(x.op==='typed_array'&&x.length!==null&&!id(x.length))fail(at,'invalid typed array length');e.mayAllocate=e.mayFail=true;break;
    case 'owned_array':sub(x.length,'length');e.mayAllocate=e.mayFail=true;break;
    case 'get':case 'get_optional':case 'has_optional':sub(x.object,'object');e.reads.add('field:'+field());e.mayFail=true;if(x.op==='get_optional')sub(x.fallback,'fallback');break;
    case 'array_get':sub(x.object,'object');sub(x.index,'index');e.reads.add('index');e.mayFail=true;break;
    case 'array_length':sub(x.object,'object');e.reads.add('length');e.mayFail=true;break;
    case 'get_index':sub(x.object,'object');if(!id(x.index))fail(at,'invalid fixed index');e.reads.add('index');e.mayFail=true;break;
    case 'index_or':sub(x.object,'object');sub(x.index,'index');sub(x.fallback,'fallback');e.reads.add('index');e.mayFail=true;break;
    case 'record_load':sub(x.buffer,'buffer');sub(x.index,'index');if(!id(x.stride)||x.stride===0||!id(x.field)||x.field>=x.stride)fail(at,'invalid record layout');e.reads.add('index');e.mayFail=true;break;
    case 'conditional':sub(x.cond,'cond');sub(x.yes,'yes');sub(x.no,'no');break;
    case 'unary':if(!unary.has(x.operator))fail(at,'unsupported unary operator');sub(x.value,'value');break;
    case 'binary':if(!binary.has(x.operator))fail(at,'unsupported binary operator');sub(x.left,'left');sub(x.right,'right');break;
    case 'call':{const callee=signatures.get(x.function);if(!callee||callee.stateBindings.length&&!f.stateBindings.length||!Array.isArray(x.args)||callee.params.length!==x.args.length)fail(at,'unknown call or arity');x.args.forEach((v,i)=>sub(v,'args.'+i));e.calls.add(x.function);callSites.push({at,callee:x.function,argumentBindings:x.args.map(v=>v.op==='var'?v.id:null)});break;}
    case 'callback_call':{
     const cb=owner?.callbacks?.[x.callback];if(!cb||cb.index!==x.callback)fail(at,'unknown callback owner');sub(x.arg,'arg');e.reads.add('callback:'+x.callback);e.mayFail=true;break;
    }
    case 'callback_record_compare':{
     const cb=owner?.callbacks?.[x.callback];if(!cb||!Array.isArray(x.fields)||JSON.stringify(x.fields)!==JSON.stringify(cb.fields.map((v,index)=>({...v,index}))))fail(at,'invalid callback record comparator plan');
     hostrec(x.left,x.callback,'left');hostrec(x.right,x.callback,'right');e.reads.add('callback-record:'+x.callback);break;
    }
    case 'grid_size':case 'grid_row_ref':case 'grid_row_size':case 'grid_row_get':case 'grid_row_get_optional':case 'grid_row_pop':case 'grid_row_search':{
     lookup(env,x.id,'grid',at);e.localReads.add(x.id);e.reads.add('nested-vector');
     if(x.op==='grid_row_ref'){sub(x.index,'index');e.mayFail=true;break;}
     if(x.op!=='grid_size'){rowref(x.ref,x.id,'ref');e.mayFail=true;}
     if(x.op==='grid_row_get'||x.op==='grid_row_get_optional')sub(x.index,'index');
     if(x.op==='grid_row_get'||x.op==='grid_row_pop')sub(x.fallback,'fallback');
     if(x.op==='grid_row_pop'){e.writes.add('nested-vector');e.mayMutateReference=true;}
     if(x.op==='grid_row_search'){if(!['indexOf','includes'].includes(x.mode))fail(at,'invalid grid search mode');sub(x.value,'value');sub(x.start,'start');e.mayLoop=true;}
     break;
    }
    case 'vec_search':lookup(env,x.id,'vector',at);if(!['indexOf','includes'].includes(x.mode))fail(at,'invalid vector search mode');e.localReads.add(x.id);sub(x.value,'value');sub(x.start,'start');e.reads.add('vector');e.mayLoop=true;break;
    case 'vec_size':case 'vec_get':case 'vec_get_optional':case 'vec_pop':case 'vec_reduce':lookup(env,x.id,'vector',at);e.localReads.add(x.id);e.reads.add('vector');if(x.op==='vec_get'||x.op==='vec_get_optional')sub(x.index,'index');if(x.op==='vec_get'||x.op==='vec_pop')sub(x.fallback,'fallback');if(x.op==='vec_pop'){e.writes.add('vector');e.mayMutateReference=true;}if(x.op==='vec_reduce'){sub(x.initial,'initial');const f=signatures.get(x.function);if(!f||f.stateBindings.length||f.params.length!==2||f.params.some(p=>p.kind!=='num')||f.ret!=='num')fail(at,'invalid reducer');e.calls.add(x.function);callSites.push({at,callee:x.function,argumentBindings:[null,null],implicit:'vector-reducer'});e.mayLoop=true;}break;
    case 'map_get_optional':case 'map_has_optional':case 'map_remove_optional':lookup(env,x.id,'map',at);e.localReads.add(x.id);e.reads.add('collection');sub(x.key,'key');if(x.op==='map_get_optional')sub(x.fallback,'fallback');if(x.op==='map_remove_optional'){e.writes.add('collection');e.mayMutateReference=true;}break;
    case 'map_size':case 'map_get':case 'map_has':case 'map_remove':lookup(env,x.id,'map',at);e.localReads.add(x.id);e.reads.add('collection');if(x.op!=='map_size')sub(x.key,'key');if(x.op==='map_get')sub(x.fallback,'fallback');if(x.op==='map_remove'){e.writes.add('collection');e.mayMutateReference=true;}break;
   }
  }
  // First walk in source order, recording lexical scope and local effects.
  function block(xs,env,at,loops=0,depth=0){
   if(depth>256)fail(at,'statement nesting limit');
   for(const [i,x] of array(xs,at).entries()){
    const loc=at+'.'+i;if(!obj(x)||!Object.hasOwn(stmtSpec,x.op))fail(loc,'unsupported statement '+x?.op);
    schema(x,loc,['op',...stmtSpec[x.op]],['span']);if(x.span!==undefined&&typeof x.span!=='string')fail(loc,'invalid span');
    const e=effect();e.localReads=new Set();nodeEffects.set(loc,e);const t={reads:e.localReads};transfers.set(loc,t);
    const sub=(v,k)=>expression(v,env,e,loc+'.'+k),field=()=>{if(!name(x.field))fail(loc,'invalid field');return x.field;};
    switch(x.op){
     case 'let':{
      if(typeof x.mutable!=='boolean')fail(loc,'invalid mutability');
      let category='value';
      if(x.value?.op==='grid_row_ref'){sub(x.value,'value');category='gridref:'+x.value.id;}
      else if(x.value?.op==='callback_call'){sub(x.value,'value');category='hostrec:'+x.value.callback;}
      else if(x.value?.op==='var'&&typeof env.get(x.value.id)==='string'&&env.get(x.value.id).startsWith('gridref:')){
       if(x.mutable)fail(loc,'stable row reference copy must be const');lookup(env,x.value.id,env.get(x.value.id),loc+'.value');e.localReads.add(x.value.id);category=env.get(x.value.id);
      }else if(x.value?.op==='var'&&typeof env.get(x.value.id)==='string'&&env.get(x.value.id).startsWith('hostrec:')){
       if(x.mutable)fail(loc,'callback record copy must be const');lookup(env,x.value.id,env.get(x.value.id),loc+'.value');e.localReads.add(x.value.id);category=env.get(x.value.id);
      }else sub(x.value,'value');
      declare(env,x.id,category,loc);mutable.set(x.id,x.mutable);t.gen=x.id;break;
     }
     case 'declare':declare(env,x.id,'value',loc);mutable.set(x.id,true);t.kill=x.id;break;
     case 'assign':if(stateSlots.has(x.id)){e.writes.add('state:'+stateSlots.get(x.id));e.mayMutateReference=true;}lookup(env,x.id,'value',loc);if(!mutable.get(x.id))fail(loc,'assignment to immutable binding '+x.id);sub(x.value,'value');t.gen=x.id;break;
     case 'grid_init':{const rows=array(x.rows,loc);if(rows.length>4096)fail(loc,'nested vector literal row limit');for(const [i,r] of rows.entries()){const items=array(r,loc);if(items.length>64)fail(loc,'nested vector row literal limit');items.forEach((v,j)=>sub(v,'rows.'+i+'.'+j));}declare(env,x.id,'grid',loc);t.gen=x.id;e.mayAllocate=e.mayFail=true;break;}
     case 'grid_append':case 'grid_insert_copy':case 'grid_insert_move':case 'grid_take_suffix':case 'grid_clear':case 'grid_row_clear':case 'grid_row_push':case 'grid_row_splice':{
      lookup(env,x.id,'grid',loc);e.localReads.add(x.id);e.reads.add('nested-vector');e.writes.add('nested-vector');e.mayMutateReference=e.mayFail=true;
      const rowref=(v,k)=>{if(v?.op==='grid_row_ref'){if(v.id!==x.id)fail(loc+'.'+k,'row reference owner mismatch');sub(v,k);}else if(v?.op==='var'){lookup(env,v.id,'gridref:'+x.id,loc+'.'+k);e.localReads.add(v.id);}else fail(loc+'.'+k,'stable row reference required');};
      if(x.op.startsWith('grid_row_')||x.op==='grid_take_suffix')rowref(x.ref,'ref');
      if(x.op==='grid_insert_copy'||x.op==='grid_insert_move')sub(x.index,'index');
      if(x.op==='grid_row_splice'){sub(x.start,'start');sub(x.count,'count');}
      if(x.op==='grid_take_suffix'){
       sub(x.start,'start');declare(env,x.out,'vector',loc);mutable.set(x.out,false);t.gen=x.out;e.mayAllocate=true;
      }
      if(x.op==='grid_insert_move'){
       lookup(env,x.source,'vector',loc);e.localReads.add(x.source);t.kill=x.source;env.delete(x.source);
      }
      if(['grid_append','grid_insert_copy','grid_row_push','grid_row_splice'].includes(x.op)){const items=array(x.items,loc);if(items.length>64)fail(loc,'nested vector append limit');items.forEach((v,i)=>sub(v,'items.'+i));e.mayAllocate=true;}
      if(x.op==='grid_clear'&&[...env.values()].some(v=>v==='gridref:'+x.id))fail(loc,'grid clear invalidates a live stable row reference');
      if(x.op==='grid_clear'||x.op==='grid_row_splice')e.mayLoop=true;break;
     }
     case 'vec_init':array(x.items,loc).forEach((v,i)=>sub(v,'items.'+i));declare(env,x.id,'vector',loc);t.gen=x.id;e.mayAllocate=e.mayFail=true;break;
     case 'vec_splice':lookup(env,x.id,'vector',loc);e.localReads.add(x.id);sub(x.start,'start');sub(x.count,'count');e.reads.add('vector');e.writes.add('vector');e.mayLoop=e.mayMutateReference=true;break;
     case 'vec_sort':lookup(env,x.id,'vector',loc);if(typeof x.descending!=='boolean')fail(loc,'invalid vector sort direction');e.localReads.add(x.id);e.reads.add('vector');e.writes.add('vector');e.mayAllocate=e.mayFail=e.mayLoop=e.mayMutateReference=true;break;
     case 'vec_push':lookup(env,x.id,'vector',loc);e.localReads.add(x.id);sub(x.value,'value');e.writes.add('vector');e.mayAllocate=e.mayFail=e.mayMutateReference=true;break;
     case 'map_init':declare(env,x.id,'map',loc);t.gen=x.id;e.mayAllocate=e.mayFail=true;break;
     case 'map_set_optional':case 'map_delete_optional':lookup(env,x.id,'map',loc);e.localReads.add(x.id);sub(x.key,'key');if(x.op==='map_set_optional'){sub(x.value,'value');e.mayAllocate=e.mayFail=true;}e.writes.add('collection');e.mayMutateReference=true;break;
     case 'map_set':case 'map_delete':case 'map_clear':lookup(env,x.id,'map',loc);e.localReads.add(x.id);if(x.op!=='map_clear')sub(x.key,'key');if(x.op==='map_set'){sub(x.value,'value');e.mayAllocate=e.mayFail=true;}e.writes.add('collection');e.mayMutateReference=true;break;
     case 'set':case 'update_field':case 'delete_optional':sub(x.object,'object');e.writes.add('field:'+field());e.mayMutateReference=e.mayFail=true;if(x.op==='update_field'){if(!binary.has(x.operator))fail(loc,'unsupported field update');e.reads.add('field:'+x.field);}if(x.op!=='delete_optional')sub(x.value,'value');break;
     case 'set_index':case 'set_dynamic_index':sub(x.object,'object');if(x.op==='set_index'){if(!id(x.index))fail(loc,'invalid fixed index');}else sub(x.index,'index');sub(x.value,'value');e.writes.add('index');e.mayMutateReference=e.mayFail=true;break;
     case 'if':sub(x.cond,'cond');block(x.yes,new Map(env),loc+'.yes',loops,depth+1);block(x.no,new Map(env),loc+'.no',loops,depth+1);break;
     case 'while':sub(x.cond,'cond');e.mayLoop=true;block(x.body,new Map(env),loc+'.body',loops+1,depth+1);break;
     case 'block':block(x.body,new Map(env),loc+'.body',loops,depth+1);break;
     case 'return':sub(x.value,'value');if(f.inline)e.mayReturnReference=true;break;
     case 'trap':if(!Number.isSafeInteger(x.code)||x.code<=0||x.code>255)fail(loc,'invalid trap status');e.mayFail=true;break;
     case 'eval':sub(x.value,'value');break;
     case 'break':case 'continue':if(!loops)fail(loc,'loop control outside loop');break;
    }
    merge(direct,e);
   }
  }
  block(f.body,env0,'body');
  const addEdge=(from,to,kind)=>edges.push({from,to,kind});
  // Statement-level CFG. Expression evaluation is atomic in this report;
  // short-circuit alternatives are conservatively joined for effects.
  function cfg(xs,at,next,loop){
   let entry=next;
   for(let i=xs.length-1;i>=0;i--){
    const x=xs[i],loc=at+'.'+i;nodes.push({id:loc,op:x.op,span:x.span??null});
    switch(x.op){
     case 'if':addEdge(loc,cfg(x.yes,loc+'.yes',entry,loop),'true');addEdge(loc,cfg(x.no,loc+'.no',entry,loop),'false');break;
     case 'while':addEdge(loc,cfg(x.body,loc+'.body',loc,{break:entry,continue:loc}),'true');addEdge(loc,entry,'false');break;
     case 'block':addEdge(loc,cfg(x.body,loc+'.body',entry,loop),'enter');break;
     case 'return':addEdge(loc,'return','return');break;
     case 'trap':addEdge(loc,'failure','failure');break;
     case 'break':addEdge(loc,loop.break,'break');break;
     case 'continue':addEdge(loc,loop.continue,'continue');break;
     default:addEdge(loc,entry,'next');
    }
    entry=loc;
   }return entry;
  }
  addEdge('entry',cfg(f.body,'body','fallthrough',null),'enter');
  const initialization=definiteInitialization(f,edges,transfers);
  results.push({f,direct,transitive:effect(),nodes,edges,nodeEffects,callSites,initialization});
 }
 const byName=new Map(results.map(r=>[r.f.name,r]));
 for(const r of results)merge(r.transitive,r.direct);
 // SCC-equivalent monotone least fixed point over finite union facts.
 // Detect recursive reachability separately: mayLoop is true for recursion.
 let changed=true,rounds=0;
 while(changed){changed=false;rounds++;for(const r of results){
  for(const callee of r.direct.calls)if(merge(r.transitive,byName.get(callee).transitive))changed=true;
  if(r.transitive.calls.has(r.f.name)&&!r.transitive.mayLoop){r.transitive.mayLoop=true;changed=true;}
 }}
 for(const r of results)for(const [loc,e] of r.nodeEffects){
  if(e.mayFail||[...e.calls].some(n=>byName.get(n).transitive.mayFail))r.edges.push({from:loc,to:'failure',kind:'may-fail'});
 }
 const report={version:1,hirDigest:hash(hir),scope:'structured HIR v1; lexical categories, mutability and CFG must-initialization; conservative may-effects, not an HTE transition proof or complete type verifier',fixedPointRounds:rounds,
  functions:results.map(({f,direct,transitive,nodes,edges,callSites,initialization})=>({name:f.name,exported:f.exported,inline:f.inline,params:f.params,...(f.stateBindings.length?{stateBindings:f.stateBindings}:{}),ret:f.ret,direct:serial(direct),effects:serial(transitive),callSites,initialization,cfg:{nodes:[{id:'entry',op:'entry'},{id:'return',op:'exit'},{id:'fallthrough',op:'exit'},{id:'failure',op:'exit'},...nodes],edges}}))};
 report.heapEffects=summarizeHeapEffects(hir,report);return report;
}
export function analyzeSemanticFile(file,opts={}){return analyzeSemanticHIR(extractHIR(file,opts));}
