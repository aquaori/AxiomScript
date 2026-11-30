// Lifecycle wrappers for Region Graph persistent state.
// C owns AXSState. JS receives either an opaque N-API tagged handle or one
// isolated WebAssembly instance per state object. No state pointer is public.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {validateGraphState} from './graph-state-schema.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const fail=m=>{throw Error('AXS-GRAPH-STATE: '+m);};
const ident=s=>typeof s==='string'&&/^[A-Za-z_][A-Za-z0-9_]*$/.test(s);
const scalar=new Set(['num','bool']);
const returns=new Set(['num','bool','void']);
const ctype=k=>k==='num'?'double':'int';
const zero=k=>k==='num'?'0.0':'0';

function stateSpec(result){
 const state=result?.state;
 if(!state||!Array.isArray(state.fields)||!Array.isArray(state.methods)||!state.methods.length)fail('missing state ABI');
 if(state.fields.some(f=>!f||!ident(f.name)||typeof f.kind!=='string'))fail('invalid state field ABI');
 const names=new Set();
 for(const m of state.methods){
  if(!m||!ident(m.name)||!ident(m.exportName)||names.has(m.name)||!Array.isArray(m.params)||!returns.has(m.ret)||m.params.some(p=>!p||!scalar.has(p.kind)||Object.keys(p).some(k=>k!=='kind')))fail('invalid state method ABI');
  names.add(m.name);
 }
 if(names.has('dispose')||names.has('live'))fail('reserved state method name');
 const proof=validateGraphState(result.hir);
 if(!proof||JSON.stringify(proof.fields)!==JSON.stringify(state.fields)||JSON.stringify(proof.methods)!==JSON.stringify(state.methods)||proof.className!==state.className||JSON.stringify(proof.ctor??null)!==JSON.stringify(state.ctor??null))fail('state proof/metadata mismatch');
 return {...state,...(proof.ctor?{ctor:proof.ctor}:{})};
}


function statusThrowC(){
 return 'static void axs_throw_status(napi_env env,int status){char msg[64];snprintf(msg,sizeof(msg),"AXS graph state error %d",status);napi_throw_error(env,NULL,msg);}';
}

