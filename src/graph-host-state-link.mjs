// Host-callback/projection linker for verified Graph owners.
// Business state and ordering stay in generated C/WASM. JavaScript is only
// the callback/value ABI boundary and never receives an AXSState pointer.
// Reentrancy contract: mutation callbacks cannot reenter or dispose the owner;
// visitor projections are read-only and may perform nested reads, but mutation
// and disposal are rejected. Iterator cursors are lazy and explicitly fail on
// any interleaved mutation rather than claiming full JS generator liveness.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {validateGraphState} from './graph-state-schema.mjs';
import {compileGraphHIR} from './region-graph.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const fail=m=>{throw Error('AXS-HOST-STATE: '+m);};
const ident=s=>typeof s==='string'&&/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(s);
const ctype=k=>k==='num'?'double':k==='bool'?'int':k==='callback'?'uintptr_t':null;
const scalar=k=>k==='num'||k==='bool';

function stateSpec(result){
 const state=validateGraphState(result?.hir);
 if(!state||!state.callbacks?.length||!state.methods.some(m=>m.projection))fail('host callback/projection state ABI required');
 if(typeof result.c!=='string'||!result.c.includes('axs_state_create'))fail('state C implementation missing');
 // Keep callback contexts one-to-one with constructor callback parameters.
 const seen=new Set();for(const c of state.callbacks){if(seen.has(c.param))fail('shared callback constructor parameters unsupported by host linker');seen.add(c.param);}
 return state;
}

function projectionC(state){
 const out=[];
 if(state.methods.some(m=>m.projection?.kind==='grid_for_each'))out.push('extern int axs_host_visit(uintptr_t,double);');
 for(const [i,m] of state.methods.entries()){
  const p=m.projection;if(!p)continue;const g='(&s->s'+p.slot+')';
  if(p.kind==='grid_flatten'){
   out.push('size_t axs_projection_count_'+i+'(AXSState*s){AXSStableGrid*g='+g+';size_t n=0;for(size_t oi=0;oi<g->len;oi++){uint32_t sl=g->order[oi];if(sl>=g->slot_len||!g->slots[sl].occupied)return SIZE_MAX;if(g->slots[sl].row.len>SIZE_MAX-n)return SIZE_MAX;n+=g->slots[sl].row.len;}return n;}');
   out.push('int axs_projection_at_'+i+'(AXSState*s,size_t want,double*outv){AXSStableGrid*g='+g+';for(size_t oi=0;oi<g->len;oi++){uint32_t sl=g->order[oi];if(sl>=g->slot_len||!g->slots[sl].occupied)return 0;AXSVector*r=&g->slots[sl].row;if(want<r->len){*outv=r->data[want];return 1;}want-=r->len;}return 0;}');
  }else if(p.kind==='grid_iterator'){
   out.push('size_t axs_projection_rows_'+i+'(AXSState*s){return '+g+'->len;}');
   out.push('size_t axs_projection_row_size_'+i+'(AXSState*s,size_t oi){AXSStableGrid*g='+g+';if(oi>=g->len)return SIZE_MAX;uint32_t sl=g->order[oi];if(sl>=g->slot_len||!g->slots[sl].occupied)return SIZE_MAX;return g->slots[sl].row.len;}');
   out.push('int axs_projection_row_at_'+i+'(AXSState*s,size_t oi,size_t ii,double*outv){AXSStableGrid*g='+g+';if(oi>=g->len)return 0;uint32_t sl=g->order[oi];if(sl>=g->slot_len||!g->slots[sl].occupied)return 0;AXSVector*r=&g->slots[sl].row;if(ii>=r->len)return 0;*outv=r->data[ii];return 1;}');
  }else if(p.kind==='grid_last_optional'){
   out.push('int axs_projection_last_'+i+'(AXSState*s,double*outv){AXSStableGrid*g='+g+';if(!g->len)return 0;uint32_t sl=g->order[g->len-1];if(sl>=g->slot_len||!g->slots[sl].occupied)return 0;AXSVector*r=&g->slots[sl].row;if(!r->len)return 0;*outv=r->data[r->len-1];return 1;}');
  }else if(p.kind==='grid_size'){
   out.push('double axs_projection_size_'+i+'(AXSState*s){return (double)'+g+'->len;}');
  }else if(p.kind==='grid_for_each'){
   out.push('int axs_projection_foreach_'+i+'(AXSState*s,uintptr_t visitor){AXSStableGrid*g='+g+';for(size_t oi=0;oi<g->len;oi++){AXSStableRowRef ref;if(axs_stable_grid_ref_at(g,(double)oi,&ref)!=AXS_STABLE_OK)return 3;size_t ii=0;for(;;){const AXSVector*r=NULL;if(axs_stable_grid_row_const(g,ref,&r)!=AXS_STABLE_OK)return 3;if(ii>=r->len)break;double v=r->data[ii++];if(!axs_host_visit(visitor,v))return 5;}}return 0;}');
  }else fail('unsupported projection '+p.kind);
 }
 return out.join('\n')+'\n';
}

