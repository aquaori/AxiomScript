// The shared state schema is a type/ownership boundary, not a trust token.
// Recompute each binding's kind from the physical slot, never from caller claims.
const fail=m=>{throw Error('AXS graph state: '+m)};
const ident=s=>typeof s==='string'&&/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(s);
const id=x=>Number.isSafeInteger(x)&&x>=0&&x<=0xffffffff;
const bits=x=>typeof x==='string'&&/^[a-f0-9]{16}$/.test(x);
const scalar=k=>k==='num'||k==='bool';
const callbackField=k=>['num','bool','string'].includes(k);
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const reserved=new Set(['constructor','dispose','prototype','__proto__','then','live']);
export function validateGraphState(hir){
 const state=hir.state_abi,bindings=new Map();
 if(!state){if(hir.functions?.some(f=>f.stateBindings!==undefined)||hir.inline_functions?.some(f=>f.stateBindings!==undefined))fail('state bindings without owner');return null;}
 const stateKeys=['className','fields',...(Object.hasOwn(state,'callbacks')?['callbacks']:[]),'methods',...(Object.hasOwn(state,'ctor')?['ctor']:[])];
 if(!exact(state,stateKeys)||!ident(state.className)||reserved.has(state.className)||!Array.isArray(state.fields)||!state.fields.length||state.fields.length>128||!Array.isArray(state.methods)||!state.methods.length)fail('invalid owner schema');
 const names=new Set();
 for(const f of state.fields){
  if(!exact(f,['name','kind','initial'])||!ident(f.name)||reserved.has(f.name)||names.has(f.name))fail('invalid field');
  names.add(f.name);
  if(f.kind==='num'){if(!bits(f.initial))fail('numeric initializer must be binary64 bits');}
  else if(f.kind==='bool'){if(typeof f.initial!=='boolean')fail('boolean initializer');}
  else if(f.kind==='map'){if(f.initial!==null)fail('map initializer must be empty');}
  else if(f.kind==='vector'){if(!Array.isArray(f.initial)||f.initial.length>4096||!f.initial.every(bits))fail('vector initializer');}
  else if(f.kind==='grid'){if(!Array.isArray(f.initial)||f.initial.length>4096||f.initial.some(r=>!Array.isArray(r)||r.length>64||!r.every(bits)))fail('grid initializer');}
  else fail('unsupported owner field kind');
 }
 const callbacks=[];
 for(const [i,c] of (state.callbacks??[]).entries()){
  if(!exact(c,['name','index','param','fields'])||!ident(c.name)||reserved.has(c.name)||names.has(c.name)||c.index!==i||!id(c.param)||!Array.isArray(c.fields)||!c.fields.length||c.fields.length>32)fail('invalid callback field');
  const fnames=new Set();for(const f of c.fields){if(!exact(f,['name','kind'])||!ident(f.name)||fnames.has(f.name)||!callbackField(f.kind))fail('invalid callback record');fnames.add(f.name);}
  names.add(c.name);callbacks.push(c);
 }
 let ctor=null;
 if(Object.hasOwn(state,'ctor')){
  const c=state.ctor;
  const ckeys=['params','bindings',...(Object.hasOwn(c,'callbacks')?['callbacks']:[])];
  if(!exact(c,ckeys)||!Array.isArray(c.params)||c.params.length>32||!Array.isArray(c.bindings)||c.bindings.length>state.fields.length||!Array.isArray(c.callbacks??[]))fail('invalid constructor ABI');
  for(const p of c.params){
   if(!p)fail('invalid constructor parameter');
   if(p.kind==='callback'){
    if(!exact(p,['kind','fields'])||!Array.isArray(p.fields)||!p.fields.length||p.fields.some(f=>!exact(f,['name','kind'])||!ident(f.name)||!callbackField(f.kind)))fail('invalid callback constructor parameter');
   }else if(!exact(p,Object.hasOwn(p,'default')?['kind','default']:['kind'])||!scalar(p.kind)||Object.hasOwn(p,'default')&&!(p.kind==='num'?bits(p.default):typeof p.default==='boolean'))fail('invalid constructor parameter');
  }
  const slots=new Set();
  for(const b of c.bindings){
   if(!exact(b,['slot','param'])||!id(b.slot)||!id(b.param)||slots.has(b.slot)||b.slot>=state.fields.length||b.param>=c.params.length||state.fields[b.slot].kind!==c.params[b.param].kind)fail('invalid constructor binding');
   slots.add(b.slot);
  }
  const cslots=new Set();
  for(const b of c.callbacks??[]){
   if(!exact(b,['slot','param','fields'])||!id(b.slot)||!id(b.param)||cslots.has(b.slot)||b.slot>=callbacks.length||b.param>=c.params.length||c.params[b.param].kind!=='callback'||JSON.stringify(callbacks[b.slot].fields)!==JSON.stringify(b.fields)||JSON.stringify(c.params[b.param].fields)!==JSON.stringify(b.fields))fail('invalid callback constructor binding');
   cslots.add(b.slot);
  }
  if(cslots.size!==callbacks.length||callbacks.some(cb=>cb.param>=c.params.length||c.params[cb.param].kind!=='callback'||JSON.stringify(cb.fields)!==JSON.stringify(c.params[cb.param].fields)))fail('incomplete callback constructor binding');
  ctor=c;
 }else if(callbacks.length)fail('callbacks require constructor binding');
 if(hir.inline_functions?.some(f=>f.stateBindings!==undefined))fail('state cannot be captured in inline helpers');
 for(const f of hir.functions){
  if(f.stateBindings===undefined){if(f.exported)fail('mixed public scalar and state ABI');continue;}
  if(!Array.isArray(f.stateBindings)||f.stateBindings.length!==state.fields.length)fail('incomplete owner binding table');
  const slots=new Set(),ids=new Set(f.params.map(p=>p.id)),resolved=[];
  for(const b of f.stateBindings){
   if(!exact(b,['id','slot'])||!id(b.id)||!id(b.slot)||b.slot>=state.fields.length||slots.has(b.slot)||ids.has(b.id))fail('overlapping or invalid owner binding');
   slots.add(b.slot);ids.add(b.id);resolved.push({id:b.id,slot:b.slot,kind:state.fields[b.slot].kind});
  }
  bindings.set(f.name,resolved);
 }
 const methodNames=new Set(),exports=new Set(),methods=[];
 for(const m of state.methods){
  const mkeys=['name','exportName','params','ret',...(Object.hasOwn(m,'accessor')?['accessor']:[]),...(Object.hasOwn(m,'projection')?['projection']:[])];
  if(!exact(m,mkeys)||!ident(m.name)||reserved.has(m.name)||names.has(m.name)||methodNames.has(m.name)||exports.has(m.exportName)||!Array.isArray(m.params)||!['num','bool','void','opt_num','vector_num','iterator_num'].includes(m.ret)||Object.hasOwn(m,'accessor')&&(m.accessor!==true||m.params.length!==0||m.ret==='void'))fail('invalid method ABI');
  if(m.projection){
   if(!exact(m.projection,['kind','slot'])||!id(m.projection.slot)||state.fields[m.projection.slot]?.kind!=='grid')fail('invalid projection owner');
   const shape={
    grid_for_each:{ret:'void',params:['callback_void_num'],accessor:false},
    grid_iterator:{ret:'iterator_num',params:[],accessor:false},
    grid_last_optional:{ret:'opt_num',params:[],accessor:false},
    grid_flatten:{ret:'vector_num',params:[],accessor:false},
    grid_size:{ret:'num',params:[],accessor:true}
   }[m.projection.kind];
   if(!shape||m.ret!==shape.ret||!!m.accessor!==shape.accessor||JSON.stringify(m.params)!==JSON.stringify(shape.params.map(kind=>({kind}))))fail('projection signature mismatch');
  }else{
   if(!['num','bool','void'].includes(m.ret)||m.params.some(p=>!exact(p,['kind'])||!scalar(p.kind)))fail('nonprojection method ABI');
   const f=hir.functions.find(f=>f.name===m.exportName);
   if(!f?.exported||!bindings.has(f.name)||f.ret!==(m.ret==='void'?'num':m.ret)||m.params.length!==f.params.length||m.params.some((p,i)=>p.kind!==f.params[i].kind))fail('method signature mismatch');
  }
  methodNames.add(m.name);exports.add(m.exportName);methods.push(m);
 }
 if(hir.functions.some(f=>f.exported&&!exports.has(f.name)))fail('unlisted public method');
 return {className:state.className,fields:state.fields,callbacks,methods,bindings,...(ctor?{ctor}:{})};
}
export function graphStateC(state){
 if(!state)return '';
 const ctype={num:'double',bool:'int',vector:'AXSVector',grid:'AXSStableGrid',map:'AXSMap'};
 const c=['typedef struct AXSState {'+state.fields.map((f,i)=>ctype[f.kind]+' s'+i+';').join('')+(state.callbacks??[]).map((_,i)=>'uintptr_t c'+i+';').join('')+'} AXSState;','void axs_state_destroy(AXSState *s){if(!s)return;'];
 for(const [i,f] of state.fields.entries()){
  if(f.kind==='vector')c.push('free(s->s'+i+'.data);');
  if(f.kind==='grid')c.push('axs_stable_grid_destroy(&s->s'+i+');');
  if(f.kind==='map')c.push('free(s->s'+i+'.slots);');
 }
 c.push('free(s);}','size_t axs_state_live(AXSState *s){if(!s)return 0;size_t n=1;');
 for(const [i,f] of state.fields.entries()){
  if(f.kind==='vector')c.push('n+=s->s'+i+'.data!=NULL;');
  if(f.kind==='map')c.push('n+=s->s'+i+'.slots!=NULL;');
  if(f.kind==='grid')c.push('n+=axs_stable_grid_live_blocks(&s->s'+i+');');
 }
 const params=(state.ctor?.params??[]).map((p,i)=>(p.kind==='callback'?'uintptr_t':ctype[p.kind])+' a'+i);
 c.push('return n;}','AXSState* axs_state_create(int *status'+(params.length?','+params.join(','):'')+'){*status=0;');
 for(const [i,p] of (state.ctor?.params??[]).entries())if(p.kind==='bool')c.push('if(a'+i+'!=0&&a'+i+'!=1){*status=3;return NULL;}');
 c.push('AXSState *s=calloc(1,sizeof(AXSState));if(!s){*status=2;return NULL;}');
 const literal=b=>'axs_bits(UINT64_C(0x'+b+'))';
 for(const [i,f] of state.fields.entries()){
  const s='s->s'+i;
  if(f.kind==='num')c.push(s+'='+literal(f.initial)+';');
  if(f.kind==='bool')c.push(s+'='+(f.initial?1:0)+';');
  if(f.kind==='vector')for(const b of f.initial)c.push('if(!axs_vec_push(&'+s+','+literal(b)+'))goto oom;');
  if(f.kind==='grid')for(const r of f.initial)c.push('{AXSStableRowRef ref;if(axs_stable_grid_append_copy(&'+s+','+(r.length?'(double[]){'+r.map(literal).join(',')+'}':'NULL')+','+r.length+',&ref)!=AXS_STABLE_OK)goto oom;}');
 }
 for(const b of state.ctor?.bindings??[])c.push('s->s'+b.slot+'=a'+b.param+';');
 for(const b of state.ctor?.callbacks??[])c.push('s->c'+b.slot+'=a'+b.param+';');
 c.push('return s;oom:*status=2;axs_state_destroy(s);return NULL;}');
 return c.join('\n')+'\n';
}