export function graphStateAddonWrapper(result,{tagSeed=''}={}){
 const state=stateSpec(result),tag=createHash('sha256').update(tagSeed).update(result.c??'').update(JSON.stringify(state)).digest('hex');
 const ctor=state.ctor?.params??[],ctorArgs=ctor.map((p,i)=>ctype(p.kind)+' c'+i),ctorNames=ctor.map((_,i)=>'c'+i);
 const ctorReads=ctor.map((p,i)=>(p.kind==='num'?'double':'bool')+' c'+i+';if('+(p.kind==='num'?'napi_get_value_double':'napi_get_value_bool')+'(env,args['+i+'],&c'+i+')!=napi_ok){napi_throw_type_error(env,NULL,"AXS graph state constructor argument");return NULL;}').join('');
 const out=[
  '#include <node_api.h>','#include <stdbool.h>','#include <stdint.h>','#include <stddef.h>','#include <stdio.h>','#include <stdlib.h>',
  '#define CHECK(x) do { if ((x)!=napi_ok) { napi_throw_error(env,NULL,"AXS N-API operation failed"); return NULL; } } while(0)',
  'typedef struct AXSState AXSState;',
  'extern AXSState* axs_state_create(int *status'+(ctorArgs.length?','+ctorArgs.join(','):'')+');',
  'extern void axs_state_destroy(AXSState*);',
  'extern size_t axs_state_live(AXSState*);',
  ...state.methods.map(m=>'extern '+(m.ret==='void'?'double':ctype(m.ret))+' axs_graph_checked_'+m.exportName+'(int *status,AXSState *state'+(m.params.length?', '+m.params.map(p=>ctype(p.kind)).join(', '):'')+');'),
  'static const napi_type_tag axs_graph_state_tag={UINT64_C(0x'+tag.slice(0,16)+'),UINT64_C(0x'+tag.slice(16,32)+')};',
  'typedef struct { AXSState *state; } AXSGraphStateHandle;',
  statusThrowC(),
  'static void axs_state_finalize(napi_env env,void *data,void *hint){(void)env;(void)hint;AXSGraphStateHandle*h=(AXSGraphStateHandle*)data;if(h){if(h->state)axs_state_destroy(h->state);free(h);}}',
  'static AXSGraphStateHandle* axs_handle(napi_env env,napi_value value,int require_live){bool tagged=false;void*ptr=NULL;if(napi_check_object_type_tag(env,value,&axs_graph_state_tag,&tagged)!=napi_ok||!tagged||napi_unwrap(env,value,&ptr)!=napi_ok||!ptr){napi_throw_type_error(env,NULL,"AXS foreign graph state handle");return NULL;}AXSGraphStateHandle*h=(AXSGraphStateHandle*)ptr;if(require_live&&!h->state){napi_throw_error(env,NULL,"AXS graph state disposed");return NULL;}return h;}',
  'static napi_value axs_wrap_create(napi_env env,napi_callback_info info){size_t argc='+String(ctor.length+1)+';napi_value args['+String(ctor.length+1)+'],object;CHECK(napi_get_cb_info(env,info,&argc,args,NULL,NULL));if(argc!='+ctor.length+'u){napi_throw_type_error(env,NULL,"AXS graph state constructor arity");return NULL;}'+ctorReads+'AXSGraphStateHandle*h=(AXSGraphStateHandle*)calloc(1,sizeof(*h));if(!h){napi_throw_error(env,NULL,"AXS graph state handle allocation");return NULL;}int status=0;h->state=axs_state_create(&status'+(ctorNames.length?','+ctorNames.join(','):'')+');if(status||!h->state){axs_state_destroy(h->state);free(h);axs_throw_status(env,status?status:1);return NULL;}if(napi_create_object(env,&object)!=napi_ok||napi_type_tag_object(env,object,&axs_graph_state_tag)!=napi_ok||napi_wrap(env,object,h,axs_state_finalize,NULL,NULL)!=napi_ok){axs_state_destroy(h->state);free(h);napi_throw_error(env,NULL,"AXS graph state handle allocation");return NULL;}return object;}',
  'static napi_value axs_wrap_dispose(napi_env env,napi_callback_info info){size_t argc=2;napi_value args[2],result;CHECK(napi_get_cb_info(env,info,&argc,args,NULL,NULL));if(argc!=1){napi_throw_type_error(env,NULL,"AXS graph state dispose arity");return NULL;}AXSGraphStateHandle*h=axs_handle(env,args[0],0);if(!h)return NULL;if(h->state){AXSState*s=h->state;h->state=NULL;axs_state_destroy(s);}CHECK(napi_get_undefined(env,&result));return result;}',
  'static napi_value axs_wrap_live(napi_env env,napi_callback_info info){size_t argc=2;napi_value args[2],result;CHECK(napi_get_cb_info(env,info,&argc,args,NULL,NULL));if(argc!=1){napi_throw_type_error(env,NULL,"AXS graph state live arity");return NULL;}AXSGraphStateHandle*h=axs_handle(env,args[0],1);if(!h)return NULL;size_t live=axs_state_live(h->state);if(live>9007199254740991ULL){napi_throw_range_error(env,NULL,"AXS graph state live overflow");return NULL;}CHECK(napi_create_double(env,(double)live,&result));return result;}'
 ];
 const registrations=[['__axs_graph_state_create','axs_wrap_create'],['__axs_graph_state_dispose','axs_wrap_dispose'],['__axs_graph_state_live','axs_wrap_live']];
 for(const [mi,m] of state.methods.entries()){
  const argc=m.params.length+1,fn='axs_wrap_method_'+mi;
  out.push('static napi_value '+fn+'(napi_env env,napi_callback_info info){size_t argc='+String(argc+1)+';napi_value args['+String(argc+1)+'],result;CHECK(napi_get_cb_info(env,info,&argc,args,NULL,NULL));if(argc!='+argc+'u){napi_throw_type_error(env,NULL,"AXS graph state method arity");return NULL;}AXSGraphStateHandle*h=axs_handle(env,args[0],1);if(!h)return NULL;');
  for(const [i,p] of m.params.entries()){
   out.push('napi_valuetype t'+i+';CHECK(napi_typeof(env,args['+(i+1)+'],&t'+i+'));if(t'+i+'!='+(p.kind==='num'?'napi_number':'napi_boolean')+'){napi_throw_type_error(env,NULL,"AXS graph state scalar argument");return NULL;}'+(p.kind==='num'?'double':'bool')+' a'+i+';CHECK('+(p.kind==='num'?'napi_get_value_double':'napi_get_value_bool')+'(env,args['+(i+1)+'],&a'+i+'));');
  }
  out.push('int status=0;'+(m.ret==='void'?'double':ctype(m.ret))+' value=axs_graph_checked_'+m.exportName+'(&status,h->state'+m.params.map((_,i)=>',a'+i).join('')+');if(status){AXSState*s=h->state;h->state=NULL;axs_state_destroy(s);axs_throw_status(env,status);return NULL;}'+(m.ret==='void'?'(void)value;CHECK(napi_get_undefined(env,&result));':'CHECK('+(m.ret==='num'?'napi_create_double(env,value,&result)':'napi_get_boolean(env,value!=0,&result)')+');')+'return result;}');
  registrations.push(['__axs_graph_state_call_'+m.name,fn]);
 }
 out.push('static napi_value init(napi_env env,napi_value exports){');
 registrations.forEach(([name,fn],i)=>out.push('napi_value fn'+i+';CHECK(napi_create_function(env,"'+name+'",NAPI_AUTO_LENGTH,'+fn+',NULL,&fn'+i+'));CHECK(napi_set_named_property(env,exports,"'+name+'",fn'+i+'));'));
 out.push('return exports;}','NAPI_MODULE(axs_graph_state,init)');
 return out.join('\n')+'\n';
}

