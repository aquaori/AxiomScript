// Native-owned instance storage for the existing persistent class ABI.
// This wrapper changes storage ownership and dispatch only. Every state
// transition remains an independently verified CIR function.
// The opaque N-API object is type-tagged before unwrapping; no foreign
// pointers, no JS callbacks, no tracing/RC in the native engine.
import {createHash} from 'node:crypto';
const ident=s=>typeof s==='string'&&/^[A-Za-z_][A-Za-z0-9_]*$/.test(s);
const kinds=new Set(['num','bool']);
const bits=n=>{const b=Buffer.alloc(8);b.writeDoubleBE(n);return b.toString('hex');};
function nativeMultiStateCode(p,exports,symbol,checked,seed){
 const vs=p.vectors,h=p.headerLength;
 if(!ident(p.className)||!Array.isArray(p.fields)||!Array.isArray(vs)||vs.length<2||vs.length>16||h!==p.fields.length+vs.length||p.fields.some((f,i)=>!ident(f.name)||f.offset!==i||!kinds.has(f.kind)||typeof f.initial!=='number'||f.kind==='bool'&&f.initial!==0&&f.initial!==1))throw Error('invalid native multi-state layout');
 for(const [i,v] of vs.entries())if(!ident(v.name)||v.index!==i||v.countOffset!==p.fields.length+i||!Array.isArray(v.fields)||v.width!==v.fields.length||v.width<1||v.width>32||!Number.isSafeInteger(v.maxElements)||v.maxElements<4||v.maxElements*v.width>10000000||v.fields.some(f=>!ident(f.name)||f.kind!=='num'))throw Error('invalid native multi-state vector');
 const names=['__axs_state_create','__axs_state_dispose',...p.methods.map(m=>'__axs_state_call_'+m.name)], ms=p.methods.map(m=>{
  if(!ident(m.name)||!ident(m.exportName)||!['void','bool','records'].includes(m.kind)||!Array.isArray(m.appendBounds)||m.appendBounds.length!==vs.length||m.appendBounds.some((x,i)=>!Number.isSafeInteger(x)||x<0||x>vs[i].maxElements)||!Array.isArray(m.params))throw Error('invalid native multi-state method');
  const lanes=m.params.flatMap(q=>q.kind==='record'&&Array.isArray(q.fields)?q.fields.map(f=>f.kind):[q.kind]);
  if(lanes.some(k=>!kinds.has(k))||m.kind==='records'&&(!Number.isSafeInteger(m.resultVector)||!vs[m.resultVector]||m.appendBounds.some(Boolean)))throw Error('invalid native multi-state ABI');
  const f=exports.find(f=>f.name===m.exportName),sig=['buffer',...vs.map(()=> 'buffer'),...lanes,...(m.kind==='records'?['buffer']:[])];
  if(!f||f.ret!=='num'||JSON.stringify(f.params)!==JSON.stringify(sig))throw Error('native state method ABI mismatch');
  return {m,lanes};
 });
 if(new Set(names).size!==names.length||names.some(n=>!ident(n)))throw Error('native state export collision');
 const tag=createHash('sha256').update(seed).update(JSON.stringify(p)).digest('hex'),nv=vs.length;
 const c=['#include <stdlib.h>','#include <string.h>',
 'static const napi_type_tag axs_state_tag={UINT64_C(0x'+tag.slice(0,16)+'),UINT64_C(0x'+tag.slice(16,32)+')};',
 'static const uint32_t axs_w['+nv+']={'+vs.map(v=>v.width+'u')+'},axs_m['+nv+']={'+vs.map(v=>v.maxElements+'u')+'},axs_c['+nv+']={'+vs.map(v=>v.countOffset+'u')+'};',
 'typedef struct{double header['+h+'];double*data['+nv+'];uint32_t cap['+nv+'];}axs_state;',
 'static void axs_state_clear(axs_state*s){if(s)for(uint32_t i=0;i<'+nv+'u;i++){free(s->data[i]);s->data[i]=NULL;s->cap[i]=0;}}',
 'static void axs_state_finalize(napi_env e,void*d,void*h){(void)e;(void)h;axs_state*s=d;axs_state_clear(s);free(s);}',
 'static axs_state*axs_state_get(napi_env e,napi_value h){bool ok=false;void*p=NULL;if(napi_check_object_type_tag(e,h,&axs_state_tag,&ok)!=napi_ok||!ok||napi_unwrap(e,h,&p)!=napi_ok||!p){napi_throw_type_error(e,0,"AXS foreign state handle");return NULL;}return p;}',
 'static int axs_len(axs_state*s,uint32_t i,uint32_t*n){double x=s->header[axs_c[i]];if(!(x>=0&&x<=s->cap[i]))return 0;uint32_t v=(uint32_t)x;if(x!=v)return 0;*n=v;return 1;}',
 'static int axs_reserve(axs_state*s,uint32_t i,uint32_t n){if(n>axs_m[i])return 1;if(n<=s->cap[i])return 0;uint32_t q=s->cap[i]*2u;if(q<n)q=n;if(q>axs_m[i])q=axs_m[i];size_t a=(size_t)s->cap[i]*axs_w[i],b=(size_t)q*axs_w[i];double*p=realloc(s->data[i],b*sizeof(double));if(!p)return 2;memset(p+a,0,(b-a)*sizeof(double));s->data[i]=p;s->cap[i]=q;return 0;}',
 'static napi_value axs_state_create(napi_env e,napi_callback_info info){napi_env env=e;size_t argc=1;napi_value a[1],r;CHECK(napi_get_cb_info(e,info,&argc,a,NULL,NULL));if(argc){napi_throw_type_error(e,0,"AXS constructor arity");return NULL;}axs_state*s=calloc(1,sizeof(*s));if(!s){napi_throw_error(e,0,"AXS state allocation");return NULL;}for(uint32_t i=0;i<'+nv+'u;i++){s->cap[i]=4;s->data[i]=calloc((size_t)4*axs_w[i],sizeof(double));if(!s->data[i]){axs_state_finalize(e,s,NULL);napi_throw_error(e,0,"AXS state allocation");return NULL;}}',
 ...p.fields.map(f=>'{uint64_t b=UINT64_C(0x'+bits(f.initial)+');memcpy(&s->header['+f.offset+'],&b,8);}'),
 'if(napi_create_object(e,&r)!=napi_ok||napi_type_tag_object(e,r,&axs_state_tag)!=napi_ok||napi_wrap(e,r,s,axs_state_finalize,NULL,NULL)!=napi_ok){axs_state_finalize(e,s,NULL);napi_throw_error(e,0,"AXS state handle allocation");return NULL;}return r;}',
 'static napi_value axs_state_dispose(napi_env e,napi_callback_info info){napi_env env=e;size_t argc=2;napi_value a[2],r;CHECK(napi_get_cb_info(e,info,&argc,a,NULL,NULL));if(argc!=1){napi_throw_type_error(e,0,"AXS state disposal arity");return NULL;}axs_state*s=axs_state_get(e,a[0]);if(!s)return NULL;axs_state_clear(s);CHECK(napi_get_undefined(e,&r));return r;}'];
 const reg=[['__axs_state_create','axs_state_create'],['__axs_state_dispose','axs_state_dispose']];
 for(const {m,lanes} of ms){
  const ac=lanes.length+1,w='axs_state_call_'+m.name,call=['s->header',h+'u',...vs.flatMap((v,i)=>['s->data['+i+']','s->cap['+i+']*'+v.width+'u'])];
  c.push('static napi_value '+w+'(napi_env e,napi_callback_info info){napi_env env=e;size_t argc='+String(ac+1)+';napi_value a['+String(ac+1)+'],r;CHECK(napi_get_cb_info(e,info,&argc,a,NULL,NULL));if(argc!='+ac+'u){napi_throw_type_error(e,0,"AXS state method arity");return NULL;}axs_state*s=axs_state_get(e,a[0]);if(!s)return NULL;');
  for(let i=0;i<nv;i++)c.push('if(!s->data['+i+']){napi_throw_error(e,0,"AXS state disposed");return NULL;}uint32_t l'+i+'=0;if(!axs_len(s,'+i+',&l'+i+')){axs_state_clear(s);napi_throw_error(e,0,"AXS state invariant");return NULL;}');
  for(const [i,b] of m.appendBounds.entries())if(b)c.push('if(l'+i+'>'+vs[i].maxElements+'u-'+b+'u){napi_throw_range_error(e,0,"AXS state capacity");return NULL;}if(axs_reserve(s,'+i+',l'+i+'+'+b+')){napi_throw_error(e,0,"AXS state allocation");return NULL;}');
  for(const [i,k] of lanes.entries()){c.push((k==='num'?'double':'bool')+' x'+i+';if('+(k==='num'?'napi_get_value_double':'napi_get_value_bool')+'(e,a['+(i+1)+'],&x'+i+')!=napi_ok){napi_throw_type_error(e,0,"AXS state scalar argument");return NULL;}');call.push('x'+i);}
  const len=m.kind==='records'?'l'+m.resultVector:null;
  if(m.kind==='records'){const v=vs[m.resultVector];c.push('napi_value ab;void*out=NULL;size_t slots=(size_t)'+len+'*'+v.width+'u;CHECK(napi_create_arraybuffer(e,slots*sizeof(double),&out,&ab));CHECK(napi_create_typedarray(e,napi_float64_array,slots,ab,0,&r));');call.push('(double*)out','(uint32_t)slots');}
  if(checked)c.push('int32_t error=0;');
  c.push('double status='+symbol+m.exportName+'('+[...(checked?['&error']:[]),...call]+');');
  const bad=(checked?'error||':'')+(m.kind==='void'?'status!=1.0':m.kind==='bool'?'(status!=0.0&&status!=1.0)':'status!=(double)'+len);
  c.push('if('+bad+'){axs_state_clear(s);napi_throw_error(e,0,"AXS persistent native state contract");return NULL;}');
  if(m.kind==='bool')c.push('CHECK(napi_get_boolean(e,status==1.0,&r));');if(m.kind==='void')c.push('CHECK(napi_get_undefined(e,&r));');c.push('return r;}');reg.push(['__axs_state_call_'+m.name,w]);
 }
 return {names,c,register:reg.map(([n,f],i)=>'napi_value statefn'+i+';CHECK(napi_create_function(env,"'+n+'",NAPI_AUTO_LENGTH,'+f+',NULL,&statefn'+i+'));CHECK(napi_set_named_property(env,exports,"'+n+'",statefn'+i+'));')};
}
export function nativeStateCode(p,exports,symbol,checked,seed){
 if(!p)return null;
 if(p.vectors?.length>1)return nativeMultiStateCode(p,exports,symbol,checked,seed);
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
   c.push((k==='num'?'double':'bool')+' a'+i+';if('+(k==='num'?'napi_get_value_double':'napi_get_value_bool')+'(env,args['+(i+1)+'],&a'+i+')!=napi_ok){napi_throw_type_error(env,0,"AXS state scalar argument");return NULL;}');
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
