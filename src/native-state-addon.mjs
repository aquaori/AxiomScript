// Native-owned instance storage for the existing persistent class ABI.
// This wrapper changes storage ownership and dispatch only. Every state
// transition remains an independently verified CIR function.
// The opaque N-API object is type-tagged before unwrapping; no foreign
// pointers, no JS callbacks, no tracing/RC in the native engine.
import {createHash} from 'node:crypto';
const ident=s=>typeof s==='string'&&/^[A-Za-z_][A-Za-z0-9_]*$/.test(s);
const kinds=new Set(['num','bool']);
const bits=n=>{const b=Buffer.alloc(8);b.writeDoubleBE(n);return b.toString('hex');};
export function nativeStateCode(p,exports,symbol,checked,seed){
 if(!p)return null;
 const width=p.vector.width,max=p.vector.maxElements,header=p.headerLength,count=p.countOffset;
 if(!ident(p.className)||!Number.isSafeInteger(width)||width<1||width>32||!Number.isSafeInteger(max)||max<4||max*width>10000000||!Number.isSafeInteger(header)||header!==p.fields.length+1||count!==header-1||p.fields.some((f,i)=>f.offset!==i||!kinds.has(f.kind)||typeof f.initial!=='number')||!Array.isArray(p.methods)||!p.methods.length)throw Error('invalid native state layout');
 const names=['__axs_state_create','__axs_state_dispose',...p.methods.map(m=>'__axs_state_call_'+m.name)];
 if(new Set(names).size!==names.length||names.some(n=>!ident(n)))throw Error('native state export collision');
 const tag=createHash('sha256').update(seed).update(JSON.stringify(p)).digest('hex');
 const c=[
 '#include <stdlib.h>','#include <string.h>',
 'static const napi_type_tag axs_state_tag={UINT64_C(0x'+tag.slice(0,16)+'),UINT64_C(0x'+tag.slice(16,32)+')};',
 'typedef struct {double header['+header+'];double *data;uint32_t cap;} axs_state;',
 'static void axs_state_clear(axs_state*s){if(s){free(s->data);s->data=NULL;s->cap=0;}}',
 'static void axs_state_finalize(napi_env env,void*data,void*hint){(void)env;(void)hint;axs_state*s=(axs_state*)data;axs_state_clear(s);free(s);}',
 'static axs_state* axs_state_get(napi_env env,napi_value h){bool ok=false;void*p=NULL;if(napi_check_object_type_tag(env,h,&axs_state_tag,&ok)!=napi_ok||!ok||napi_unwrap(env,h,&p)!=napi_ok||!p){napi_throw_type_error(env,0,"AXS foreign state handle");return NULL;}return (axs_state*)p;}',
 'static int axs_state_len(axs_state*s,uint32_t*n){double x=s->header['+count+'];if(!(x>=0.0&&x<=(double)s->cap))return 0;uint32_t v=(uint32_t)x;if((double)v!=x)return 0;*n=v;return 1;}',
 'static int axs_state_reserve(axs_state*s,uint32_t need){if(need>'+max+'u)return 1;if(need<=s->cap)return 0;uint32_t next=s->cap*2u;if(next<need)next=need;if(next>'+max+'u)next='+max+'u;double*p=(double*)realloc(s->data,(size_t)next*'+width+'u*sizeof(double));if(!p)return 2;memset(p+(size_t)s->cap*'+width+'u,0,(size_t)(next-s->cap)*'+width+'u*sizeof(double));s->data=p;s->cap=next;return 0;}',
 'static napi_value axs_state_create(napi_env env,napi_callback_info info){size_t argc=1;napi_value args[1],result;CHECK(napi_get_cb_info(env,info,&argc,args,NULL,NULL));if(argc){napi_throw_type_error(env,0,"AXS constructor arity");return NULL;}axs_state*s=(axs_state*)calloc(1,sizeof(*s));if(!s){napi_throw_error(env,0,"AXS state allocation");return NULL;}s->cap=4;s->data=(double*)calloc(4u*'+width+'u,sizeof(double));if(!s->data){free(s);napi_throw_error(env,0,"AXS state allocation");return NULL;}',
 ...p.fields.map(f=>'{uint64_t b=UINT64_C(0x'+bits(f.initial)+');memcpy(&s->header['+f.offset+'],&b,8);}'),
 'if(napi_create_object(env,&result)!=napi_ok||napi_type_tag_object(env,result,&axs_state_tag)!=napi_ok||napi_wrap(env,result,s,axs_state_finalize,NULL,NULL)!=napi_ok){axs_state_finalize(env,s,NULL);napi_throw_error(env,0,"AXS state handle allocation");return NULL;}return result;}',
 'static napi_value axs_state_dispose(napi_env env,napi_callback_info info){size_t argc=2;napi_value args[2],result;CHECK(napi_get_cb_info(env,info,&argc,args,NULL,NULL));if(argc!=1){napi_throw_type_error(env,0,"AXS state disposal arity");return NULL;}axs_state*s=axs_state_get(env,args[0]);if(!s)return NULL;axs_state_clear(s);CHECK(napi_get_undefined(env,&result));return result;}'
 ];
 const registrations=[['__axs_state_create','axs_state_create'],['__axs_state_dispose','axs_state_dispose']];
 for(const m of p.methods){
  if(!ident(m.name)||!ident(m.exportName)||!['void','bool','records'].includes(m.kind)||!Number.isSafeInteger(m.appendBound)||m.appendBound<0||m.appendBound>max)throw Error('invalid native state method');
  const lanes=m.params.flatMap(p=>p.kind==='record'?p.fields.map(f=>f.kind):[p.kind]);
  if(lanes.some(k=>!kinds.has(k)))throw Error('invalid native state parameter');
  const f=exports.find(f=>f.name===m.exportName),signature=['buffer','buffer',...lanes,...(m.kind==='records'?['buffer']:[])];
  if(!f||f.ret!=='num'||JSON.stringify(f.params)!==JSON.stringify(signature))throw Error('native state method ABI mismatch');
  const n=lanes.length+1,wrap='axs_state_call_'+m.name,call=['s->header',header+'u','s->data','s->cap*'+width+'u'];
  c.push('static napi_value '+wrap+'(napi_env env,napi_callback_info info){size_t argc='+String(n+1)+';napi_value args['+String(n+1)+'],result;CHECK(napi_get_cb_info(env,info,&argc,args,NULL,NULL));if(argc!='+n+'u){napi_throw_type_error(env,0,"AXS state method arity");return NULL;}axs_state*s=axs_state_get(env,args[0]);if(!s)return NULL;if(!s->data){napi_throw_error(env,0,"AXS state disposed");return NULL;}');
  for(const [i,k] of lanes.entries()){
   c.push('napi_valuetype t'+i+';CHECK(napi_typeof(env,args['+(i+1)+'],&t'+i+'));if(t'+i+'!='+(k==='num'?'napi_number':'napi_boolean')+'){napi_throw_type_error(env,0,"AXS state scalar argument");return NULL;}'+(k==='num'?'double':'bool')+' a'+i+';CHECK('+(k==='num'?'napi_get_value_double':'napi_get_value_bool')+'(env,args['+(i+1)+'],&a'+i+'));');
   call.push('a'+i);
  }
  if(m.appendBound||m.kind==='records')c.push('uint32_t len=0;if(!axs_state_len(s,&len)){axs_state_clear(s);napi_throw_error(env,0,"AXS state invariant");return NULL;}');
  if(m.appendBound)c.push('if(len>'+max+'u-'+m.appendBound+'u){napi_throw_range_error(env,0,"AXS state capacity");return NULL;}int reserve=axs_state_reserve(s,len+'+m.appendBound+'u);if(reserve){napi_throw_error(env,0,"AXS state allocation");return NULL;}');
  if(m.kind==='records'){
   c.push('napi_value ab;void*data=NULL;size_t slots=(size_t)len*'+width+'u;CHECK(napi_create_arraybuffer(env,slots*sizeof(double),&data,&ab));CHECK(napi_create_typedarray(env,napi_float64_array,slots,ab,0,&result));');
   call.push('(double*)data','(uint32_t)slots');
  }
  if(checked)c.push('int32_t error=0;');
  c.push('double status='+symbol+m.exportName+'('+[...(checked?['&error']:[]),...call].join(',')+');');
  const bad=(checked?'error||':'')+(m.kind==='void'?'status!=1.0':m.kind==='bool'?'(status!=0.0&&status!=1.0)':'status!=(double)len');
  c.push('if('+bad+'){axs_state_clear(s);napi_throw_error(env,0,"AXS persistent native state contract");return NULL;}');
  if(m.kind==='bool')c.push('CHECK(napi_get_boolean(env,status==1.0,&result));');
  if(m.kind==='void')c.push('CHECK(napi_get_undefined(env,&result));');
  c.push('return result;}');
  registrations.push(['__axs_state_call_'+m.name,wrap]);
 }
 const register=registrations.map(([name,fn],i)=>'napi_value statefn'+i+';CHECK(napi_create_function(env,"'+name+'",NAPI_AUTO_LENGTH,'+fn+',NULL,&statefn'+i+'));CHECK(napi_set_named_property(env,exports,"'+name+'",statefn'+i+'));');
 return {names,c,register};
}