export function graphStateWasmWrapper(result){
 const state=stateSpec(result),ctor=state.ctor?.params??[],ctorArgs=ctor.map((p,i)=>ctype(p.kind)+' c'+i),ctorNames=ctor.map((_,i)=>'c'+i);
 const out=[
  '#include <stddef.h>','#include <stdint.h>','#include <stdbool.h>',
  'extern void axs_graph_heap_owned_boundary(size_t expected);',
  'static AXSState *axs_bound_state=NULL;',
  'static int axs_bound_status=0;',
  '__attribute__((export_name("__axs_graph_state_status"))) int axs_graph_state_status(void){return axs_bound_status;}',
  '__attribute__((export_name("__axs_graph_state_create"))) void axs_graph_state_create_bound('+ (ctorArgs.join(',')||'void')+'){if(axs_bound_state){axs_bound_status=11;return;}axs_graph_heap_owned_boundary(0);axs_bound_status=0;axs_bound_state=axs_state_create(&axs_bound_status'+(ctorNames.length?','+ctorNames.join(','):'')+');if(axs_bound_status||!axs_bound_state){axs_state_destroy(axs_bound_state);axs_bound_state=NULL;axs_graph_heap_owned_boundary(0);return;}axs_graph_heap_owned_boundary(axs_state_live(axs_bound_state));}',
  '__attribute__((export_name("__axs_graph_state_dispose"))) void axs_graph_state_dispose_bound(void){if(!axs_bound_state){axs_bound_status=0;return;}axs_graph_heap_owned_boundary(axs_state_live(axs_bound_state));AXSState*s=axs_bound_state;axs_bound_state=NULL;axs_state_destroy(s);axs_graph_heap_owned_boundary(0);axs_bound_status=0;}',
  '__attribute__((export_name("__axs_graph_state_live"))) size_t axs_graph_state_live_bound(void){return axs_bound_state?axs_state_live(axs_bound_state):0;}'
 ];
 for(const [i,m] of state.methods.entries()){
  const params=m.params.map((p,j)=>ctype(p.kind)+' a'+j),args=m.params.map((p,j)=>p.kind==='bool'?'(a'+j+'!=0)':'a'+j);
  const retType=m.ret==='void'?'double':ctype(m.ret),retZero=m.ret==='void'?'0.0':zero(m.ret);
  out.push('__attribute__((export_name("__axs_graph_state_call_'+m.name+'"))) '+retType+' axs_graph_state_call_'+i+'('+params.join(',')+'){if(!axs_bound_state){axs_bound_status=11;return '+retZero+';}size_t before=axs_state_live(axs_bound_state);axs_graph_heap_owned_boundary(before);axs_bound_status=0;'+retType+' value=axs_graph_checked_'+m.exportName+'(&axs_bound_status,axs_bound_state'+(args.length?', '+args.join(', '):'')+');axs_graph_heap_owned_boundary(axs_state_live(axs_bound_state));if(axs_bound_status){axs_state_destroy(axs_bound_state);axs_bound_state=NULL;axs_graph_heap_owned_boundary(0);}return value;}');
 }
 return out.join('\n')+'\n';
}

