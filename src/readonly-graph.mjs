// AOT lowering for independently verified immutable graph HIR.
// The JavaScript facade only marshals data; every business operation is
// emitted as C control flow, compiled for Native and zero-import WASM.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {extractHIR} from './frontend.mjs';
import {verifyReadOnlyHIR} from './readonly-graph-hir.mjs';
const here=path.dirname(fileURLToPath(import.meta.url));
const fail=m=>{throw Error('AXS read-only graph: '+m);};
const binOps=['===','!==','<','<=','>','>=','+','-','*','/'];
const tags={num:2,bool:3};
const utf8CompareRuntime=String.raw`
static uint16_t u16le_at(const unsigned char*p,uint32_t i){return (uint16_t)p[2u*i]|(uint16_t)p[2u*i+1u]<<8;}
static int ascii_string(RV s){if(s.tag!=STR)return 0;for(uint32_t i=0;i<s.len;i++)if(u16le_at(s.text,i)>0x7fu)return 0;return 1;}
static uint32_t utf8_count(RV s){
 uint32_t n=0;
 for(uint32_t i=0;i<s.len;i++){uint32_t cp=u16le_at(s.text,i);
  if(cp>=0xd800u&&cp<=0xdbffu&&i+1u<s.len){uint32_t lo=u16le_at(s.text,i+1u);if(lo>=0xdc00u&&lo<=0xdfffu){cp=0x10000u+((cp-0xd800u)<<10)+(lo-0xdc00u);i++;}else cp=0xfffdu;}
  else if(cp>=0xd800u&&cp<=0xdfffu)cp=0xfffdu;
  n+=cp<=0x7fu?1u:cp<=0x7ffu?2u:cp<=0xffffu?3u:4u;
 }
 return n;
}
typedef struct {RV s;uint32_t unit,at,count;unsigned char bytes[4];} U8I;
static int utf8_next(U8I*i,unsigned char*out){
 if(i->at<i->count){*out=i->bytes[i->at++];return 1;}
 if(i->unit>=i->s.len)return 0;
 uint32_t cp=u16le_at(i->s.text,i->unit++);
 if(cp>=0xd800u&&cp<=0xdbffu&&i->unit<i->s.len){uint32_t lo=u16le_at(i->s.text,i->unit);if(lo>=0xdc00u&&lo<=0xdfffu){i->unit++;cp=0x10000u+((cp-0xd800u)<<10)+(lo-0xdc00u);}else cp=0xfffdu;}
 else if(cp>=0xd800u&&cp<=0xdfffu)cp=0xfffdu;
 i->at=0;
 if(cp<=0x7fu){i->bytes[0]=(unsigned char)cp;i->count=1;}
 else if(cp<=0x7ffu){i->bytes[0]=(unsigned char)(0xc0u|(cp>>6));i->bytes[1]=(unsigned char)(0x80u|(cp&63u));i->count=2;}
 else if(cp<=0xffffu){i->bytes[0]=(unsigned char)(0xe0u|(cp>>12));i->bytes[1]=(unsigned char)(0x80u|((cp>>6)&63u));i->bytes[2]=(unsigned char)(0x80u|(cp&63u));i->count=3;}
 else{i->bytes[0]=(unsigned char)(0xf0u|(cp>>18));i->bytes[1]=(unsigned char)(0x80u|((cp>>12)&63u));i->bytes[2]=(unsigned char)(0x80u|((cp>>6)&63u));i->bytes[3]=(unsigned char)(0x80u|(cp&63u));i->count=4;}
 *out=i->bytes[i->at++];return 1;
}
static RV utf8_compare(RC*c,RV a,RV b){
 if(a.tag!=STR||b.tag!=STR)return fault(c,RO_TYPE);
 if(a.len==b.len&&bytes_equal(a.text,b.text,2u*a.len))return number(0);
 if(ascii_string(a)&&ascii_string(b)){
  uint32_t n=a.len<b.len?a.len:b.len;
  for(uint32_t i=0;i<n;i++){uint16_t x=u16le_at(a.text,i),y=u16le_at(b.text,i);if(x!=y)return number(x<y?-1:1);}
  return number(a.len<b.len?-1:1);
 }
 U8I x={.s=a},y={.s=b};unsigned char xb=0,yb=0;
 for(;;){int hx=utf8_next(&x,&xb),hy=utf8_next(&y,&yb);if(!hx||!hy)break;if(xb!=yb)return number((double)((int)xb-(int)yb));}
 return number((double)utf8_count(a)-(double)utf8_count(b));
}
`;
const arrayCopyRuntime=String.raw`
static RV array_copy(RC*c,RV a){
 if(c->status)return undef();
 if(a.tag!=ARR)return fault(c,RO_TYPE);
 uint32_t n=array_length(c,a);if(c->status)return undef();
 RV out=allocate_node(c,ARR);if(c->status)return undef();
 for(uint32_t i=0;i<n;i++){RV v=array_at(c,a,i);if(c->status||!append(c,out,undef(),v))return undef();}
 return out;
}
`;
export function emitReadOnlyGraph(hir){
 const proof=verifyReadOnlyHIR(hir),owned=hir.kind==='owned-call-graph'||hir.kind==='owned-call-graph-inout',inout=hir.kind==='owned-call-graph-inout',errors=[],defs=new Map(hir.functions.map((f,i)=>[f.name,{...f,i}]));
 const funcs=[],prototypes=[],strings=new Map(),hasHost=owned&&hir.functions.some(f=>f.defaults.some(d=>d?.op==='default_closure'));
 function bytes(s){if(!strings.has(s))strings.set(s,'lit'+strings.size);return strings.get(s);}
 for(const f of defs.values()){
  const args=['RC*c',...f.params.map(i=>'RV v'+i)].join(',');
  prototypes.push('static RV fn'+f.i+'('+args+');');
  let temp=0,indent=1;const callbackReturns=[];const lines=['static RV fn'+f.i+'('+args+'){'];
  const line=s=>lines.push(' '.repeat(indent)+s),begin=s=>{line(s+'{');indent++;},end=()=>{indent--;line('}');};
  const tmp=s=>{const t='t'+temp++;line('RV '+t+'='+s+';');return t;};
  const guard=()=>line('if(c->status)return undef();');
  function expr(x){
   switch(x.op){
    case 'array':case 'record':{
     const v=tmp('allocate_node(c,'+(x.op==='array'?'ARR':'OBJ')+')');guard();
     for(const p of x.op==='array'?x.items.map(value=>({value})):x.fields){
      if(p.spread){const a=expr(p.spread);line('if(!record_spread(c,'+v+','+a+'))return undef();');continue;}
      const a=expr(p.value),k=p.key===undefined?'undef()':'string('+bytes(p.key)+','+p.key.length+'u)';
      line('if(!'+(x.op==='record'?'record_write':'append')+'(c,'+v+','+k+','+a+'))return undef();');
     }return v;
    }
    case 'new_map':case 'new_set':{
     const a=x.items.length?expr(x.items[0]):'undef()',v=tmp('collection(c,'+(x.op==='new_map'?'MAP':'SET')+','+a+','+x.items.length+')');guard();return v;
    }
    case 'lookup':{const a=expr(x.object),b=expr(x.key),v=tmp('lookup(c,'+a+','+b+','+Number(x.mode==='has')+')');guard();return v;}
    case 'minmax':{const a=expr(x.value),v=tmp('minmax(c,'+a+','+Number(x.mode==='max')+')');guard();return v;}
    case 'utf8_compare':{const a=expr(x.left),b=expr(x.right),v=tmp('utf8_compare(c,'+a+','+b+')');guard();return v;}
    case 'clone':{const a=expr(x.value),v=tmp('clone_value(c,'+a+')');guard();return v;}
    case 'array_copy':{const a=expr(x.value),v=tmp('array_copy(c,'+a+')');guard();return v;}
    case 'template':{
     let v=tmp('string('+bytes(x.head)+','+x.head.length+'u)');
     for(const span of x.spans){const a=expr(span.value),next=tmp('template_append(c,'+v+','+a+','+Number(span.mode==='safe_int')+','+bytes(span.tail)+','+span.tail.length+'u)');guard();v=next;}
     return v;
    }
    case 'host_inline':case 'inline':{
     const a=x.args.map(expr),v=tmp('undef()'),label='inline_done'+temp++;
     if(x.op==='host_inline'){
      const d=f.defaults[x.slot],keys=d.fields.map(bytes),lens=d.fields.map(k=>k.length+'u');
      begin('if(v'+x.id+'.tag==BOOL)');
      line(v+'=invoke_host(c,'+x.slot+','+a.length+', (RV[]){'+(a.join(',')||'undef()')+'},'+keys.length+', (const unsigned char*[]){'+keys.join(',')+'}, (const uint32_t[]){'+lens.join(',')+'});');guard();end();begin('else');
     }
     begin('');x.params.forEach((id,i)=>line('RV v'+id+'='+a[i]+';'));
     callbackReturns.push({result:v,label});block(x.body);callbackReturns.pop();
     line('return fault(c,RO_RESULT);');line(label+':;');end();if(x.op==='host_inline')end();return v;
    }
    case 'square':{const a=expr(x.value),v=tmp('binary(c,8,'+a+','+a+')');guard();return v;}
    case 'math':{const a=x.args.map(expr),v=tmp('mathv(c,'+['min','max','trunc','round','floor','ceil','abs','sqrt','hypot'].indexOf(x.mode)+','+a[0]+','+(a[1]??'undef()')+')');guard();return v;}
    case 'sort_array':{
     const a=expr(x.array),n='sortn'+temp++,i='sorti'+temp++,j='sortj'+temp++,r='sortrow'+temp++;
     // A sort can only mutate an allocated array, never an imported array.
     line('RN*'+r+'=owned_node(c,'+a+');if(!'+r+'||'+r+'->tag!=ARR)return fault(c,RO_TYPE);');
     line('uint32_t '+n+'='+r+'->len;');
     begin('for(uint32_t '+i+'=1;'+i+'<'+n+';'+i+'++)');
     line('RV saved='+r+'->values['+i+'];uint32_t '+j+'='+i+';');
     begin('while('+j+'>0)');line('RV v'+x.left+'='+r+'->values['+j+'-1],v'+x.right+'=saved;');
     const cmp=expr(x.value);line('if('+cmp+'.tag!=NUM||'+cmp+'.num!='+cmp+'.num)return fault(c,RO_TYPE);if(!('+cmp+'.num>0))break;');
     line(r+'->values['+j+']='+r+'->values['+j+'-1];--'+j+';');end();line(r+'->values['+j+']=saved;');end();return a;
    }
    case 'map_array':case 'filter_array':{
     const a=expr(x.array),v=tmp('allocate_node(c,ARR)'),i='i'+temp++,len='n'+temp++,result='cb'+temp++,label='done'+temp++;
     line('uint32_t '+len+'=array_length(c,'+a+');');guard();
     begin('for(uint32_t '+i+'=0;'+i+'<'+len+';'+i+'++)');
     line('RV v'+x.param+'=array_at(c,'+a+','+i+'),'+result+'=undef();');guard();
     callbackReturns.push({result,label});block(x.body);callbackReturns.pop();
     line('return fault(c,RO_RESULT);');line(label+':;');line((x.op==='filter_array'?'if(truth('+result+'))':'')+'if(!append(c,'+v+',undef(),'+(x.op==='filter_array'?'array_at(c,'+a+','+i+')':result)+'))return undef();');end();return v;
    }
    case 'num':return tmp('number(dbits(UINT64_C(0x'+x.bits+')))');
    case 'bool':return tmp('boolean('+Number(x.value)+')');
    case 'str':return tmp('string('+bytes(x.value)+','+x.value.length+'u)');
    case 'null':return tmp('nil()');case 'undef':return tmp('undef()');
    case 'var':return tmp('v'+x.id);
    case 'get':{const a=expr(x.object),v=tmp('get(c,'+a+','+bytes(x.field)+','+x.field.length+'u,'+Number(x.optional)+')');guard();return v;}
    case 'index':{const a=expr(x.object),b=expr(x.index),v=tmp('indexv(c,'+a+','+b+')');guard();return v;}
    case 'unary':{const a=expr(x.value),v=tmp('unary(c,'+['!','-','+'].indexOf(x.operator)+','+a+')');guard();return v;}
    case 'bin':{
     const a=expr(x.left);
     if(['&&','||','??'].includes(x.operator)){
      const v=tmp(a);begin('if('+ (x.operator==='&&'?'truth('+a+')':x.operator==='||'?'!truth('+a+')':'nullish('+a+')')+')');
      const b=expr(x.right);line(v+'='+b+';');end();return v;
     }
     const b=expr(x.right),v=tmp('binary(c,'+binOps.indexOf(x.operator)+','+a+','+b+')');guard();return v;
    }
    case 'select':{const a=expr(x.condition),v=tmp('undef()');begin('if(truth('+a+'))');line(v+'='+expr(x.yes)+';');end();begin('else');line(v+'='+expr(x.no)+';');end();return v;}
    case 'call':{const a=x.args.map(expr),d=defs.get(x.name);while(a.length<d.params.length)a.push('undef()');const v=tmp('fn'+d.i+'(c'+(a.length?','+a.join(','):'')+')');guard();if(d.ret!=='value')line('if('+v+'.tag!='+tags[d.ret]+')return fault(c,RO_RESULT);');return v;}
    default:fail('internal expression lowering');
   }
  }
  function block(xs){for(const x of xs)switch(x.op){
   case 'let':line('RV v'+x.id+'='+expr(x.value)+';');break;
   case 'set':line('v'+x.id+'='+expr(x.value)+';');break;
   case 'return':{const v=expr(x.value),cb=callbackReturns.at(-1);if(cb){line(cb.result+'='+v+';goto '+cb.label+';');break;}if(f.ret!=='value')line('if('+v+'.tag!='+tags[f.ret]+')return fault(c,RO_RESULT);');line('return '+v+';');break;}
   case 'record_set':{const a=expr(x.object),v=expr(x.value);line('if(!record_write(c,'+a+',string('+bytes(x.key)+','+x.key.length+'u),'+v+'))return undef();');break;}
   case 'mut':{const a=x.args.map(expr),mode=['push','set','add','delete'].indexOf(x.mode);line('if(!mutate(c,v'+x.id+','+mode+','+a[0]+','+(a[1]??'undef()')+'))return undef();');break;}
   case 'forof':{const a=expr(x.array),i='i'+temp++;line('(void)array_length(c,'+a+');');guard();begin('for(uint32_t '+i+'=0;'+i+'<array_length(c,'+a+');'+i+'++)');line('RV v'+x.param+'=array_at(c,'+a+','+i+');');guard();block(x.body);end();guard();break;}
   case 'throw':{let i=errors.indexOf(x.message);if(i<0){i=errors.length;errors.push(x.message);}line('return fault(c,'+(1000+i)+');');break;}
   case 'block':begin('');block(x.body);end();break;
   case 'if':{const c=expr(x.condition);begin('if(truth('+c+'))');block(x.yes);end();if(x.no.length){begin('else');block(x.no);end();}break;}
   case 'while':begin('for(;;)');{const c=expr(x.condition);line('if(!truth('+c+'))break;');block(x.body);}end();break;
   case 'switch':{const v=expr(x.value);for(const c of x.cases){const t=expr(c.test);begin('if(equal('+v+','+t+'))');block(c.body);end();}break;}
   default:fail('internal statement lowering');
  }}
  if(owned)f.defaults.forEach((d,i)=>{if(d?.op==='default_closure'){line('if(v'+f.params[i]+'.tag!=UNDEF&&(v'+f.params[i]+'.tag!=BOOL||!v'+f.params[i]+'.num))return fault(c,RO_TYPE);');}else if(d!==null){begin('if(v'+f.params[i]+'.tag==UNDEF)');line('v'+f.params[i]+'='+expr(d)+';');end();}});block(f.body);line('return fault(c,RO_RESULT);');lines.push('}');funcs.push(lines.join('\n'));
 }
 function hasRecordSet(x){if(!x||typeof x!=='object')return false;if(x.op==='record_set')return true;return Object.values(x).some(v=>Array.isArray(v)?v.some(hasRecordSet):hasRecordSet(v));}
 function callsOf(x,out=new Set()){if(!x||typeof x!=='object')return out;if(x.op==='call')out.add(x.name);for(const v of Object.values(x))if(Array.isArray(v))v.forEach(y=>callsOf(y,out));else if(v&&typeof v==='object')callsOf(v,out);return out;}
 const mutating=new Map();
 function mutates(name,seen=new Set()){if(mutating.has(name))return mutating.get(name);if(seen.has(name))return false;seen.add(name);const f=defs.get(name);let yes=hasRecordSet(f.body);if(!yes)for(const to of callsOf(f.body))if(mutates(to,seen)){yes=true;break;}mutating.set(name,yes);return yes;}
 const exports=[...defs.values()].filter(f=>f.exported).map(f=>({...f,inout:mutates(f.name)}));
 const cases=exports.map((f,i)=>'case '+i+':{if(!validate(&c,data,n,'+f.params.length+'))return RO_BAD;RV v=fn'+f.i+'(&c'+f.params.map((_,j)=>',node(&c,u32(data+16+'+(4*j)+'))').join('')+');if(c.status)return c.status;if(v.tag!='+tags[f.ret]+')return RO_RESULT;*out=v.num;return 0;}').join('\n');
 const literals=[...strings].map(([s,n])=>'static const unsigned char '+n+'[]={'+([...Buffer.from(s,'utf16le')].join(',')||'0')+'};').join('\n');
 const runtime=fs.readFileSync(path.join(here,'readonly-graph-runtime.c'),'utf8');
 const common=(hasHost?'#define AXS_REGION_HOST 1\n':'')+(owned?'#define AXS_CALL_REGION 1\n':'')+(inout?'#define AXS_CALL_REGION_INOUT 1\n':'')+runtime+'\n'+utf8CompareRuntime+(owned?'\n'+fs.readFileSync(path.join(here,'call-region-runtime.c'),'utf8')+'\n'+arrayCopyRuntime:'')+'\n'+literals+'\n'+prototypes.join('\n')+'\n'+funcs.join('\n');
 let c;
 if(owned){
  const ocases=exports.map((f,i)=>'case '+i+':{if(!validate(&c,data,n,'+f.params.length+'))return RO_BAD;c.arena=arena;c.capacity=REGION_BYTES;'+(hasHost?'c.host=host;':'')+'RV v=fn'+f.i+'(&c'+f.params.map((_,j)=>',node(&c,u32(data+16+'+(4*j)+'))').join('')+');if(c.status)return c.status;Packet p={result,0,RESULT_BYTES};if(!materialize(&c,&p,v,0)||!materialize_mutations(&c,&p))return c.status?c.status:RO_RESULT;*size=p.size;return 0;}').join('\n');
  c=common+'\nint axs_region_eval(const unsigned char*data,size_t n,uint32_t which,unsigned char*arena,unsigned char*result,uint32_t*size'+(hasHost?',void*host':'')+'){RC c={0};if(!arena||!result||!size)return RO_BAD;*size=0;switch(which){\n'+ocases+'\ndefault:return RO_BAD;}}\n';
 }else c=common+'\nint axs_ro_eval(const unsigned char*data,size_t n,uint32_t which,double*out){RC c={0};if(!out)return RO_BAD;switch(which){\n'+cases+'\ndefault:return RO_BAD;}}\n';
 return {c,proof,owned,hasHost,errors,exports:exports.map(f=>({name:f.name,arity:f.params.length,minArity:owned?f.defaults.filter(d=>d===null).length:f.params.length,ret:f.ret,...(inout&&f.inout?{inout:true}:{}),...(hasHost?{callbacks:f.defaults.map(d=>d?.op==='default_closure'?{arity:d.arity,fields:d.fields}:null)}:{})}))};
}
export function compileReadOnlyGraph(file,{entries,projectRoot=path.dirname(path.resolve(file)),projectConfig,owned=false,inoutRecords=false}={}){
 const hir=extractHIR(file,{entries,projectRoot,projectConfig,readonlyGraph:owned?(inoutRecords?'owned-inout':'owned'):true});
 return {hir,...emitReadOnlyGraph(hir)};
}
const native=String.raw`
#include <node_api.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>
#define CK(x) do {if((x)!=napi_ok){napi_throw_error(env,NULL,"AXS read-only graph NAPI");return NULL;}}while(0)
static napi_value wrap(napi_env env,napi_callback_info info){
 size_t argc=3; napi_value a[3],out;double selector=0,v=0;void *p=NULL;size_t n=0;
 CK(napi_get_cb_info(env,info,&argc,a,NULL,NULL));if(argc!=2){napi_throw_type_error(env,NULL,"AXS read-only graph arity");return NULL;}
 CK(napi_get_value_double(env,a[0],&selector));if(!(selector>=0&&selector<=4294967295.0)||(double)(uint32_t)selector!=selector){napi_throw_type_error(env,NULL,"AXS read-only graph selector");return NULL;}
 bool ok=false;CK(napi_is_buffer(env,a[1],&ok));if(!ok){napi_throw_type_error(env,NULL,"AXS read-only graph snapshot");return NULL;}CK(napi_get_buffer_info(env,a[1],&p,&n));
 if(n>RO_MAX_BYTES||n<16){napi_throw_range_error(env,NULL,"AXS read-only graph snapshot length");return NULL;}
 unsigned char *copy=malloc(n);if(!copy){napi_throw_error(env,NULL,"AXS snapshot allocation");return NULL;}memcpy(copy,p,n);
 int status=axs_ro_eval(copy,n,(uint32_t)selector,&v);free(copy);if(status){napi_throw_error(env,NULL,"AXS read-only graph rejected input or result");return NULL;}
 CK(napi_create_double(env,v,&out));return out;
}
static napi_value init(napi_env env,napi_value exports){napi_value f;CK(napi_create_function(env,"run",NAPI_AUTO_LENGTH,wrap,NULL,&f));CK(napi_set_named_property(env,exports,"run",f));return exports;}
NAPI_MODULE(axs_readonly,init)
`;
const wasm=String.raw`
static unsigned char snapshot[RO_MAX_BYTES];
static int status;
__attribute__((export_name("input"))) uint32_t input(void){return (uint32_t)(uintptr_t)snapshot;}
__attribute__((export_name("capacity"))) uint32_t capacity(void){return RO_MAX_BYTES;}
__attribute__((export_name("status"))) int get_status(void){return status;}
__attribute__((export_name("run"))) double run(uint32_t which,uint32_t n){double v=0;status=axs_ro_eval(snapshot,n,which,&v);return v;}
`;
const regionNative=native.replace('double selector=0,v=0','double selector=0').replace(
 'int status=axs_ro_eval(copy,n,(uint32_t)selector,&v);free(copy);if(status){napi_throw_error(env,NULL,"AXS read-only graph rejected input or result");return NULL;}\n CK(napi_create_double(env,v,&out));return out;',
 'unsigned char *arena=malloc(REGION_BYTES),*result=malloc(RESULT_BYTES);if(!arena||!result){free(copy);free(arena);free(result);napi_throw_error(env,NULL,"AXS call region allocation");return NULL;}uint32_t size=0;int status=axs_region_eval(copy,n,(uint32_t)selector,arena,result,&size);free(copy);free(arena);if(status){free(result);CK(napi_create_int32(env,status,&out));return out;}napi_status ns=napi_create_buffer_copy(env,size,result,NULL,&out);free(result);CK(ns);return out;');
