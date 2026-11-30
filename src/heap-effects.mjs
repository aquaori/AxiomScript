// G18.2 HTE seed: finite allocation-site / parameter provenance and
// compositional MAY heap effects. No must-alias, lifetime, reachability,
// reclamation, or resource certificate is inferred from these facts.
// Reads of mutable fields are deliberately unknown. A site denotes all
// instances (not a unique object). Normal and exceptional effects are joined.
const scalar='scalar',nil='null',unknown='unknown';
const union=(...xs)=>new Set(xs.flatMap(x=>[...x]));
const eq=(a,b)=>a.size===b.size&&[...a].every(x=>b.has(x));
const cloneEnv=e=>new Map([...e].map(([k,v])=>[k,new Set(v)]));
const sameEnv=(a,b)=>a.size===b.size&&[...a].every(([k,v])=>b.has(k)&&eq(v,b.get(k)));
const joinEnv=(a,b)=>{const r=cloneEnv(a);for(const [k,v] of b)r.set(k,union(r.get(k)??[],v));return r;};
const blank=()=>({returns:new Set(),reads:new Set(),writes:new Set(),allocations:new Set(),stores:new Set(),calls:new Set()});
const categories=['returns','reads','writes','allocations','stores','calls'];
const key=(...parts)=>JSON.stringify(parts);
const addAll=(a,b)=>{let changed=false;for(const k of categories)for(const v of b[k])if(!a[k].has(v)){a[k].add(v);changed=true;}return changed;};
const sort=s=>[...s].sort();
function output(e){return {returns:sort(e.returns),reads:sort(e.reads).map(JSON.parse),writes:sort(e.writes).map(JSON.parse),allocations:sort(e.allocations),stores:sort(e.stores).map(JSON.parse),calls:sort(e.calls)};}
export function summarizeHeapEffects(hir,report){
 const fs=[...hir.functions,...(hir.inline_functions??[])],byName=new Map(fs.map(f=>[f.name,f]));
 const summaries=new Map(fs.map(f=>[f.name,blank()]));
 const reports=new Map(report.functions.map(f=>[f.name,f]));
 let work=0;
 function tick(){if(++work>2000000)throw Error('HTE analysis budget exceeded');}
 function local(f){
  const info=reports.get(f.name),out=blank(),stmts=new Map(),slots=new Map((info.stateBindings??[]).map(b=>[b.id,b]));
  function scan(xs,at){for(const [i,s] of xs.entries()){const loc=at+'.'+i;stmts.set(loc,s);if(s.op==='if'){scan(s.yes,loc+'.yes');scan(s.no,loc+'.no');}else if(s.op==='while'||s.op==='block')scan(s.body,loc+'.body');}}
  scan(f.body,'body');
  const edges=new Map();for(const e of info.cfg.edges){if(e.kind==='may-fail')continue;const a=edges.get(e.from)??[];a.push(e.to);edges.set(e.from,a);}
  const origins=(v,actual)=>v.startsWith('p:')?(actual[Number(v.slice(2))]??new Set([unknown])):new Set([v]);
  const emit=(set,targets,field)=>{for(const t of targets)set.add(key(t,field));};
  const store=(targets,field,values)=>{for(const t of targets)for(const v of values)out.stores.add(key(t,field,v));};
  function invoke(n,args){
   const e=summaries.get(n);if(!e||!byName.has(n))throw Error('HTE invalid call');
   out.calls.add(n);for(const c of e.calls)out.calls.add(c);for(const a of e.allocations)out.allocations.add(a);
   for(const k of ['reads','writes'])for(const v of e[k]){const [t,field]=JSON.parse(v);emit(out[k],origins(t,args),field);}
   for(const v of e.stores){const [t,field,val]=JSON.parse(v);store(origins(t,args),field,origins(val,args));}
   return union(...[...e.returns].map(v=>origins(v,args)));
  }
  function expr(x,env,at){
   tick();const sub=(v,k)=>expr(v,env,at+'.'+k);
   switch(x.op){
    case 'num':case 'bool':return new Set([scalar]);
    case 'null':return new Set([nil]);
    case 'var':if(slots.has(x.id)){emit(out.reads,new Set(['state:'+slots.get(x.id).slot]),'scalar');return new Set([scalar]);}return env.get(x.id)??new Set([unknown]);
    case 'update':if(slots.has(x.id)){emit(out.reads,new Set(['state:'+slots.get(x.id).slot]),'scalar');emit(out.writes,new Set(['state:'+slots.get(x.id).slot]),'scalar');}return new Set([scalar]);
    case 'opt_none':return new Set([scalar]);
    case 'assign_expr':sub(x.value,'value');if(slots.has(x.id))emit(out.writes,new Set(['state:'+slots.get(x.id).slot]),'scalar');return new Set([scalar]);
    case 'opt_some':case 'opt_present':case 'opt_truth':case 'opt_value':sub(x.value,'value');return new Set([scalar]);
    case 'opt_or':sub(x.value,'value');sub(x.fallback,'fallback');return new Set([scalar]);
    case 'opt_eq':case 'opt_same':sub(x.left,'left');sub(x.right,'right');return new Set([scalar]);
    case 'object':case 'array':case 'typed_array':case 'owned_array':{
     const site='a:'+f.name+':'+at,t=new Set([site]);out.allocations.add(site);
     if(x.op==='object')for(const [i,p] of x.fields.entries())store(t,p.name,sub(p.value,'fields.'+i));
     else if(x.op==='owned_array')sub(x.length,'length');
     else for(const [i,v] of x.items.entries())store(t,'[]',sub(v,'items.'+i));
     return t;
    }
    case 'get':case 'get_optional':case 'has_optional':{
     const t=sub(x.object,'object');emit(out.reads,t,x.field);
     if(x.op==='get_optional')return union(new Set([unknown]),sub(x.fallback,'fallback'));
     return new Set([x.op==='has_optional'?scalar:unknown]);
    }
    case 'array_length':{const t=sub(x.object,'object');emit(out.reads,t,'length');return new Set([scalar]);}
    case 'array_get':case 'get_index':case 'index_or':case 'record_load':{
     const t=sub(x.object??x.buffer,'object');emit(out.reads,t,'[]');if(typeof x.index==='object')sub(x.index,'index');
     if(x.op==='index_or')return union(new Set([unknown]),sub(x.fallback,'fallback'));return new Set([unknown]);
    }
    case 'conditional':sub(x.cond,'cond');return union(sub(x.yes,'yes'),sub(x.no,'no'));
    case 'unary':sub(x.value,'value');return new Set([scalar]);
    case 'binary':sub(x.left,'left');sub(x.right,'right');return new Set([scalar]);
    case 'call':return invoke(x.function,x.args.map((v,i)=>sub(v,'args.'+i)));
    case 'callback_call':sub(x.arg,'arg');out.reads.add(key('callback:'+x.callback,'record'));return new Set(['hostrec:'+x.callback]);
    case 'callback_record_compare':sub(x.left,'left');sub(x.right,'right');out.reads.add(key('callback:'+x.callback,'compare'));return new Set([scalar]);
    case 'grid_size':case 'grid_row_ref':case 'grid_row_size':case 'grid_row_get':case 'grid_row_get_optional':case 'grid_row_pop':case 'grid_row_search':{
     const t=env.get(x.id)??new Set([unknown]);emit(out.reads,t,'nested-vector');
     if(x.ref)sub(x.ref,'ref');if(x.index)sub(x.index,'index');if(x.fallback)sub(x.fallback,'fallback');
     if(x.op==='grid_row_search'){sub(x.value,'value');sub(x.start,'start');}
     if(x.op==='grid_row_pop')emit(out.writes,t,'nested-vector');return new Set([x.op==='grid_row_ref'?'rowref:'+x.id:scalar]);
    }
    case 'vec_search':{sub(x.value,'value');sub(x.start,'start');emit(out.reads,env.get(x.id)??new Set([unknown]),'vector');return new Set([scalar]);}
    case 'vec_size':case 'vec_get':case 'vec_get_optional':case 'vec_pop':case 'vec_reduce':{const t=env.get(x.id)??new Set([unknown]);emit(out.reads,t,'vector');if(x.op==='vec_get'||x.op==='vec_get_optional')sub(x.index,'index');if(x.op==='vec_pop')emit(out.writes,t,'vector');if(x.op==='vec_get'||x.op==='vec_pop')return union(new Set([scalar]),sub(x.fallback,'fallback'));if(x.op==='vec_reduce'){sub(x.initial,'initial');invoke(x.function,[new Set([scalar]),new Set([scalar])]);}return new Set([scalar]);}
    case 'map_has_optional':case 'map_remove_optional':case 'map_get_optional':{
     const t=env.get(x.id)??new Set([unknown]);emit(out.reads,t,'collection');sub(x.key,'key');if(x.op==='map_remove_optional')emit(out.writes,t,'collection');if(x.op==='map_get_optional')sub(x.fallback,'fallback');return new Set([scalar]);
    }
    case 'map_size':case 'map_has':case 'map_remove':case 'map_get':{
     const t=env.get(x.id)??new Set([unknown]);emit(out.reads,t,'collection');
     if(x.op!=='map_size')sub(x.key,'key');if(x.op==='map_remove')emit(out.writes,t,'collection');
     if(x.op==='map_get')return union(new Set([scalar]),sub(x.fallback,'fallback'));return new Set([scalar]);
    }
    default:throw Error('HTE unsupported expression '+x.op);
   }
  }
  function transfer(s,input,at){
   const env=cloneEnv(input),sub=(v,k)=>expr(v,env,at+'.'+k);
   switch(s.op){
    case 'let':case 'assign':{const v=sub(s.value,'value');if(slots.has(s.id))emit(out.writes,new Set(['state:'+slots.get(s.id).slot]),'scalar');else env.set(s.id,v);break;}
    case 'declare':env.set(s.id,new Set([unknown]));break;
    case 'grid_init':{const site='a:'+f.name+':'+at;out.allocations.add(site);env.set(s.id,new Set([site]));for(const [i,r] of s.rows.entries())for(const [j,v] of r.entries())store(new Set([site]),'nested-vector',sub(v,'rows.'+i+'.'+j));break;}
    case 'grid_append':case 'grid_insert_copy':case 'grid_insert_move':case 'grid_take_suffix':case 'grid_clear':case 'grid_row_clear':case 'grid_row_push':case 'grid_row_splice':{
     const t=env.get(s.id)??new Set([unknown]);emit(out.reads,t,'nested-vector');emit(out.writes,t,'nested-vector');if(s.ref)sub(s.ref,'ref');if(s.index)sub(s.index,'index');if(s.start)sub(s.start,'start');if(s.count)sub(s.count,'count');
     if(s.op==='grid_take_suffix'){const site='a:'+f.name+':'+at+':suffix';out.allocations.add(site);env.set(s.out,new Set([site]));}
     if(s.op==='grid_insert_move'){const v=env.get(s.source)??new Set([unknown]);store(t,'nested-vector',v);env.delete(s.source);}
     for(const [i,v] of (s.items??[]).entries())store(t,'nested-vector',sub(v,'items.'+i));break;
    }
    case 'vec_init':{const site='a:'+f.name+':'+at;out.allocations.add(site);env.set(s.id,new Set([site]));for(const [i,v] of s.items.entries())store(new Set([site]),'vector',sub(v,'items.'+i));break;}
    case 'vec_splice':{sub(s.start,'start');sub(s.count,'count');const t=env.get(s.id)??new Set([unknown]);emit(out.reads,t,'vector');emit(out.writes,t,'vector');break;}
    case 'vec_sort':{const t=env.get(s.id)??new Set([unknown]);emit(out.reads,t,'vector');emit(out.writes,t,'vector');break;}
    case 'vec_push':{const t=env.get(s.id)??new Set([unknown]);store(t,'vector',sub(s.value,'value'));emit(out.writes,t,'vector');break;}
    case 'map_init':{const site='a:'+f.name+':'+at;out.allocations.add(site);env.set(s.id,new Set([site]));break;}
    case 'map_set_optional':case 'map_delete_optional':case 'map_set':case 'map_delete':case 'map_clear':{const t=env.get(s.id)??new Set([unknown]);if(s.key)sub(s.key,'key');if(s.value)store(t,'collection',sub(s.value,'value'));emit(out.writes,t,'collection');break;}
    case 'set':case 'update_field':case 'delete_optional':case 'set_index':case 'set_dynamic_index':{
     const t=sub(s.object,'object'),field=s.field??'[]';if(typeof s.index==='object')sub(s.index,'index');
     if(s.op==='update_field')emit(out.reads,t,field);
     if(s.value)store(t,field,sub(s.value,'value'));emit(out.writes,t,field);break;
    }
    case 'if':case 'while':sub(s.cond,'cond');break;
    case 'return':for(const v of sub(s.value,'value'))out.returns.add(v);break;
    case 'trap':break;
    case 'eval':sub(s.value,'value');break;
   }return env;
  }
  const init=new Map([...info.params.map((p,i)=>[p.id,new Set([['num','bool'].includes(p.kind)?scalar:'p:'+i])]),...(info.stateBindings??[]).map(p=>[p.id,new Set(['state:'+p.slot])])]);
  const states=new Map([['entry',init]]),todo=['entry'],queued=new Set(todo);
  while(todo.length){tick();const loc=todo.shift();queued.delete(loc);const before=states.get(loc),after=stmts.has(loc)?transfer(stmts.get(loc),before,loc):before;
   for(const target of edges.get(loc)??[]){const prev=states.get(target),next=prev?joinEnv(prev,after):cloneEnv(after);if(!prev||!sameEnv(prev,next)){states.set(target,next);if(!queued.has(target)){todo.push(target);queued.add(target);}}}
  }
  return out;
 }
 // The summary domain is a finite set of syntactic sites, parameter
 // positions and unknown; the monotone union iteration terminates or
 // explicitly reports budget failure. No summary is trusted from callers.
 let rounds=0,changed=true;
 while(changed){changed=false;rounds++;for(const f of fs){const r=local(f);if(addAll(summaries.get(f.name),r))changed=true;}}
 return {version:1,rounds,work,scope:'MAY provenance: allocation sites not instances; field loads unknown; no strong heap updates, no escape/reclamation proof',functions:fs.map(f=>({name:f.name,...output(summaries.get(f.name))}))};
}