function callbackSchemaC(state){
 const cases=[];
 for(const c of state.callbacks){
  const lines=[];
  for(const [i,f] of c.fields.entries()){
   lines.push('{napi_value v;if(napi_get_named_property(env,obj,"'+f.name+'",&v)!=napi_ok)goto bad;napi_valuetype t;if(napi_typeof(env,v,&t)!=napi_ok)goto bad;');
   if(f.kind==='num')lines.push('if(t!=napi_number||napi_get_value_double(env,v,&r->nums['+i+'])!=napi_ok)goto bad;');
   else if(f.kind==='bool')lines.push('bool b;if(t!=napi_boolean||napi_get_value_bool(env,v,&b)!=napi_ok)goto bad;r->nums['+i+']=b?1.0:0.0;');
   else lines.push('if(t!=napi_string)goto bad;size_t n=0;if(napi_get_value_string_utf8(env,v,NULL,0,&n)!=napi_ok)goto bad;char*p=(char*)malloc(n+1);if(!p)goto oom;size_t got=0;if(napi_get_value_string_utf8(env,v,p,n+1,&got)!=napi_ok||got!=n){free(p);goto bad;}r->strs['+i+']=p;r->lens['+i+']=n;');
   lines.push('}');
  }
  cases.push('case '+c.index+':'+lines.join('')+'break;');
 }
 return cases.join('');
}