const regionWasm=String.raw`
static unsigned char snapshot[RO_MAX_BYTES],result[RESULT_BYTES];
static _Alignas(16) unsigned char arena[REGION_BYTES];
static int status;static uint32_t size;
__attribute__((export_name("input"))) uint32_t input(void){return (uint32_t)(uintptr_t)snapshot;}
__attribute__((export_name("capacity"))) uint32_t capacity(void){return RO_MAX_BYTES;}
__attribute__((export_name("status"))) int get_status(void){return status;}
__attribute__((export_name("output"))) uint32_t output(void){return (uint32_t)(uintptr_t)result;}
__attribute__((export_name("size"))) uint32_t output_size(void){return size;}
__attribute__((export_name("run"))) void run(uint32_t which,uint32_t n){status=axs_region_eval(snapshot,n,which,arena,result,&size);}
`;
// Host transports preserve the synchronous callback boundary and never
// run source business logic. Result records are copied into the call region.
const regionNativeHost=regionNative.replace('size_t argc=3; napi_value a[3],out;', 'size_t argc=4; napi_value a[4],out;').replace('if(argc!=2)', 'if(argc!=3)').replace('uint32_t size=0;int status=axs_region_eval(copy,n,(uint32_t)selector,arena,result,&size);','uint32_t size=0;HostCtx host={env,a[2]};int status=axs_region_eval(copy,n,(uint32_t)selector,arena,result,&size,&host);').replace('free(result);CK(napi_create_int32(env,status,&out));','free(result);bool pending=false;napi_is_exception_pending(env,&pending);if(pending)return NULL;CK(napi_create_int32(env,status,&out));').replace('#define CK(x)',`typedef struct {napi_env env;napi_value dispatch;} HostCtx;
static int axs_region_host_invoke(void*raw,uint32_t slot,uint32_t n,const double*args,uint32_t fields,double*out){
 HostCtx*h=(HostCtx*)raw;if(!h||n>4||fields>16)return 0;
 napi_value a[5],recv,res;bool arr=false;uint32_t len=0;
 if(napi_create_uint32(h->env,slot,&a[0])!=napi_ok||napi_get_undefined(h->env,&recv)!=napi_ok)return 0;
 for(uint32_t i=0;i<n;i++)if(napi_create_double(h->env,args[i],&a[i+1])!=napi_ok)return 0;
 if(napi_call_function(h->env,recv,h->dispatch,n+1,a,&res)!=napi_ok||napi_is_array(h->env,res,&arr)!=napi_ok||!arr||napi_get_array_length(h->env,res,&len)!=napi_ok||len!=fields)return 0;
 for(uint32_t i=0;i<fields;i++){napi_value x;if(napi_get_element(h->env,res,i,&x)!=napi_ok||napi_get_value_double(h->env,x,&out[i])!=napi_ok)return 0;}return 1;
}
#define CK(x)`);
const regionWasmHost=`__attribute__((import_module("env"),import_name("axs_region_host_call"))) int host_call(uint32_t,uint32_t,double,double,double,double);
__attribute__((import_module("env"),import_name("axs_region_host_get"))) double host_get(uint32_t);
static int axs_region_host_invoke(void*unused,uint32_t slot,uint32_t n,const double*a,uint32_t fields,double*out){
 (void)unused;if(!host_call(slot,n,a[0],a[1],a[2],a[3]))return 0;
 for(uint32_t i=0;i<fields;i++)out[i]=host_get(i);return 1;
}
`+regionWasm.replace('static int status;static uint32_t size;','static int status,busy;static uint32_t size;').replace('status=axs_region_eval(snapshot,n,which,arena,result,&size);','if(busy){status=RO_ACCESS;return;}busy=1;status=axs_region_eval(snapshot,n,which,arena,result,&size,NULL);busy=0;');
function clang(args){const r=spawnSync(process.env.CLANG||'clang',args,{encoding:'utf8',timeout:120000});if(r.error||r.status!==0)fail(r.error?.message||r.stderr||'clang failed');}
export function linkReadOnlyGraph(result,out,{target='native',opt='3'}={}){
 if(!['native','wasm'].includes(target)||!/^[0-3]$/.test(String(opt)))fail('invalid link options');
 // Regenerate the C from the independently validated HIR, not untrusted
 // caller-provided C/metadata. Only the immutable snapshot crosses the ABI.
 const {c,exports,owned,hasHost,errors}=emitReadOnlyGraph(result.hir);
 out=path.resolve(out);if(!out.endsWith(target==='native'?'.node':'.wasm'))fail('invalid output extension');
 fs.mkdirSync(path.dirname(out),{recursive:true});const src=out+'.c';
 fs.writeFileSync(src,c+(target==='native'?(owned?(hasHost?regionNativeHost:regionNative):native):(owned?(hasHost?regionWasmHost:regionWasm):wasm)));
 const flags=['-O'+opt,'-fno-fast-math','-ffp-contract=off'];
 if(target==='native'){
  const inc=[process.env.AXS_NODE_INCLUDE,path.resolve(path.dirname(process.execPath),'../include/node'),'/usr/include/node','/usr/local/include/node'].filter(Boolean).find(d=>fs.existsSync(path.join(d,'node_api.h')));
  if(!inc)fail('Node-API headers missing');
  clang([...flags,'-shared','-fPIC','-DNAPI_VERSION=8','-I',inc,src,'-o',out,...(process.platform==='darwin'?['-undefined','dynamic_lookup']:['-lm'])]);
 }else{
  clang([...flags,'--target=wasm32','-ffreestanding','-fno-builtin','-nostdlib','-Wl,--no-entry',(owned?'-Wl,--max-memory=83886080':'-Wl,--max-memory=33554432'),'-Wl,-z,stack-size=1048576',src,'-o',out]);
  const m=new WebAssembly.Module(fs.readFileSync(out));const imports=WebAssembly.Module.imports(m);if(imports.some(x=>!hasHost||x.module!=='env'||x.kind!=='function'||!['axs_region_host_call','axs_region_host_get'].includes(x.name))||hasHost&&imports.length!==2)fail('unexpected WASM imports');
 }
 const lines=[fs.readFileSync(path.join(here,'readonly-graph-abi.mjs'),'utf8')];
 if(target==='native')lines.push('import {createRequire} from "node:module";const raw=createRequire(import.meta.url)('+JSON.stringify('./'+path.basename(out))+');');
 else if(hasHost)lines.push('import fs from "node:fs";let current=null,hostValues=null;const module=new WebAssembly.Module(fs.readFileSync(new URL('+JSON.stringify('./'+path.basename(out))+',import.meta.url)));function instantiate(){return new WebAssembly.Instance(module,{env:{axs_region_host_call(slot,n,...a){if(!current)throw Error("AXS inactive host scope");hostValues=current(slot,...a.slice(0,n));return 1;},axs_region_host_get(i){if(!hostValues||i>=hostValues.length)throw Error("AXS host result range");return hostValues[i];}}}).exports;}let raw=instantiate();');
 else lines.push('import fs from "node:fs";const raw=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(new URL('+JSON.stringify('./'+path.basename(out))+',import.meta.url)))).exports;');
 if(owned){
  lines.push('const messages='+JSON.stringify(errors)+';function error(s){throw new Error(s>=1000&&s-1000<messages.length?messages[s-1000]:"AXS call region rejected input or exhausted its bound ("+s+")");}');
  if(hasHost){
   lines.push('const callbackSchemas='+JSON.stringify(exports.map(f=>f.callbacks))+';let busy=false;function invoke(i,ret,arity,min,inout,args){if(busy)throw Error("AXS reentrant call region");if(args.length<min||args.length>arity)throw new TypeError("AXS call region arity");while(args.length<arity)args.push(undefined);const schema=callbackSchemas[i],callbacks=args.slice();for(let j=0;j<schema.length;j++)if(schema[j]){if(args[j]!==undefined&&typeof args[j]!=="function")throw TypeError("AXS host callback");args[j]=args[j]===undefined?undefined:true;}const snapshot=encodeReadOnlySnapshot(args,true,inout),b=snapshot.bytes,objects=snapshot.objects,hostRecords=[];function dispatch(slot,...a){const d=schema[slot],fn=callbacks[slot];if(!d||typeof fn!=="function"||a.length!==d.arity||a.some(x=>typeof x!=="number"))throw TypeError("AXS host callback signature");const v=fn(...a);if(v===null||typeof v!=="object"||utilTypes.isProxy(v))throw TypeError("AXS host record");const read=(obj,k)=>{const x=Object.getOwnPropertyDescriptor(obj,k);if(!x||!Object.hasOwn(x,"value")||typeof x.value!=="number")throw TypeError("AXS host record field");return x.value;};for(const old of hostRecords){if(old.object===v||old.keys.some((k,j)=>!Object.is(read(old.object,k),old.values[j])))throw Error("AXS host record identity or mutation unsupported");}const values=d.fields.map(k=>read(v,k));hostRecords.push({object:v,keys:d.fields,values});const now=encodeReadOnlySnapshot(args,true);if(!b.equals(now.bytes)||now.objects.length!==objects.length||now.objects.some((x,j)=>x!==objects[j]))throw Error("AXS host callback mutated borrowed input");return values;}busy=true;try{'+(target==='native'?'const v=raw.run(i,b,dispatch);if(typeof v==="number")error(v);':'current=dispatch;if(b.length>raw.capacity())throw new RangeError("AXS snapshot capacity");new Uint8Array(raw.memory.buffer,raw.input(),b.length).set(b);raw.run(i,b.length);if(raw.status())error(raw.status());const v=Buffer.from(new Uint8Array(raw.memory.buffer,raw.output(),raw.size()));')+'return decodeRegionResult(v,objects,inout);}'+(target==='wasm'?'catch(e){raw=instantiate();throw e;}':'')+'finally{busy=false;'+(target==='wasm'?'current=null;hostValues=null;':'')+'}}');
  }else lines.push('function invoke(i,ret,arity,min,inout,args){if(args.length<min||args.length>arity)throw new TypeError("AXS call region arity");while(args.length<arity)args.push(undefined);const {bytes:b,objects}=encodeReadOnlySnapshot(args,true,inout);'+(target==='native'?'const v=raw.run(i,b);if(typeof v==="number")error(v);':'if(b.length>raw.capacity())throw new RangeError("AXS snapshot capacity");new Uint8Array(raw.memory.buffer,raw.input(),b.length).set(b);raw.run(i,b.length);if(raw.status())error(raw.status());const v=Buffer.from(new Uint8Array(raw.memory.buffer,raw.output(),raw.size()));')+'return decodeRegionResult(v,objects,inout);}');
 }else lines.push('function invoke(i,ret,arity,min,inout,args){if(inout||args.length!==arity)throw new TypeError("AXS read-only graph arity");const b=encodeReadOnlySnapshot(args);'+(target==='native'?'const v=raw.run(i,b);':'if(b.length>raw.capacity())throw new RangeError("AXS snapshot capacity");new Uint8Array(raw.memory.buffer,raw.input(),b.length).set(b);const v=raw.run(i,b.length);if(raw.status())throw new Error("AXS read-only graph rejected input or result");')+'return ret==="bool"?!!v:v;}');
 exports.forEach((f,i)=>lines.push('function __axs_readonly_export_'+i+'(...args){return invoke('+i+','+JSON.stringify(f.ret)+','+f.arity+','+f.minArity+','+JSON.stringify(!!f.inout)+',args);}export {__axs_readonly_export_'+i+' as '+JSON.stringify(f.name)+'};'));
 fs.writeFileSync(out+'.mjs',lines.join('\n')+'\n');fs.writeFileSync(out+'.hir.json',JSON.stringify(result.hir,null,2)+'\n');return out;
}