function facadeSource(state,binary,target,className){
 const methods=state.methods.map(m=>({name:m.name,params:m.params.map(p=>p.kind),ret:m.ret,...(m.accessor?{accessor:true}:{})}));
 const ctor=state.ctor?.params??[];
 const def=p=>{if(!Object.hasOwn(p,'default'))return 'undefined';if(p.kind==='bool')return String(p.default);const v=Buffer.from(p.default,'hex').readDoubleBE();return Object.is(v,-0)?'-0':String(v);};

 const lines=[
  'import fs from "node:fs";',
  ...(target==='native'?['import {createRequire} from "node:module";','const require=createRequire(import.meta.url);','const raw=require("./'+binary+'");']:['const wasmModule=new WebAssembly.Module(fs.readFileSync(new URL("./'+binary+'",import.meta.url)));']),
  'const methods='+JSON.stringify(methods)+';',
  'const ctorKinds='+JSON.stringify(ctor.map(p=>p.kind))+';const ctorDefaults=['+ctor.map(def).join(',')+'];',
  'function constructorArgs(args){if(args.length>ctorKinds.length)throw new TypeError("AXS Graph state constructor arity");const values=[];for(let i=0;i<ctorKinds.length;i++){const x=args[i]===undefined?ctorDefaults[i]:args[i];if(typeof x!==(ctorKinds[i]==="num"?"number":"boolean"))throw new TypeError("AXS Graph state constructor argument");values.push(x);}return values;}',
  'function checkArgs(spec,args){if(args.length!==spec.params.length)throw new TypeError("AXS Graph state argument count mismatch");for(let i=0;i<args.length;i++)if(typeof args[i]!== (spec.params[i]==="num"?"number":"boolean"))throw new TypeError("AXS Graph state argument type mismatch");}',
  'function status(raw){const s=raw.__axs_graph_state_status?.()??0;if(s)throw new Error("AXS graph state error "+s);}',
  'export function createGraphStateClass(){',
  target==='native'?' const bridge=raw;':' const bridge=null;',
  ' return class '+className+' {',
  target==='native'?'  #handle;#disposed=false;':'  #raw;#disposed=false;',
  target==='native'?'  constructor(...args){this.#handle=bridge.__axs_graph_state_create(...constructorArgs(args));}':'  constructor(...args){const values=constructorArgs(args);this.#raw=new WebAssembly.Instance(wasmModule).exports;this.#raw.__axs_graph_state_create(...values);status(this.#raw);}',
  target==='native'?'  get live(){this.#assert();return bridge.__axs_graph_state_live(this.#handle);}':'  get live(){this.#assert();return Number(this.#raw.__axs_graph_state_live());}',
  target==='native'?'  dispose(){if(!this.#disposed){bridge.__axs_graph_state_dispose(this.#handle);this.#disposed=true;}}':'  dispose(){if(!this.#disposed){this.#raw.__axs_graph_state_dispose();status(this.#raw);this.#disposed=true;}}',
  '  #assert(){if(this.#disposed)throw new Error("AXS graph state disposed");}',
  ...methods.map((m,i)=>{
    const args=m.params.map((_,j)=>'a'+j).join(',');
    const call=target==='native'?'bridge["__axs_graph_state_call_'+m.name+'"](this.#handle'+(args?','+args:'')+')':'this.#raw["__axs_graph_state_call_'+m.name+'"](' + args + ')';
    const post=target==='wasm'?'status(this.#raw);':'';
    return '  '+(m.accessor?'get ':'')+m.name+'('+args+'){this.#assert();const spec=methods['+i+'];checkArgs(spec,arguments);const value='+call+';'+post+(m.ret==='void'?';return undefined;':'return '+(m.ret==='bool'?'!!value':'value')+';')+'}';
  }),
  ' };',
  '}',
  'export const GraphState=createGraphStateClass();',
  'export function createGraphState(...args){return new GraphState(...args);}',
  ''
 ];
 return lines.join('\n');
}

function nodeHeaders(include){
 const candidates=include?[include]:[path.resolve(path.dirname(process.execPath),'../include/node'),'/usr/include/node','/usr/local/include/node'];
 const found=candidates.find(d=>fs.existsSync(path.join(d,'node_api.h')));
 if(!found)fail('Node-API headers missing; set AXS_NODE_INCLUDE');
 return found;
}