function nativeWrapperC(result,state,tagSeed){
 const tag=createHash('sha256').update(tagSeed).update(result.c).update(JSON.stringify(state)).digest('hex');
 const ctor=state.ctor?.params??[],cbByParam=new Map(state.callbacks.map(c=>[c.param,c]));
 const ctorTypes=ctor.map((p,i)=>(p.kind==='callback'?'uintptr_t':ctype(p.kind))+' a'+i);
 const out=[
 '#include <node_api.h>','#include <stdbool.h>','#include <stdint.h>','#include <stddef.h>','#include <stdio.h>','#include <stdlib.h>','#include <string.h>',
 '#define CHECK(x) do{if((x)!=napi_ok){napi_throw_error(env,NULL,"AXS N-API operation failed");return NULL;}}while(0)',
 'typedef struct AXSState AXSState;',
 'extern AXSState* axs_state_create(int *status'+(ctorTypes.length?','+ctorTypes.join(','):'')+');','extern void axs_state_destroy(AXSState*);','extern size_t axs_state_live(AXSState*);',
 ...state.methods.filter(m=>!m.projection).map(m=>'extern '+(m.ret==='void'?'double':ctype(m.ret))+' axs_graph_checked_'+m.exportName+'(int*,AXSState*'+(m.params.length?','+m.params.map(p=>ctype(p.kind)).join(','):'')+');'),
 ...state.methods.flatMap((m,i)=>!m.projection?[]:m.projection.kind==='grid_for_each'?['extern int axs_projection_foreach_'+i+'(AXSState*,uintptr_t);']:m.projection.kind==='grid_flatten'?['extern size_t axs_projection_count_'+i+'(AXSState*);','extern int axs_projection_at_'+i+'(AXSState*,size_t,double*);']:m.projection.kind==='grid_iterator'?['extern size_t axs_projection_rows_'+i+'(AXSState*);','extern size_t axs_projection_row_size_'+i+'(AXSState*,size_t);','extern int axs_projection_row_at_'+i+'(AXSState*,size_t,size_t,double*);']:m.projection.kind==='grid_last_optional'?['extern int axs_projection_last_'+i+'(AXSState*,double*);']:['extern double axs_projection_size_'+i+'(AXSState*);']),
 'typedef struct AXSHostRecord AXSHostRecord;typedef struct {napi_env env;napi_ref fn;uint32_t schema;AXSHostRecord*records;} AXSCallbackCtx;struct AXSHostRecord{AXSHostRecord*next;AXSCallbackCtx*ctx;double nums[32];char*strs[32];size_t lens[32];};',
 'typedef struct {napi_env env;napi_value fn;} AXSVisitCtx;',
 'static void clear_records(AXSCallbackCtx*c){if(!c)return;AXSHostRecord*r=c->records;c->records=NULL;while(r){AXSHostRecord*n=r->next;for(size_t i=0;i<32;i++)free(r->strs[i]);free(r);r=n;}}',
 'static uintptr_t snapshot_record(AXSCallbackCtx*c,napi_value obj){napi_env env=c->env;napi_valuetype ot;if(napi_typeof(env,obj,&ot)!=napi_ok||ot!=napi_object){napi_throw_type_error(env,NULL,"AXS callback must return a fixed record");return 0;}AXSHostRecord*r=(AXSHostRecord*)calloc(1,sizeof(*r));if(!r){napi_throw_error(env,NULL,"AXS callback record allocation");return 0;}r->ctx=c;switch(c->schema){'+callbackSchemaC(state)+'default:goto bad;}r->next=c->records;c->records=r;return (uintptr_t)r;oom:napi_throw_error(env,NULL,"AXS callback string allocation");goto drop;bad:napi_throw_type_error(env,NULL,"AXS callback record field mismatch");drop:for(size_t i=0;i<32;i++)free(r->strs[i]);free(r);return 0;}',
 'uintptr_t axs_host_callback_call(uintptr_t raw,double arg){AXSCallbackCtx*c=(AXSCallbackCtx*)raw;if(!c)return 0;napi_env env=c->env;napi_value fn,recv,a,res;if(napi_get_reference_value(env,c->fn,&fn)!=napi_ok||napi_get_undefined(env,&recv)!=napi_ok||napi_create_double(env,arg,&a)!=napi_ok)return 0;if(napi_call_function(env,recv,fn,1,&a,&res)!=napi_ok)return 0;return snapshot_record(c,res);}',
 'double axs_host_callback_num(uintptr_t raw,uint32_t field){AXSHostRecord*r=(AXSHostRecord*)raw;return r&&field<32?r->nums[field]:0.0;}',
 'int axs_host_callback_str_cmp(uintptr_t la,uint32_t lf,uintptr_t ra,uint32_t rf){AXSHostRecord*l=(AXSHostRecord*)la,*r=(AXSHostRecord*)ra;if(!l||!r||lf>=32||rf>=32)return 0;size_t n=l->lens[lf]<r->lens[rf]?l->lens[lf]:r->lens[rf];int c=n?memcmp(l->strs[lf],r->strs[rf],n):0;if(c)return c<0?-1:1;return l->lens[lf]<r->lens[rf]?-1:l->lens[lf]>r->lens[rf]?1:0;}',
 'int axs_host_visit(uintptr_t raw,double v){AXSVisitCtx*c=(AXSVisitCtx*)raw;napi_value a,res,recv;if(!c||napi_create_double(c->env,v,&a)!=napi_ok||napi_get_undefined(c->env,&recv)!=napi_ok)return 0;return napi_call_function(c->env,recv,c->fn,1,&a,&res)==napi_ok;}',
 'static const napi_type_tag tag={UINT64_C(0x'+tag.slice(0,16)+'),UINT64_C(0x'+tag.slice(16,32)+')};',
 'typedef struct {AXSState*state;AXSCallbackCtx*callbacks['+Math.max(1,state.callbacks.length)+'];uint32_t busy,visits,epoch;} Handle;',
 'static void cleanup_callbacks(Handle*h){if(!h)return;for(size_t i=0;i<'+state.callbacks.length+';i++){AXSCallbackCtx*c=h->callbacks[i];if(!c)continue;clear_records(c);if(c->fn)napi_delete_reference(c->env,c->fn);free(c);h->callbacks[i]=NULL;}}',
 'static void finalizer(napi_env env,void*data,void*hint){(void)env;(void)hint;Handle*h=(Handle*)data;if(!h)return;if(h->state)axs_state_destroy(h->state);cleanup_callbacks(h);free(h);}',
 'static Handle* get_handle(napi_env env,napi_value v,int live){bool ok=false;void*p=NULL;if(napi_check_object_type_tag(env,v,&tag,&ok)!=napi_ok||!ok||napi_unwrap(env,v,&p)!=napi_ok||!p){napi_throw_type_error(env,NULL,"AXS foreign graph state handle");return NULL;}Handle*h=(Handle*)p;if(live&&!h->state){napi_throw_error(env,NULL,"AXS graph state disposed");return NULL;}return h;}',
 'static int read_ok(napi_env env,Handle*h){if(h->busy){napi_throw_error(env,NULL,"AXS graph state callback reentry");return 0;}return 1;}',
 'static int mutate_enter(napi_env env,Handle*h){if(h->busy||h->visits){napi_throw_error(env,NULL,"AXS graph state mutation during callback/visitor");return 0;}h->busy=1;return 1;}',
 'static void mutate_leave(Handle*h,int committed){h->busy=0;if(committed)h->epoch++;}',
 'static void clear_scope(Handle*h){for(size_t i=0;i<'+state.callbacks.length+';i++)clear_records(h->callbacks[i]);}',
 'static int exception_pending(napi_env env){bool b=false;napi_is_exception_pending(env,&b);return b?1:0;}'
 ];
 // Constructor.
 out.push('static napi_value create(napi_env env,napi_callback_info info){size_t argc='+String(ctor.length+1)+';napi_value args['+String(ctor.length+1)+'],obj;CHECK(napi_get_cb_info(env,info,&argc,args,NULL,NULL));if(argc!='+ctor.length+'){napi_throw_type_error(env,NULL,"AXS graph state constructor arity");return NULL;}Handle*h=(Handle*)calloc(1,sizeof(*h));if(!h){napi_throw_error(env,NULL,"AXS graph state handle allocation");return NULL;}');
 for(const [i,p] of ctor.entries()){
  if(p.kind==='callback'){
   const cb=cbByParam.get(i);out.push('napi_valuetype t'+i+';if(napi_typeof(env,args['+i+'],&t'+i+')!=napi_ok||t'+i+'!=napi_function){napi_throw_type_error(env,NULL,"AXS callback constructor argument");goto fail;}AXSCallbackCtx*c'+i+'=(AXSCallbackCtx*)calloc(1,sizeof(*c'+i+'));if(!c'+i+'){napi_throw_error(env,NULL,"AXS callback context allocation");goto fail;}c'+i+'->env=env;c'+i+'->schema='+cb.index+';if(napi_create_reference(env,args['+i+'],1,&c'+i+'->fn)!=napi_ok){free(c'+i+');goto fail;}h->callbacks['+cb.index+']=c'+i+';uintptr_t a'+i+'=(uintptr_t)c'+i+';');
  }else out.push((p.kind==='num'?'double':'bool')+' a'+i+';if('+(p.kind==='num'?'napi_get_value_double':'napi_get_value_bool')+'(env,args['+i+'],&a'+i+')!=napi_ok){napi_throw_type_error(env,NULL,"AXS scalar constructor argument");goto fail;}');
 }
 out.push('int status=0;h->state=axs_state_create(&status'+ctor.map((_,i)=>',a'+i).join('')+');if(status||!h->state){napi_throw_error(env,NULL,"AXS graph state create failed");goto fail;}if(napi_create_object(env,&obj)!=napi_ok||napi_type_tag_object(env,obj,&tag)!=napi_ok||napi_wrap(env,obj,h,finalizer,NULL,NULL)!=napi_ok){napi_throw_error(env,NULL,"AXS graph state wrap failed");goto fail;}return obj;fail:if(h->state)axs_state_destroy(h->state);cleanup_callbacks(h);free(h);return NULL;}');
 out.push('static napi_value dispose(napi_env env,napi_callback_info info){size_t argc=1;napi_value a[1],u;CHECK(napi_get_cb_info(env,info,&argc,a,NULL,NULL));if(argc!=1){napi_throw_type_error(env,NULL,"dispose arity");return NULL;}Handle*h=get_handle(env,a[0],0);if(!h)return NULL;if(h->busy||h->visits){napi_throw_error(env,NULL,"AXS graph state dispose during callback/visitor");return NULL;}if(h->state){axs_state_destroy(h->state);h->state=NULL;h->epoch++;}clear_scope(h);CHECK(napi_get_undefined(env,&u));return u;}');
 out.push('static napi_value live(napi_env env,napi_callback_info info){size_t argc=1;napi_value a[1],v;CHECK(napi_get_cb_info(env,info,&argc,a,NULL,NULL));Handle*h=get_handle(env,a[0],1);if(!h||!read_ok(env,h))return NULL;CHECK(napi_create_double(env,(double)axs_state_live(h->state),&v));return v;}');
 const regs=[['__axs_graph_state_create','create'],['__axs_graph_state_dispose','dispose'],['__axs_graph_state_live','live']];
 for(const [mi,m] of state.methods.entries()){
  const fn='method_'+mi,argc=1+m.params.length;out.push('static napi_value '+fn+'(napi_env env,napi_callback_info info){size_t argc='+argc+';napi_value a['+Math.max(1,argc)+'],r;CHECK(napi_get_cb_info(env,info,&argc,a,NULL,NULL));if(argc!='+argc+'){napi_throw_type_error(env,NULL,"AXS graph method arity");return NULL;}Handle*h=get_handle(env,a[0],1);if(!h)return NULL;clear_scope(h);');
  if(!m.projection){
   for(const [i,p] of m.params.entries())out.push((p.kind==='num'?'double':'bool')+' p'+i+';if('+(p.kind==='num'?'napi_get_value_double':'napi_get_value_bool')+'(env,a['+(i+1)+'],&p'+i+')!=napi_ok){napi_throw_type_error(env,NULL,"AXS graph scalar argument");return NULL;}');
   out.push('if(!mutate_enter(env,h))return NULL;int st=0;'+(m.ret==='void'?'double':ctype(m.ret))+' v=axs_graph_checked_'+m.exportName+'(&st,h->state'+m.params.map((_,i)=>',p'+i).join('')+');int pending=exception_pending(env);mutate_leave(h,!st&&!pending);clear_scope(h);if(pending){if(h->state){axs_state_destroy(h->state);h->state=NULL;h->epoch++;}return NULL;}if(st){char msg[64];snprintf(msg,sizeof(msg),"AXS graph state error %d",st);napi_throw_error(env,NULL,msg);return NULL;}');
   if(m.ret==='void')out.push('(void)v;CHECK(napi_get_undefined(env,&r));return r;}');else if(m.ret==='bool')out.push('CHECK(napi_get_boolean(env,v!=0,&r));return r;}');else out.push('CHECK(napi_create_double(env,v,&r));return r;}');
  }else if(m.projection.kind==='grid_for_each'){
   out.push('napi_valuetype t;if(napi_typeof(env,a[1],&t)!=napi_ok||t!=napi_function){napi_throw_type_error(env,NULL,"AXS visitor argument");return NULL;}if(!read_ok(env,h))return NULL;h->visits++;AXSVisitCtx vc={env,a[1]};int st=axs_projection_foreach_'+mi+'(h->state,(uintptr_t)&vc);h->visits--;clear_scope(h);if(st){if(!exception_pending(env))napi_throw_error(env,NULL,"AXS projection failed");return NULL;}CHECK(napi_get_undefined(env,&r));return r;}');
  }else if(m.projection.kind==='grid_flatten'){
   out.push('if(!read_ok(env,h))return NULL;size_t n=axs_projection_count_'+mi+'(h->state);if(n==SIZE_MAX||n>UINT32_MAX){napi_throw_range_error(env,NULL,"AXS projection overflow");return NULL;}CHECK(napi_create_array_with_length(env,n,&r));for(size_t i=0;i<n;i++){double v;napi_value x;if(!axs_projection_at_'+mi+'(h->state,i,&v)){napi_throw_error(env,NULL,"AXS projection changed");return NULL;}CHECK(napi_create_double(env,v,&x));CHECK(napi_set_element(env,r,(uint32_t)i,x));}return r;}');
  }else if(m.projection.kind==='grid_iterator'){
   out.push('napi_throw_error(env,NULL,"AXS iterator requires cursor ABI");return NULL;}');
  }else if(m.projection.kind==='grid_last_optional'){
   out.push('if(!read_ok(env,h))return NULL;double v;if(!axs_projection_last_'+mi+'(h->state,&v)){CHECK(napi_get_undefined(env,&r));return r;}CHECK(napi_create_double(env,v,&r));return r;}');
  }else if(m.projection.kind==='grid_size')out.push('if(!read_ok(env,h))return NULL;CHECK(napi_create_double(env,axs_projection_size_'+mi+'(h->state),&r));return r;}');
  regs.push(['__axs_graph_state_call_'+m.name,fn]);
  if(m.projection?.kind==='grid_iterator'){
   const base='cursor_'+mi;
   out.push('static napi_value '+base+'_epoch(napi_env env,napi_callback_info info){size_t argc=1;napi_value a[1],r;CHECK(napi_get_cb_info(env,info,&argc,a,NULL,NULL));Handle*h=get_handle(env,a[0],1);if(!h||!read_ok(env,h))return NULL;CHECK(napi_create_uint32(env,h->epoch,&r));return r;}');
   out.push('static napi_value '+base+'_rows(napi_env env,napi_callback_info info){size_t argc=1;napi_value a[1],r;CHECK(napi_get_cb_info(env,info,&argc,a,NULL,NULL));Handle*h=get_handle(env,a[0],1);if(!h||!read_ok(env,h))return NULL;size_t n=axs_projection_rows_'+mi+'(h->state);if(n>UINT32_MAX){napi_throw_range_error(env,NULL,"AXS iterator rows");return NULL;}CHECK(napi_create_uint32(env,(uint32_t)n,&r));return r;}');
   out.push('static napi_value '+base+'_size(napi_env env,napi_callback_info info){size_t argc=2;napi_value a[2],r;uint32_t row;CHECK(napi_get_cb_info(env,info,&argc,a,NULL,NULL));Handle*h=get_handle(env,a[0],1);if(!h||!read_ok(env,h))return NULL;if(argc!=2||napi_get_value_uint32(env,a[1],&row)!=napi_ok){napi_throw_type_error(env,NULL,"AXS iterator row");return NULL;}size_t n=axs_projection_row_size_'+mi+'(h->state,row);if(n==SIZE_MAX||n>UINT32_MAX){napi_throw_range_error(env,NULL,"AXS iterator row size");return NULL;}CHECK(napi_create_uint32(env,(uint32_t)n,&r));return r;}');
   out.push('static napi_value '+base+'_at(napi_env env,napi_callback_info info){size_t argc=3;napi_value a[3],r;uint32_t row,idx;CHECK(napi_get_cb_info(env,info,&argc,a,NULL,NULL));Handle*h=get_handle(env,a[0],1);if(!h||!read_ok(env,h))return NULL;if(argc!=3||napi_get_value_uint32(env,a[1],&row)!=napi_ok||napi_get_value_uint32(env,a[2],&idx)!=napi_ok){napi_throw_type_error(env,NULL,"AXS iterator cursor");return NULL;}double v;if(!axs_projection_row_at_'+mi+'(h->state,row,idx,&v)){napi_throw_range_error(env,NULL,"AXS iterator cursor changed");return NULL;}CHECK(napi_create_double(env,v,&r));return r;}');
   regs.push(['__axs_graph_state_cursor_epoch_'+m.name,base+'_epoch'],['__axs_graph_state_cursor_rows_'+m.name,base+'_rows'],['__axs_graph_state_cursor_size_'+m.name,base+'_size'],['__axs_graph_state_cursor_at_'+m.name,base+'_at']);
  }
 }
 out.push('static napi_value init(napi_env env,napi_value exports){');regs.forEach(([name,fn],i)=>out.push('napi_value f'+i+';CHECK(napi_create_function(env,"'+name+'",NAPI_AUTO_LENGTH,'+fn+',NULL,&f'+i+'));CHECK(napi_set_named_property(env,exports,"'+name+'",f'+i+'));'));out.push('return exports;}','NAPI_MODULE(axs_host_state,init)');
 return out.join('\n')+'\n';
}