// A graph child reset certificate follows from the exact verified state HIR.
// Only complete clears of initially empty grid fields are admitted here;
// scalar state and constructor callback bindings are preserved unchanged.
export function graphResetSlots(hir,method){
 const state=validateGraphState(hir);
 if(!state||method.projection||method.params.length||method.ret!=='void')return null;
 const f=hir.functions.find(x=>x.name===method.exportName);
 if(!f||f.params.length||f.ret!=='num'||!Array.isArray(f.body))return null;
 const grids=state.fields.flatMap((x,i)=>x.kind==='grid'&&x.initial.length===0?[i]:[]);
 if(!grids.length||state.fields.some(x=>!['num','bool','grid'].includes(x.kind)||x.kind==='grid'&&x.initial.length!==0))return null;
 if(f.body.length!==grids.length+1)return null;
 const ret=f.body.at(-1);
 if(ret.op!=='return'||ret.value?.op!=='num'||ret.value.bits!=='0000000000000000')return null;
 const slots=[];
 for(const st of f.body.slice(0,-1)){
  const b=f.stateBindings.find(x=>x.id===st.id);
  if(st.op!=='grid_clear'||!b||!grids.includes(b.slot)||slots.includes(b.slot))return null;
  slots.push(b.slot);
 }
 return slots.sort((a,b)=>a-b);
}
