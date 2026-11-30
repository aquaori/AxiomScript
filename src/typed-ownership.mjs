import {createHash} from 'node:crypto';

const fail=m=>{throw Error('AXS-TYPED-OWNER '+m);};
const ident=s=>typeof s==='string'&&/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(s);
const scalar=c=>c==='scalar'||c==='num'||c==='bool'||c==='unknown';
const owner=(id,origin)=>'owner:'+id+':'+origin;
const ownerClass=x=>x.split(':')[1];
const typed=(id,field)=>'typed:'+id+':'+field;
const localTyped=(fn,at)=>'typed-local:'+fn+':'+at;
const isTyped=x=>typeof x==='string'&&x.startsWith('typed:')||typeof x==='string'&&x.startsWith('typed-local:');
const isOwner=x=>typeof x==='string'&&x.startsWith('owner:');
const same=(a,b)=>{if(a===b)return a;if(isTyped(a)||isOwner(a)||isTyped(b)||isOwner(b))fail('incompatible reference provenance at join');return 'unknown';};

export function verifyTypedOwnership(hir){
 if(!hir||hir.version!==1||!Array.isArray(hir.functions)||!Array.isArray(hir.inline_functions??[]))fail('invalid HIR');
 const specs=hir.native_classes??[];
 if(!Array.isArray(specs))fail('invalid native class ABI');
 const all=[...hir.functions,...(hir.inline_functions??[])],byName=new Map(all.map(f=>[f.name,f]));
 if(byName.size!==all.length)fail('duplicate function');
 const classes=new Map(),methods=new Map(),ctors=new Map();
 let typedFields=0;
 for(const c of specs){
  if(!c||!ident(c.id)||!ident(c.constructor)||classes.has(c.id)||!Array.isArray(c.fields)||!Array.isArray(c.methods))fail('invalid class certificate');
  const fields=new Map();
  for(const f of c.fields){
   if(!f||!ident(f.name)||fields.has(f.name)||!['scalar','typed_array'].includes(f.kind))fail('invalid field certificate');
   if(f.kind==='typed_array'&&(!Number.isSafeInteger(f.length)||f.length<0||f.length>64))fail('invalid typed-array bound');
   fields.set(f.name,f);if(f.kind==='typed_array')typedFields++;
  }
  if(!fields.size)fail('empty class certificate');
  const ctor=byName.get(c.constructor);if(!ctor||!Array.isArray(ctor.params)||!Array.isArray(ctor.body))fail('constructor helper missing');
  const row={...c,fields};classes.set(c.id,row);ctors.set(c.constructor,row);
  for(const m of c.methods){
   if(!m||!ident(m.helper)||!Number.isSafeInteger(m.receiver)||!['self','num','bool','void'].includes(m.return)||methods.has(m.helper))fail('invalid method certificate');
   const fn=byName.get(m.helper);if(!fn||!Array.isArray(fn.params)||fn.params[0]!==m.receiver)fail('method receiver mismatch');
   methods.set(m.helper,{...m,class:row});
  }
 }
 if(!specs.length)return {version:1,digest:createHash('sha256').update('none').digest('hex'),classes:0,typedFields:0,typedSites:0,checkedCalls:0};

 const typedSites=[];
 // Verify constructor certificates directly against HIR, rather than trusting
 // frontend metadata about owned fields.
 for(const c of classes.values()){
  const f=byName.get(c.constructor);
  if(f.body.length!==1||f.body[0]?.op!=='return'||f.body[0].value?.op!=='object')fail('constructor must return one owner object');
  const actual=f.body[0].value.fields;if(!Array.isArray(actual)||actual.length!==c.fields.size)fail('constructor field set mismatch');
  const seen=new Set();
  for(const fld of actual){
   const spec=c.fields.get(fld.name);if(!spec||seen.has(fld.name))fail('constructor field mismatch');seen.add(fld.name);
   if(spec.kind==='typed_array'){
    const v=fld.value;if(v?.op!=='typed_array'||!Array.isArray(v.items))fail('typed owner field must allocate typed_array');
    const len=v.length===null?v.items.length:v.length;
    if(len!==spec.length||v.items.length>len)fail('typed owner bound mismatch');
    typedSites.push({class:c.id,field:fld.name,length:len,constructor:c.constructor});
   }else if(fld.value?.op==='typed_array')fail('unrecorded typed owner field');
  }
 }
 if(!typedFields){const certificate={version:1,classes:classes.size,typedFields:0,typedSites:0,localTypedSites:0,checkedCalls:0,sites:[]};return {...certificate,digest:createHash('sha256').update(JSON.stringify(certificate)).digest('hex')};}

 let checkedCalls=0,localSites=0;
 function verifyFunction(fn){
  const method=methods.get(fn.name),ctor=ctors.get(fn.name),seed=new Map();
  if(method)seed.set(method.receiver,owner(method.class.id,'receiver'));
  const mutable=new Map();
  const callResult=(x,env,at)=>{
   if(ctors.has(x.function)){checkedCalls++;for(const a of x.args??[]){const k=checkExpr(a,env,at+'.arg');if(isTyped(k)||isOwner(k))fail('reference constructor argument');}return owner(ctors.get(x.function).id,at);}
   const m=methods.get(x.function);
   if(m){
    if(!Array.isArray(x.args)||!x.args.length)fail('method call arity');
    const recv=checkExpr(x.args[0],env,at+'.recv');if(!isOwner(recv)||ownerClass(recv)!==m.class.id)fail('method receiver provenance mismatch');
    for(let i=1;i<x.args.length;i++){const k=checkExpr(x.args[i],env,at+'.arg'+i);if(isTyped(k)||isOwner(k))fail('reference argument escape');}
    checkedCalls++;return m.return==='self'?recv:m.return==='void'?'scalar':m.return;
   }
   for(const a of x.args??[]){const k=checkExpr(a,env,at+'.arg');if(isTyped(k)||isOwner(k))fail('reference passed to uncertified call');}
   return 'scalar';
  };
  function checkExpr(x,env,at){
   if(!x||typeof x!=='object')fail('malformed expression '+at);
   switch(x.op){
    case 'num':case 'bool':case 'null':case 'opt_none':return 'scalar';
    case 'var':return env.get(x.id)??'unknown';
    case 'typed_array':{
     if(!Array.isArray(x.items)){fail('typed-array items missing');}
     const len=x.length===null?x.items.length:x.length;if(!Number.isSafeInteger(len)||len<0||len>64||x.items.length>len)fail('typed-array allocation bound');
     for(const v of x.items){const k=checkExpr(v,env,at+'.item');if(isTyped(k)||isOwner(k))fail('nested reference in typed-array initializer');}
     localSites++;return localTyped(fn.name,at);
    }
    case 'array':for(const v of x.items??[]){const k=checkExpr(v,env,at+'.item');if(isTyped(k)||isOwner(k))fail('reference in ordinary array');}return 'unknown';
    case 'object':
     for(const f of x.fields??[]){const k=checkExpr(f.value,env,at+'.field.'+f.name),spec=ctor?.fields.get(f.name);
      if(isOwner(k)||isTyped(k)&&(!spec||spec.kind!=='typed_array'||f.value.op!=='typed_array'))fail('reference object store outside certified constructor field');}
     return ctor?owner(ctor.id,'constructor'):'unknown';
    case 'get':{
     const base=checkExpr(x.object,env,at+'.object');
     if(isOwner(base)){
      const cid=ownerClass(base),c=classes.get(cid),field=c?.fields.get(x.field);if(!field)fail('unknown owner field');
      return field.kind==='typed_array'?typed(base,x.field):'scalar';
     }
     if(isTyped(base))fail('typed array property escape');return 'unknown';
    }
    case 'array_length':{const k=checkExpr(x.object,env,at+'.object');if(!isTyped(k)&&!String(k).startsWith('typed-local:'))return 'scalar';return 'scalar';}
    case 'array_get':case 'get_index':case 'index_or':{
     const k=checkExpr(x.object,env,at+'.object');if(isOwner(k))fail('owner indexed as array');
     if(x.index&&typeof x.index==='object'){const q=checkExpr(x.index,env,at+'.index');if(isTyped(q)||isOwner(q))fail('reference index');}
     if(x.fallback){const q=checkExpr(x.fallback,env,at+'.fallback');if(isTyped(q)||isOwner(q))fail('reference fallback');}
     return 'scalar';
    }
    case 'call':return callResult(x,env,at);
    case 'conditional':{const c=checkExpr(x.cond,env,at+'.cond');if(isTyped(c)||isOwner(c))fail('reference condition');return same(checkExpr(x.yes,env,at+'.yes'),checkExpr(x.no,env,at+'.no'));}
    case 'unary':case 'opt_some':case 'opt_present':case 'opt_truth':case 'opt_value':{const k=checkExpr(x.value,env,at+'.value');if(isTyped(k)||isOwner(k))fail('reference scalar coercion');return 'scalar';}
    case 'opt_or':case 'opt_eq':case 'opt_same':{
     const a=checkExpr(x.left??x.value,env,at+'.left'),b=checkExpr(x.right??x.fallback,env,at+'.right');if(isTyped(a)||isOwner(a)||isTyped(b)||isOwner(b))fail('reference optional operation');return 'scalar';
    }
    case 'binary':{const a=checkExpr(x.left,env,at+'.left'),b=checkExpr(x.right,env,at+'.right');if(isTyped(a)||isOwner(a)||isTyped(b)||isOwner(b))fail('reference scalar operation');return 'scalar';}
    case 'update':case 'assign_expr':{
     const old=env.get(x.id);if(isTyped(old)||isOwner(old))fail('reference scalar update');
     if(x.value){const k=checkExpr(x.value,env,at+'.value');if(isTyped(k)||isOwner(k))fail('reference assignment expression');}
     return 'scalar';
    }
    case 'inline':{
     // Reference-helper expansion is verified independently later; its visible
     // result still cannot manufacture a typed owner without a certified call.
     for(const a of x.args??[]){const k=checkExpr(a,env,at+'.arg');if(isTyped(k)||isOwner(k))fail('owned reference enters generic inline');}
     return checkExpr(x.result,env,at+'.result');
    }
    default:
     // Collection/state ops are scalar in this verifier. Walk object-valued
     // children and reject any typed/owner reference crossing an unknown op.
     for(const [k,v] of Object.entries(x))if(k!=='op'&&v&&typeof v==='object'){
      for(const z of Array.isArray(v)?v:[v])if(z&&typeof z==='object'&&z.op){const q=checkExpr(z,env,at+'.'+k);if(isTyped(q)||isOwner(q))fail('reference enters unsupported expression '+x.op);}
     }
     return 'scalar';
   }
  }
  function block(xs,input,at){
   let env=new Map(input);
   for(let i=0;i<(xs??[]).length;i++){
    const s=xs[i],loc=at+'.'+i;
    if(!s||typeof s!=='object')fail('malformed statement');
    switch(s.op){
     case 'let':{
      const k=checkExpr(s.value,env,loc+'.value');if((isTyped(k)||isOwner(k))&&s.mutable)fail('owned reference requires immutable alias');
      env.set(s.id,k);mutable.set(s.id,!!s.mutable);break;
     }
     case 'declare':env.set(s.id,'unknown');mutable.set(s.id,true);break;
     case 'assign':{
      const k=checkExpr(s.value,env,loc+'.value'),old=env.get(s.id);if((isTyped(k)||isOwner(k)||isTyped(old)||isOwner(old)))fail('owned reference reassignment');env.set(s.id,k);break;
     }
     case 'set':case 'update_field':case 'delete_optional':{
      const base=checkExpr(s.object,env,loc+'.object');
      if(isOwner(base)){const c=classes.get(ownerClass(base)),f=c?.fields.get(s.field);if(!f||f.kind==='typed_array')fail('typed owner field identity mutation');}
      if(isTyped(base))fail('typed array field mutation');
      if(s.value){const k=checkExpr(s.value,env,loc+'.value');if(isTyped(k)||isOwner(k))fail('reference field escape');}
      break;
     }
     case 'set_index':case 'set_dynamic_index':{
      const base=checkExpr(s.object,env,loc+'.object');if(!isTyped(base)&&!String(base).startsWith('typed-local:'))fail('indexed write requires typed-array provenance');
      if(typeof s.index==='object'){const k=checkExpr(s.index,env,loc+'.index');if(isTyped(k)||isOwner(k))fail('reference index');}
      const v=checkExpr(s.value,env,loc+'.value');if(isTyped(v)||isOwner(v))fail('reference element store');break;
     }
     case 'if':{
      const c=checkExpr(s.cond,env,loc+'.cond');if(isTyped(c)||isOwner(c))fail('reference condition');
      const a=block(s.yes,new Map(env),loc+'.yes'),b=block(s.no,new Map(env),loc+'.no');
      for(const id of env.keys())if(a.has(id)&&b.has(id))env.set(id,same(a.get(id),b.get(id)));
      break;
     }
     case 'while':{
      const c=checkExpr(s.cond,env,loc+'.cond');if(isTyped(c)||isOwner(c))fail('reference loop condition');
      block(s.body,new Map(env),loc+'.body');break;
     }
     case 'block':block(s.body,new Map(env),loc+'.body');break;
     case 'return':{
      const k=checkExpr(s.value,env,loc+'.value');
      if(isTyped(k))fail('typed-array identity escape');
      if(isOwner(k)){
       if(ctor){if(k!==owner(ctor.id,'constructor'))fail('constructor returns wrong owner');}
       else if(method?.return==='self'){if(k!==owner(method.class.id,'receiver'))fail('method returns wrong owner');}
       else fail('owner identity escape');
      }else if(ctor||method?.return==='self')fail('owner return provenance missing');
      break;
     }
     case 'eval':{const k=checkExpr(s.value,env,loc+'.value');if(isTyped(k)||isOwner(k))fail('reference eval escape');break;}
     case 'break':case 'continue':case 'trap':break;
     default:
      // State/grid/vector statements cannot consume local class references.
      for(const v of Object.values(s))if(v&&typeof v==='object')for(const z of Array.isArray(v)?v:[v])if(z?.op){const k=checkExpr(z,env,loc);if(isTyped(k)||isOwner(k))fail('reference enters unsupported statement '+s.op);}
    }
   }
   return env;
  }
  block(fn.body,seed,'body');
 }
 for(const fn of all)verifyFunction(fn);
 const certificate={version:1,classes:classes.size,typedFields,typedSites:typedSites.length,localTypedSites:localSites,checkedCalls,sites:typedSites};
 return {...certificate,digest:createHash('sha256').update(JSON.stringify(certificate)).digest('hex')};
}