function wasmWrapperC(state){
 const ctor=state.ctor?.params??[],ct=ctor.map((p,i)=>(p.kind==='callback'?'uintptr_t':ctype(p.kind))+' a'+i),args=ctor.map((_,i)=>'a'+i);
 const out=['#include <stdint.h>','#include <stddef.h>','extern void axs_graph_heap_owned_boundary(size_t);',
  'static AXSState*bound=NULL;static int bound_status=0;static uint32_t bound_busy=0,bound_visits=0,bound_epoch=0;',
  '__attribute__((export_name("__axs_graph_state_status"))) int state_status(void){return bound_status;}',
  '__attribute__((export_name("__axs_graph_state_epoch"))) uint32_t state_epoch(void){return bound_epoch;}',
  '__attribute__((export_name("__axs_graph_state_abort"))) void state_abort(void){AXSState*s=bound;bound=NULL;bound_busy=bound_visits=0;if(s)axs_state_destroy(s);axs_graph_heap_owned_boundary(0);bound_status=0;bound_epoch++;}',
  '__attribute__((export_name("__axs_graph_state_recover_read"))) void state_recover_read(void){bound_visits=0;bound_status=0;}',
  '__attribute__((export_name("__axs_graph_state_create"))) void state_create('+(ct.join(',')||'void')+'){if(bound||bound_busy||bound_visits){bound_status=11;return;}axs_graph_heap_owned_boundary(0);bound_status=0;bound=axs_state_create(&bound_status'+(args.length?','+args.join(','):'')+');if(bound_status||!bound){axs_state_destroy(bound);bound=NULL;axs_graph_heap_owned_boundary(0);return;}bound_epoch=0;axs_graph_heap_owned_boundary(axs_state_live(bound));}',
  '__attribute__((export_name("__axs_graph_state_dispose"))) void state_dispose(void){if(bound_busy||bound_visits){bound_status=12;return;}if(!bound){bound_status=0;return;}AXSState*s=bound;bound=NULL;axs_state_destroy(s);axs_graph_heap_owned_boundary(0);bound_status=0;bound_epoch++;}',
  '__attribute__((export_name("__axs_graph_state_live"))) size_t state_live(void){if(!bound){bound_status=11;return 0;}if(bound_busy){bound_status=12;return 0;}bound_status=0;return axs_state_live(bound);}'];
 for(const [i,m] of state.methods.entries()){
  if(!m.projection){
   const ps=m.params.map((p,j)=>ctype(p.kind)+' a'+j),as=m.params.map((_,j)=>'a'+j),rt=m.ret==='void'?'double':ctype(m.ret);
   out.push('__attribute__((export_name("__axs_graph_state_call_'+m.name+'"))) '+rt+' call_'+i+'('+ps.join(',')+'){if(!bound){bound_status=11;return 0;}if(bound_busy||bound_visits){bound_status=12;return 0;}bound_busy=1;axs_graph_heap_owned_boundary(axs_state_live(bound));bound_status=0;'+rt+' v=axs_graph_checked_'+m.exportName+'(&bound_status,bound'+(as.length?','+as.join(','):'')+');bound_busy=0;if(!bound_status)bound_epoch++;axs_graph_heap_owned_boundary(axs_state_live(bound));return v;}');
  }else if(m.projection.kind==='grid_for_each'){
   out.push('__attribute__((export_name("__axs_graph_state_call_'+m.name+'"))) int proj_each_'+i+'(uintptr_t v){if(!bound){bound_status=11;return 0;}if(bound_busy){bound_status=12;return 0;}bound_visits++;bound_status=axs_projection_foreach_'+i+'(bound,v);bound_visits--;return bound_status?0:1;}');
  }else if(m.projection.kind==='grid_flatten'){
   out.push('__attribute__((export_name("__axs_graph_state_projection_count_'+m.name+'"))) size_t proj_count_'+i+'(void){if(!bound||bound_busy){bound_status=bound?12:11;return 0;}bound_status=0;return axs_projection_count_'+i+'(bound);}');
   out.push('__attribute__((export_name("__axs_graph_state_projection_at_'+m.name+'"))) double proj_at_'+i+'(size_t n){double v=0;if(!bound||bound_busy||!axs_projection_at_'+i+'(bound,n,&v)){bound_status=bound?3:11;return 0;}bound_status=0;return v;}');
  }else if(m.projection.kind==='grid_iterator'){
   out.push('__attribute__((export_name("__axs_graph_state_cursor_rows_'+m.name+'"))) size_t cursor_rows_'+i+'(void){if(!bound||bound_busy){bound_status=bound?12:11;return 0;}bound_status=0;return axs_projection_rows_'+i+'(bound);}');
   out.push('__attribute__((export_name("__axs_graph_state_cursor_size_'+m.name+'"))) size_t cursor_size_'+i+'(size_t r){if(!bound||bound_busy){bound_status=bound?12:11;return 0;}size_t n=axs_projection_row_size_'+i+'(bound,r);if(n==SIZE_MAX){bound_status=3;return 0;}bound_status=0;return n;}');
   out.push('__attribute__((export_name("__axs_graph_state_cursor_at_'+m.name+'"))) double cursor_at_'+i+'(size_t r,size_t j){double v=0;if(!bound||bound_busy||!axs_projection_row_at_'+i+'(bound,r,j,&v)){bound_status=bound?3:11;return 0;}bound_status=0;return v;}');
  }else if(m.projection.kind==='grid_last_optional'){
   out.push('__attribute__((export_name("__axs_graph_state_projection_present_'+m.name+'"))) int proj_present_'+i+'(void){if(!bound||bound_busy){bound_status=bound?12:11;return 0;}double v;bound_status=0;return axs_projection_last_'+i+'(bound,&v);}');
   out.push('__attribute__((export_name("__axs_graph_state_projection_value_'+m.name+'"))) double proj_value_'+i+'(void){double v=0;if(!bound||bound_busy||!axs_projection_last_'+i+'(bound,&v)){bound_status=bound?3:11;return 0;}bound_status=0;return v;}');
  }else if(m.projection.kind==='grid_size'){
   out.push('__attribute__((export_name("__axs_graph_state_call_'+m.name+'"))) double proj_size_'+i+'(void){if(!bound||bound_busy){bound_status=bound?12:11;return 0;}bound_status=0;return axs_projection_size_'+i+'(bound);}');
  }
 }
 return out.join('\n')+'\n';
}

