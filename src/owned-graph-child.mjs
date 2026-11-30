import {compileGraphHIR} from './region-graph.mjs';
import {validateGraphState,graphResetSlots} from './graph-state-schema.mjs';
import {projectionC} from './graph-host-state-link.mjs';

const ctype=k=>k==='num'||k==='void'?'double':k==='bool'?'int':k==='callback'?'uintptr_t':null;
const q=JSON.stringify;
// The independently verified Graph program stays a C translation unit.
// Only generated entry points are namespaced; no handwritten ordering logic.
export function emitGraphChild(unit){
 const result=compileGraphHIR(unit.result.hir,{semanticAudit:true,referenceLoops:true}),state=validateGraphState(result.hir);
 const prefix='axs_child_graph_'+unit.id+'_';
 if(JSON.stringify(state.ctor)!==JSON.stringify(unit.state.ctor)||JSON.stringify(state.methods)!==JSON.stringify(unit.state.methods))throw Error('AXS graph child schema changed');
 const used=new Set(unit.methods.map(m=>m.name));
 for(const m of unit.methods){
  const actual=state.methods.find(x=>x.name===m.name);
  if(!actual||JSON.stringify(graphResetSlots(result.hir,actual))!==JSON.stringify(m.resetSlots)||m.reset!==(m.resetSlots!==null))throw Error('AXS graph child reset proof mismatch');
 }
 const body=result.c+'\n'+projectionC({...state,methods:state.methods.map(m=>used.has(m.name)?m.projection?.kind==='grid_for_each'?{...m,projection:{...m.projection,kind:'grid_iterator'}}:m:{...m,projection:undefined})});
 const ids=new Set(body.match(/\b(?:axs_graph_checked_[A-Za-z0-9_]+|axs_projection_[A-Za-z0-9_]+|axs_state_(?:create|destroy|live))\b/g)??[]);
 const c=[...[...ids].map(x=>'#define '+x+' '+prefix+x),body];
 const cpp=[];
 const ctorTypes=state.ctor.params.map(p=>ctype(p.kind));
 if(ctorTypes.some(t=>!t))throw Error('AXS graph child constructor ABI');
 c.push('void* '+prefix+'create(int*status'+ctorTypes.map((t,i)=>','+t+' a'+i).join('')+'){return axs_state_create(status'+ctorTypes.map((_,i)=>',a'+i).join('')+');}',
  'void '+prefix+'destroy(void*s){axs_state_destroy((AXSState*)s);}','size_t '+prefix+'live(void*s){return axs_state_live((AXSState*)s);}');
 cpp.push('extern "C" void* '+prefix+'create(int*'+ctorTypes.map(t=>','+t).join('')+');','extern "C" void '+prefix+'destroy(void*);','extern "C" size_t '+prefix+'live(void*);');
 for(const [i,m] of state.methods.entries()){
  if(!used.has(m.name))continue;
  const name=prefix+'m_'+i;
  if(!m.projection){
   const ret=ctype(m.ret),args=m.params.map(p=>ctype(p.kind));if(!ret||args.some(t=>!t))throw Error('AXS graph child method ABI');
   const reset=graphResetSlots(result.hir,m);
   const reclaim=reset?reset.map(slot=>'{AXSStableGrid*g=&((AXSState*)s)->s'+slot+';if(!g->len&&!g->cursors)axs_stable_grid_destroy(g);}').join(''):'';
   c.push(ret+' '+name+'(int*status,void*s'+args.map((t,j)=>','+t+' a'+j).join('')+'){'+ret+' r=axs_graph_checked_'+m.exportName+'(status,(AXSState*)s'+args.map((_,j)=>',a'+j).join('')+');if(!*status){'+reclaim+'}return r;}');
   cpp.push('extern "C" '+ret+' '+name+'(int*,void*'+args.map(t=>','+t).join('')+');');
  }else if(['grid_iterator','grid_for_each'].includes(m.projection.kind)){
   c.push('uint32_t '+name+'_open(void*s){return axs_projection_open_'+i+'((AXSState*)s);}','int '+name+'_next(void*s,uint32_t id,double*v){return axs_projection_next_'+i+'((AXSState*)s,id,v);}','void '+name+'_close(void*s,uint32_t id){axs_projection_close_'+i+'((AXSState*)s,id);}');
   cpp.push('extern "C" uint32_t '+name+'_open(void*);','extern "C" int '+name+'_next(void*,uint32_t,double*);','extern "C" void '+name+'_close(void*,uint32_t);');
  }else if(m.projection.kind==='grid_flatten'){
   c.push('size_t '+name+'_count(void*s){return axs_projection_count_'+i+'((AXSState*)s);}','int '+name+'_at(void*s,size_t n,double*v){return axs_projection_at_'+i+'((AXSState*)s,n,v);}');
   cpp.push('extern "C" size_t '+name+'_count(void*);','extern "C" int '+name+'_at(void*,size_t,double*);');
  }else if(m.projection.kind==='grid_last_optional'){
   c.push('int '+name+'(void*s,double*v){return axs_projection_last_'+i+'((AXSState*)s,v);}');cpp.push('extern "C" int '+name+'(void*,double*);');
  }else if(m.projection.kind==='grid_size'){
   c.push('double '+name+'(void*s){return axs_projection_size_'+i+'((AXSState*)s);}');cpp.push('extern "C" double '+name+'(void*);');
  }else throw Error('AXS graph child projection not admitted');
 }
 const init=['static void init(Owned*self,Obj*obj){auto g=std::make_unique<GraphLink>();g->parent=self;g->destroy='+prefix+'destroy;g->live='+prefix+'live;'];
 const args=[];
 for(const p of unit.ctor){
  if(p.kind==='callback'){
   let expr='';
   for(const step of p.steps){
    if(!expr)expr='axs_field(parent,'+q(step.name)+')';
    else if(step.kind==='index')expr='axs_graph_index('+expr+',ref)';
    else expr='axs_graph_prop('+expr+','+q(step.name)+')';
   }
   init.push('g->read=[](Owned*parent,double ref)->V{return '+expr+';};','g->fields={'+p.fields.map(f=>'{'+q(f.name)+',K::'+({num:'Num',bool:'Bool',string:'Str'}[f.kind])+'}').join(',')+'};');
   args.push('(uintptr_t)g.get()');
  }else if(p.kind==='num'){
   const bits=Object.hasOwn(p,'value')?(()=>{const b=Buffer.alloc(8);b.writeDoubleBE(p.value);return b.toString('hex');})():p.bits;
   args.push('axs_graph_bits(UINT64_C(0x'+bits+'))');
  }else args.push((Object.hasOwn(p,'value')?p.value:p.bits)?'1':'0');
 }
 init.push('int status=0;g->state='+prefix+'create(&status'+args.map(a=>','+a).join('')+');if(status||!g->state)throw std::runtime_error("graph child create");obj->graph=std::move(g);}');
 cpp.push('namespace axs_unit_'+unit.id+' {',...init);
 for(const [i,m] of state.methods.entries()){
  if(!used.has(m.name))continue;
  const name=prefix+'m_'+i,params=m.params.map((_,j)=>',V a'+j).join('');
  if(['grid_iterator','grid_for_each'].includes(m.projection?.kind)){
   cpp.push('static GraphCursor cursor_v_'+m.name+'(Obj*obj){return GraphCursor(obj->graph.get(),'+name+'_open,'+name+'_next,'+name+'_close);}');
   continue;
  }
  const fn=['static V m_v_'+m.name+'(Owned*self,Obj*obj,napi_env'+params+'){GraphLink*g=obj->graph.get();if(!g||!g->state)throw std::runtime_error("graph child state");'];
  if(!m.projection){
   const a=m.params.map((p,j)=>p.kind==='num'?'num(a'+j+')':'axs_graph_bool(a'+j+')');
   fn.push('int status=0;auto r='+name+'(&status,g->state'+a.map(x=>','+x).join('')+');if(status)throw std::runtime_error("graph child call");');
   fn.push(m.ret==='void'?'return V{};':m.ret==='bool'?'return V::boolean(r!=0);':'return V::num(r);');
  }else if(m.projection.kind==='grid_flatten'){
   fn.push('size_t n='+name+'_count(g->state);if(n>UINT32_MAX)throw std::runtime_error("graph child result capacity");V r=self->current->arr();for(size_t i=0;i<n;i++){double v;if(!'+name+'_at(g->state,i,&v))throw std::runtime_error("graph child projection");as_arr(r)->a.push_back(V::num(v));}return r;');
  }else if(m.projection.kind==='grid_last_optional')fn.push('double v;return '+name+'(g->state,&v)?V::num(v):V{};');
  else fn.push('return V::num('+name+'(g->state));');
  cpp.push(fn.join('')+'}');
 }
 cpp.push('}');
 return {c:c.join('\n')+'\n',cpp:cpp.join('\n')+'\n'};
}