function clang(args){
 const r=spawnSync(process.env.CLANG||'clang',args,{encoding:'utf8',timeout:120000});
 if(r.error||r.status!==0)fail(r.error?.message||r.stderr||'clang failed');
}

export function linkGraphStateNative(result,out,{opt='2',include=process.env.AXS_NODE_INCLUDE,className=result.state?.className??'GraphState'}={}){
 const state=stateSpec(result);
 if(typeof result.c!=='string'||!result.c.includes('axs_state_create'))fail('state C implementation missing');
 if(!/^[0-3]$/.test(String(opt))||!ident(className))fail('invalid native link options');
 if(!['linux','darwin'].includes(process.platform)||!['x64','arm64'].includes(process.arch))fail('native state addon currently supports 64-bit Linux/macOS');
 out=path.resolve(out);if(!out.endsWith('.node'))fail('native output must end in .node');fs.mkdirSync(path.dirname(out),{recursive:true});
 const cPath=out+'.c',wrapperPath=out+'.wrapper.c';
 fs.writeFileSync(cPath,result.c+'\n');fs.writeFileSync(wrapperPath,graphStateAddonWrapper(result,{tagSeed:out}));
 const flags=['-O'+opt,'-fno-fast-math','-ffp-contract=off','-shared','-fPIC','-DNAPI_VERSION=8','-I',nodeHeaders(include),cPath,wrapperPath,'-o',out];
 if(process.platform==='darwin')flags.push('-undefined','dynamic_lookup');else flags.push('-lm');
 clang(flags);
 fs.writeFileSync(out+'.state.json',JSON.stringify({target:'native',state},null,2)+'\n');
 fs.writeFileSync(out+'.mjs',facadeSource(state,path.basename(out),'native',className));
 return out;
}

export function linkGraphStateWasm(result,out,{opt='3',className=result.state?.className??'GraphState'}={}){
 const state=stateSpec(result);
 if(typeof result.c!=='string'||!result.c.includes('axs_state_create'))fail('state C implementation missing');
 if(!/^[0-3]$/.test(String(opt))||!ident(className))fail('invalid WASM link options');
 out=path.resolve(out);if(!out.endsWith('.wasm'))fail('WASM output must end in .wasm');fs.mkdirSync(path.dirname(out),{recursive:true});
 const cPath=out+'.c';fs.writeFileSync(cPath,result.c+'\n'+graphStateWasmWrapper(result));
 const rem=fs.readFileSync(path.join(here,'../crates/core/src/number_rem.ll'),'utf8').replace('define internal double @axs_number_rem(','define double @fmod(');
 fs.writeFileSync(out+'.rem.ll',rem);
 const flags=['--target=wasm32','-O'+opt,'-fno-fast-math','-ffp-contract=off','-ffreestanding','-nostdlib','-I',path.join(here,'wasm-graph-include')];
 clang([...flags,'-fno-builtin','-c',path.join(here,'wasm-graph-runtime.c'),'-o',out+'.runtime.o']);
 clang([...flags,'-Wl,--no-entry','-Wl,--max-memory=134217728','-Wl,-z,stack-size=1048576',cPath,out+'.rem.ll',out+'.runtime.o','-o',out]);
 const mod=new WebAssembly.Module(fs.readFileSync(out));
 if(WebAssembly.Module.imports(mod).length)fail('unexpected WASM imports');
 const exported=new Set(WebAssembly.Module.exports(mod).map(x=>x.name));
 for(const name of ['memory','__axs_graph_state_status','__axs_graph_state_create','__axs_graph_state_dispose','__axs_graph_state_live',...state.methods.map(m=>'__axs_graph_state_call_'+m.name)])if(!exported.has(name))fail('missing WASM export '+name);
 fs.writeFileSync(out+'.state.json',JSON.stringify({target:'wasm',state,memory:'one WebAssembly.Instance per JS state; explicit dispose; owned-boundary checked'},null,2)+'\n');
 fs.writeFileSync(out+'.mjs',facadeSource(state,path.basename(out),'wasm',className));
 return out;
}

export function linkGraphState(result,out,{target='native',...options}={}){
 if(target==='native')return linkGraphStateNative(result,out,options);
 if(target==='wasm')return linkGraphStateWasm(result,out,options);
 fail('unsupported graph state target');
}