function ctorMeta(state){return (state.ctor?.params??[]).map((p,i)=>({kind:p.kind,...(Object.hasOwn(p,'default')?(p.kind==='num'?{defaultBits:p.default}:{default:p.default}):{}),callback:state.callbacks.find(c=>c.param===i)??null}));}

function facade(state,binary,target,className){
 const ctor=ctorMeta(state),methods=state.methods;
 const lines=['import fs from "node:fs";',...(target==='native'?['import {createRequire} from "node:module";','const require=createRequire(import.meta.url);','const raw=require("./'+binary+'");']:['const module=new WebAssembly.Module(fs.readFileSync(new URL("./'+binary+'",import.meta.url)));']),
  'const ctor='+JSON.stringify(ctor)+';','const methods='+JSON.stringify(methods)+';','const encoder=new TextEncoder();',
  'function numBits(h){if(typeof h!=="string"||h.length!==16)throw new TypeError("AXS numeric default bits");const a=new Uint8Array(8);for(let i=0;i<8;i++)a[i]=Number.parseInt(h.slice(i*2,i*2+2),16);return new DataView(a.buffer).getFloat64(0,false);}',
  'function ctorArgs(args){if(args.length>ctor.length)throw new TypeError("AXS constructor arity");return ctor.map((p,i)=>{let v=args[i];if(v===undefined){if(Object.hasOwn(p,"defaultBits"))v=numBits(p.defaultBits);else if(Object.hasOwn(p,"default"))v=p.default;}const t=p.kind==="callback"?"function":p.kind==="num"?"number":"boolean";if(typeof v!==t)throw new TypeError("AXS constructor argument");return v;});}',
  'function methodArgs(m,args){if(args.length!==m.params.length)throw new TypeError("AXS graph method arity");return args.map((v,i)=>{const t=m.params[i].kind==="num"?"number":"boolean";if(typeof v!==t)throw new TypeError("AXS graph scalar argument");return v;});}',
  'function cmpBytes(a,b){const x=encoder.encode(a),y=encoder.encode(b),n=Math.min(x.length,y.length);for(let i=0;i<n;i++)if(x[i]!==y[i])return x[i]-y[i];return x.length-y.length;}'];
 if(target==='wasm')lines.push('function validateRecord(schema,v){if(v===null||typeof v!=="object")throw new TypeError("AXS callback record");const out=[];for(const f of schema.fields){const x=v[f.name],t=f.kind==="num"?"number":f.kind==="bool"?"boolean":"string";if(typeof x!==t)throw new TypeError("AXS callback record field");out.push(x);}return out;}');
 lines.push('export function createGraphStateClass(){return class '+className+' {');
 if(target==='native')lines.push('#h;#disposed=false;constructor(...args){this.#h=raw.__axs_graph_state_create(...ctorArgs(args));}#assert(){if(this.#disposed)throw new Error("AXS graph state disposed");}get live(){this.#assert();return raw.__axs_graph_state_live(this.#h);}dispose(){if(!this.#disposed){raw.__axs_graph_state_dispose(this.#h);this.#disposed=true;}}');
 else lines.push('#r;#disposed=false;#records=new Map();#next=1;#visitors=new Map();constructor(...args){const values=ctorArgs(args),callbacks=new Map();for(let i=0;i<ctor.length;i++)if(ctor[i].kind==="callback")callbacks.set(i+1,{fn:values[i],schema:ctor[i].callback});const self=this;const imports={env:{axs_host_callback_call(ctx,arg){const c=callbacks.get(ctx);if(!c)throw new Error("AXS callback context");const id=self.#next++;self.#records.set(id,validateRecord(c.schema,c.fn(arg)));return id;},axs_host_callback_num(id,field){const r=self.#records.get(id);if(!r)throw new Error("AXS callback record lifetime");return Number(r[field]);},axs_host_callback_str_cmp(a,af,b,bf){const x=self.#records.get(a),y=self.#records.get(b);if(!x||!y)throw new Error("AXS callback record lifetime");return cmpBytes(x[af],y[bf]);},axs_host_visit(id,v){const fn=self.#visitors.get(id);if(!fn)throw new Error("AXS visitor lifetime");fn(v);return 1;}}};this.#r=new WebAssembly.Instance(module,imports).exports;const rawArgs=values.map((v,i)=>ctor[i].kind==="callback"?i+1:v);this.#r.__axs_graph_state_create(...rawArgs);this.#status();}#status(){const s=this.#r.__axs_graph_state_status();if(s)throw new Error("AXS graph state error "+s);}#scope(fn){this.#records.clear();try{return fn();}finally{this.#records.clear();}}#abort(e){try{this.#r.__axs_graph_state_abort();}finally{this.#disposed=true;this.#records.clear();this.#visitors.clear();}throw e;}#assert(){if(this.#disposed)throw new Error("AXS graph state disposed");}get live(){this.#assert();const v=this.#r.__axs_graph_state_live();this.#status();return Number(v);}dispose(){if(!this.#disposed){this.#r.__axs_graph_state_dispose();this.#status();this.#disposed=true;this.#records.clear();this.#visitors.clear();}}');
 for(const [i,m] of methods.entries()){
  const p=m.projection;
  if(target==='native'){
   if(p?.kind==='grid_iterator'){
    const epoch=JSON.stringify('__axs_graph_state_cursor_epoch_'+m.name),rows=JSON.stringify('__axs_graph_state_cursor_rows_'+m.name),size=JSON.stringify('__axs_graph_state_cursor_size_'+m.name),at=JSON.stringify('__axs_graph_state_cursor_at_'+m.name);
    lines.push('*'+m.name+'(){this.#assert();const e=raw['+epoch+'](this.#h);for(let r=0;;r++){if(raw['+epoch+'](this.#h)!==e)throw new Error("AXS iterator invalidated by mutation");const nr=raw['+rows+'](this.#h);if(r>=nr)return;const n=raw['+size+'](this.#h,r);for(let j=0;j<n;j++){if(raw['+epoch+'](this.#h)!==e)throw new Error("AXS iterator invalidated by mutation");yield raw['+at+'](this.#h,r,j);}}}');
   }else if(m.accessor)lines.push('get '+m.name+'(){this.#assert();return raw['+JSON.stringify('__axs_graph_state_call_'+m.name)+'](this.#h);}');
   else lines.push(m.name+'(...args){this.#assert();return raw['+JSON.stringify('__axs_graph_state_call_'+m.name)+'](this.#h,...args);}');
  }else if(!p){
   const name=JSON.stringify('__axs_graph_state_call_'+m.name);
   lines.push(m.name+'(...args){this.#assert();const a=methodArgs(methods['+i+'],args);let completed=false;try{return this.#scope(()=>{const v=this.#r['+name+'](...a);completed=true;this.#status();return '+(m.ret==='void'?'undefined':m.ret==='bool'?'!!v':'v')+';});}catch(e){if(completed&&this.#r.__axs_graph_state_status()===12)throw e;return this.#abort(e);}}');
  }else if(p.kind==='grid_for_each'){
   lines.push(m.name+'(fn){this.#assert();if(typeof fn!=="function")throw new TypeError("AXS visitor");const id=1;this.#visitors.set(id,fn);try{this.#scope(()=>{try{this.#r['+JSON.stringify('__axs_graph_state_call_'+m.name)+'](id);}catch(e){this.#r.__axs_graph_state_recover_read();throw e;}this.#status();});}finally{this.#visitors.delete(id);}}');
  }else if(p.kind==='grid_flatten'){
   const expr='(()=>{const n=Number(this.#r['+JSON.stringify('__axs_graph_state_projection_count_'+m.name)+']());this.#status();const a=new Array(n);for(let i=0;i<n;i++){a[i]=this.#r['+JSON.stringify('__axs_graph_state_projection_at_'+m.name)+'](i);this.#status();}return a;})()';
   lines.push(m.name+'(){this.#assert();return '+expr+';}');
  }else if(p.kind==='grid_iterator'){
   const rows=JSON.stringify('__axs_graph_state_cursor_rows_'+m.name),size=JSON.stringify('__axs_graph_state_cursor_size_'+m.name),at=JSON.stringify('__axs_graph_state_cursor_at_'+m.name);
   lines.push('*'+m.name+'(){this.#assert();const e=this.#r.__axs_graph_state_epoch();for(let r=0;;r++){if(this.#r.__axs_graph_state_epoch()!==e)throw new Error("AXS iterator invalidated by mutation");const nr=Number(this.#r['+rows+']());this.#status();if(r>=nr)return;const n=Number(this.#r['+size+'](r));this.#status();for(let j=0;j<n;j++){if(this.#r.__axs_graph_state_epoch()!==e)throw new Error("AXS iterator invalidated by mutation");const v=this.#r['+at+'](r,j);this.#status();yield v;}}}');
  }else if(p.kind==='grid_last_optional')lines.push(m.name+'(){this.#assert();if(!this.#r['+JSON.stringify('__axs_graph_state_projection_present_'+m.name)+']()){this.#status();return undefined;}const v=this.#r['+JSON.stringify('__axs_graph_state_projection_value_'+m.name)+']();this.#status();return v;}');
  else if(p.kind==='grid_size')lines.push('get '+m.name+'(){this.#assert();const v=this.#r['+JSON.stringify('__axs_graph_state_call_'+m.name)+']();this.#status();return v;}');
 }
 lines.push('};}','export const GraphState=createGraphStateClass();','export function createGraphState(...args){return new GraphState(...args);}','');return lines.join('\n');
}

