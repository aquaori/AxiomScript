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
export function emitReadOnlyGraph(hir){
 const proof=verifyReadOnlyHIR(hir),owned=hir.kind==='owned-call-graph',errors=[],defs=new Map(hir.functions.map((f,i)=>[f.name,{...f,i}]));
 const funcs=[],prototypes=[],strings=new Map();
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
    case 'clone':{const a=expr(x.value),v=tmp('clone_value(c,'+a+')');guard();return v;}
    case 'math':{const a=x.args.map(expr),v=tmp('mathv(c,'+['min','max','trunc','round','floor','ceil','abs','sqrt'].indexOf(x.mode)+','+a[0]+','+(a[1]??'undef()')+')');guard();return v;}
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
  if(owned)f.defaults.forEach((d,i)=>{if(d!==null){begin('if(v'+f.params[i]+'.tag==UNDEF)');line('v'+f.params[i]+'='+expr(d)+';');end();}});block(f.body);line('return fault(c,RO_RESULT);');lines.push('}');funcs.push(lines.join('\n'));
 }
 const exports=[...defs.values()].filter(f=>f.exported);
 const cases=exports.map((f,i)=>'case '+i+':{if(!validate(&c,data,n,'+f.params.length+'))return RO_BAD;RV v=fn'+f.i+'(&c'+f.params.map((_,j)=>',node(&c,u32(data+16+'+(4*j)+'))').join('')+');if(c.status)return c.status;if(v.tag!='+tags[f.ret]+')return RO_RESULT;*out=v.num;return 0;}').join('\n');
 const literals=[...strings].map(([s,n])=>'static const unsigned char '+n+'[]={'+([...Buffer.from(s,'utf16le')].join(',')||'0')+'};').join('\n');
 const runtime=fs.readFileSync(path.join(here,'readonly-graph-runtime.c'),'utf8');
 const common=(owned?'#define AXS_CALL_REGION 1\n':'')+runtime+(owned?'\n'+fs.readFileSync(path.join(here,'call-region-runtime.c'),'utf8'):'')+'\n'+literals+'\n'+prototypes.join('\n')+'\n'+funcs.join('\n');
 let c;
 if(owned){
  const ocases=exports.map((f,i)=>'case '+i+':{if(!validate(&c,data,n,'+f.params.length+'))return RO_BAD;c.arena=arena;c.capacity=REGION_BYTES;RV v=fn'+f.i+'(&c'+f.params.map((_,j)=>',node(&c,u32(data+16+'+(4*j)+'))').join('')+');if(c.status)return c.status;Packet p={result,0,RESULT_BYTES};if(!materialize(&c,&p,v,0))return c.status?c.status:RO_RESULT;*size=p.size;return 0;}').join('\n');
  c=common+'\nint axs_region_eval(const unsigned char*data,size_t n,uint32_t which,unsigned char*arena,unsigned char*result,uint32_t*size){RC c={0};if(!arena||!result||!size)return RO_BAD;*size=0;switch(which){\n'+ocases+'\ndefault:return RO_BAD;}}\n';
 }else c=common+'\nint axs_ro_eval(const unsigned char*data,size_t n,uint32_t which,double*out){RC c={0};if(!out)return RO_BAD;switch(which){\n'+cases+'\ndefault:return RO_BAD;}}\n';
 return {c,proof,owned,errors,exports:exports.map(f=>({name:f.name,arity:f.params.length,minArity:owned?f.defaults.filter(d=>d===null).length:f.params.length,ret:f.ret}))};
}
export function compileReadOnlyGraph(file,{entries,projectRoot=path.dirname(path.resolve(file)),projectConfig,owned=false}={}){
 const hir=extractHIR(file,{entries,projectRoot,projectConfig,readonlyGraph:owned?'owned':true});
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
function clang(args){const r=spawnSync(process.env.CLANG||'clang',args,{encoding:'utf8',timeout:120000});if(r.error||r.status!==0)fail(r.error?.message||r.stderr||'clang failed');}
export function linkReadOnlyGraph(result,out,{target='native',opt='3'}={}){
 if(!['native','wasm'].includes(target)||!/^[0-3]$/.test(String(opt)))fail('invalid link options');
 // Regenerate the C from the independently validated HIR, not untrusted
 // caller-provided C/metadata. Only the immutable snapshot crosses the ABI.
 const {c,exports,owned,errors}=emitReadOnlyGraph(result.hir);
 out=path.resolve(out);if(!out.endsWith(target==='native'?'.node':'.wasm'))fail('invalid output extension');
 fs.mkdirSync(path.dirname(out),{recursive:true});const src=out+'.c';
 fs.writeFileSync(src,c+(target==='native'?(owned?regionNative:native):(owned?regionWasm:wasm)));
 const flags=['-O'+opt,'-fno-fast-math','-ffp-contract=off'];
 if(target==='native'){
  const inc=[process.env.AXS_NODE_INCLUDE,path.resolve(path.dirname(process.execPath),'../include/node'),'/usr/include/node','/usr/local/include/node'].filter(Boolean).find(d=>fs.existsSync(path.join(d,'node_api.h')));
  if(!inc)fail('Node-API headers missing');
  clang([...flags,'-shared','-fPIC','-DNAPI_VERSION=8','-I',inc,src,'-o',out,...(process.platform==='darwin'?['-undefined','dynamic_lookup']:['-lm'])]);
 }else{
  clang([...flags,'--target=wasm32','-ffreestanding','-fno-builtin','-nostdlib','-Wl,--no-entry',(owned?'-Wl,--max-memory=83886080':'-Wl,--max-memory=33554432'),'-Wl,-z,stack-size=1048576',src,'-o',out]);
  const m=new WebAssembly.Module(fs.readFileSync(out));if(WebAssembly.Module.imports(m).length)fail('unexpected WASM imports');
 }
 const lines=[fs.readFileSync(path.join(here,'readonly-graph-abi.mjs'),'utf8')];
 if(target==='native')lines.push('import {createRequire} from "node:module";const raw=createRequire(import.meta.url)('+JSON.stringify('./'+path.basename(out))+');');
 else lines.push('import fs from "node:fs";const raw=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(new URL('+JSON.stringify('./'+path.basename(out))+',import.meta.url)))).exports;');
 if(owned){
  lines.push('const messages='+JSON.stringify(errors)+';function error(s){throw new Error(s>=1000&&s-1000<messages.length?messages[s-1000]:"AXS call region rejected input or exhausted its bound ("+s+")");}');
  lines.push('function invoke(i,ret,arity,min,args){if(args.length<min||args.length>arity)throw new TypeError("AXS call region arity");while(args.length<arity)args.push(undefined);const {bytes:b,objects}=encodeReadOnlySnapshot(args,true);'+(target==='native'?'const v=raw.run(i,b);if(typeof v==="number")error(v);':'if(b.length>raw.capacity())throw new RangeError("AXS snapshot capacity");new Uint8Array(raw.memory.buffer,raw.input(),b.length).set(b);raw.run(i,b.length);if(raw.status())error(raw.status());const v=Buffer.from(new Uint8Array(raw.memory.buffer,raw.output(),raw.size()));')+'return decodeRegionResult(v,objects);}');
 }else lines.push('function invoke(i,ret,arity,min,args){if(args.length!==arity)throw new TypeError("AXS read-only graph arity");const b=encodeReadOnlySnapshot(args);'+(target==='native'?'const v=raw.run(i,b);':'if(b.length>raw.capacity())throw new RangeError("AXS snapshot capacity");new Uint8Array(raw.memory.buffer,raw.input(),b.length).set(b);const v=raw.run(i,b.length);if(raw.status())throw new Error("AXS read-only graph rejected input or result");')+'return ret==="bool"?!!v:v;}');
 exports.forEach((f,i)=>lines.push('function __axs_readonly_export_'+i+'(...args){return invoke('+i+','+JSON.stringify(f.ret)+','+f.arity+','+f.minArity+',args);}export {__axs_readonly_export_'+i+' as '+JSON.stringify(f.name)+'};'));
 fs.writeFileSync(out+'.mjs',lines.join('\n')+'\n');fs.writeFileSync(out+'.hir.json',JSON.stringify(result.hir,null,2)+'\n');return out;
}