function nodeHeaders(include){const xs=include?[include]:[path.resolve(path.dirname(process.execPath),'../include/node'),'/usr/include/node','/usr/local/include/node'];const d=xs.find(x=>fs.existsSync(path.join(x,'node_api.h')));if(!d)fail('Node-API headers missing');return d;}
function clang(args){const r=spawnSync(process.env.CLANG||'clang',args,{encoding:'utf8',timeout:120000});if(r.error||r.status!==0)fail(r.error?.message||r.stderr||'clang failed');}

export function linkGraphHostStateNative(result,out,{opt='2',include=process.env.AXS_NODE_INCLUDE,className=result.state?.className??'GraphState'}={}){
 result=compileGraphHIR(result.hir,{semanticAudit:true,referenceLoops:true});
 const state=stateSpec(result);if(!/^[0-3]$/.test(String(opt))||!ident(className))fail('invalid native link options');out=path.resolve(out);if(!out.endsWith('.node'))fail('native output must end .node');fs.mkdirSync(path.dirname(out),{recursive:true});const c=out+'.c',w=out+'.wrapper.c';fs.writeFileSync(c,result.c+'\n'+projectionC(state));fs.writeFileSync(w,nativeWrapperC(result,state,out));const flags=['-O'+opt,'-fno-fast-math','-ffp-contract=off','-shared','-fPIC','-DNAPI_VERSION=8','-I',nodeHeaders(include),c,w,'-o',out];if(process.platform==='darwin')flags.push('-undefined','dynamic_lookup');else flags.push('-lm');clang(flags);fs.writeFileSync(out+'.state.json',JSON.stringify({target:'native',state},null,2));fs.writeFileSync(out+'.mjs',facade(state,path.basename(out),'native',className));return out;
}

export function linkGraphHostStateWasm(result,out,{opt='3',className=result.state?.className??'GraphState'}={}){
 result=compileGraphHIR(result.hir,{semanticAudit:true,referenceLoops:true});
 const state=stateSpec(result);if(!/^[0-3]$/.test(String(opt))||!ident(className))fail('invalid wasm link options');out=path.resolve(out);if(!out.endsWith('.wasm'))fail('WASM output must end .wasm');fs.mkdirSync(path.dirname(out),{recursive:true});const c=out+'.c';fs.writeFileSync(c,result.c+'\n'+projectionC(state)+wasmWrapperC(state));const rem=fs.readFileSync(path.join(here,'../crates/core/src/number_rem.ll'),'utf8').replace('define internal double @axs_number_rem(','define double @fmod(');fs.writeFileSync(out+'.rem.ll',rem);const flags=['--target=wasm32','-O'+opt,'-fno-fast-math','-ffp-contract=off','-ffreestanding','-nostdlib','-I',path.join(here,'wasm-graph-include')];clang([...flags,'-fno-builtin','-c',path.join(here,'wasm-graph-runtime.c'),'-o',out+'.runtime.o']);clang([...flags,'-Wl,--no-entry','-Wl,--allow-undefined','-Wl,--max-memory=134217728','-Wl,-z,stack-size=1048576',c,out+'.rem.ll',out+'.runtime.o','-o',out]);const mod=new WebAssembly.Module(fs.readFileSync(out)),allowed=new Set(['axs_host_callback_call','axs_host_callback_num','axs_host_callback_str_cmp','axs_host_visit']);for(const x of WebAssembly.Module.imports(mod))if(x.module!=='env'||!allowed.has(x.name))fail('unexpected WASM import '+x.module+'.'+x.name);fs.writeFileSync(out+'.state.json',JSON.stringify({target:'wasm',state,imports:[...WebAssembly.Module.imports(mod)]},null,2));fs.writeFileSync(out+'.mjs',facade(state,path.basename(out),'wasm',className));return out;
}

export function linkGraphHostState(result,out,{target='native',...opts}={}){return target==='native'?linkGraphHostStateNative(result,out,opts):target==='wasm'?linkGraphHostStateWasm(result,out,opts):fail('unsupported target');}
