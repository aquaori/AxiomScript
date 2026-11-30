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
 const proof=verifyReadOnlyHIR(hir),defs=new Map(hir.functions.map((f,i)=>[f.name,{...f,i}]));
 const funcs=[],prototypes=[],strings=new Map();
 function bytes(s){if(!strings.has(s))strings.set(s,'lit'+strings.size);return strings.get(s);}
 for(const f of defs.values()){
  const args=['RC*c',...f.params.map(i=>'RV v'+i)].join(',');
  prototypes.push('static RV fn'+f.i+'('+args+');');
  let temp=0,indent=1;const lines=['static RV fn'+f.i+'('+args+'){'];
  const line=s=>lines.push(' '.repeat(indent)+s),begin=s=>{line(s+'{');indent++;},end=()=>{indent--;line('}');};
  const tmp=s=>{const t='t'+temp++;line('RV '+t+'='+s+';');return t;};
  const guard=()=>line('if(c->status)return undef();');
  function expr(x){
   switch(x.op){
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
    case 'call':{const a=x.args.map(expr),d=defs.get(x.name),v=tmp('fn'+d.i+'(c'+(a.length?','+a.join(','):'')+')');guard();line('if('+v+'.tag!='+tags[d.ret]+')return fault(c,RO_RESULT);');return v;}
    default:fail('internal expression lowering');
   }
  }
  function block(xs){for(const x of xs)switch(x.op){
   case 'let':line('RV v'+x.id+'='+expr(x.value)+';');break;
   case 'set':line('v'+x.id+'='+expr(x.value)+';');break;
   case 'return':{const v=expr(x.value);line('if('+v+'.tag!='+tags[f.ret]+')return fault(c,RO_RESULT);');line('return '+v+';');break;}
   case 'block':begin('');block(x.body);end();break;
   case 'if':{const c=expr(x.condition);begin('if(truth('+c+'))');block(x.yes);end();if(x.no.length){begin('else');block(x.no);end();}break;}
   case 'while':begin('for(;;)');{const c=expr(x.condition);line('if(!truth('+c+'))break;');block(x.body);}end();break;
   case 'switch':{const v=expr(x.value);for(const c of x.cases){const t=expr(c.test);begin('if(equal('+v+','+t+'))');block(c.body);end();}break;}
   default:fail('internal statement lowering');
  }}
  block(f.body);line('return fault(c,RO_RESULT);');lines.push('}');funcs.push(lines.join('\n'));
 }
 const exports=[...defs.values()].filter(f=>f.exported);
 const cases=exports.map((f,i)=>'case '+i+':{if(!validate(&c,data,n,'+f.params.length+'))return RO_BAD;RV v=fn'+f.i+'(&c'+f.params.map((_,j)=>',node(&c,u32(data+16+'+(4*j)+'))').join('')+');if(c.status)return c.status;if(v.tag!='+tags[f.ret]+')return RO_RESULT;*out=v.num;return 0;}').join('\n');
 const literals=[...strings].map(([s,n])=>'static const unsigned char '+n+'[]={'+([...Buffer.from(s,'utf16le')].join(',')||'0')+'};').join('\n');
 const c=fs.readFileSync(path.join(here,'readonly-graph-runtime.c'),'utf8')+'\n'+literals+'\n'+prototypes.join('\n')+'\n'+funcs.join('\n')+'\nint axs_ro_eval(const unsigned char*data,size_t n,uint32_t which,double*out){RC c={0};if(!out)return RO_BAD;switch(which){\n'+cases+'\ndefault:return RO_BAD;}}\n';
 return {c,proof,exports:exports.map(f=>({name:f.name,arity:f.params.length,ret:f.ret}))};
}
export function compileReadOnlyGraph(file,{entries,projectRoot=path.dirname(path.resolve(file)),projectConfig}={}){
 const hir=extractHIR(file,{entries,projectRoot,projectConfig,readonlyGraph:true});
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
function clang(args){const r=spawnSync(process.env.CLANG||'clang',args,{encoding:'utf8',timeout:120000});if(r.error||r.status!==0)fail(r.error?.message||r.stderr||'clang failed');}
export function linkReadOnlyGraph(result,out,{target='native',opt='3'}={}){
 if(!['native','wasm'].includes(target)||!/^[0-3]$/.test(String(opt)))fail('invalid link options');
 // Regenerate the C from the independently validated HIR, not untrusted
 // caller-provided C/metadata. Only the immutable snapshot crosses the ABI.
 const {c,exports}=emitReadOnlyGraph(result.hir);
 out=path.resolve(out);if(!out.endsWith(target==='native'?'.node':'.wasm'))fail('invalid output extension');
 fs.mkdirSync(path.dirname(out),{recursive:true});const src=out+'.c';
 fs.writeFileSync(src,c+(target==='native'?native:wasm));
 const flags=['-O'+opt,'-fno-fast-math','-ffp-contract=off'];
 if(target==='native'){
  const inc=[process.env.AXS_NODE_INCLUDE,path.resolve(path.dirname(process.execPath),'../include/node'),'/usr/include/node','/usr/local/include/node'].filter(Boolean).find(d=>fs.existsSync(path.join(d,'node_api.h')));
  if(!inc)fail('Node-API headers missing');
  clang([...flags,'-shared','-fPIC','-DNAPI_VERSION=8','-I',inc,src,'-o',out,...(process.platform==='darwin'?['-undefined','dynamic_lookup']:[])]);
 }else{
  clang([...flags,'--target=wasm32','-ffreestanding','-fno-builtin','-nostdlib','-Wl,--no-entry','-Wl,--max-memory=33554432','-Wl,-z,stack-size=1048576',src,'-o',out]);
  const m=new WebAssembly.Module(fs.readFileSync(out));if(WebAssembly.Module.imports(m).length)fail('unexpected WASM imports');
 }
 const lines=[fs.readFileSync(path.join(here,'readonly-graph-abi.mjs'),'utf8')];
 if(target==='native')lines.push('import {createRequire} from "node:module";const raw=createRequire(import.meta.url)('+JSON.stringify('./'+path.basename(out))+');');
 else lines.push('import fs from "node:fs";const raw=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(new URL('+JSON.stringify('./'+path.basename(out))+',import.meta.url)))).exports;');
 lines.push('function invoke(i,ret,arity,args){if(args.length!==arity)throw new TypeError("AXS read-only graph arity");const b=encodeReadOnlySnapshot(args);'+(target==='native'?'const v=raw.run(i,b);':'if(b.length>raw.capacity())throw new RangeError("AXS snapshot capacity");new Uint8Array(raw.memory.buffer,raw.input(),b.length).set(b);const v=raw.run(i,b.length);if(raw.status())throw new Error("AXS read-only graph rejected input or result");')+'return ret==="bool"?!!v:v;}');
 exports.forEach((f,i)=>lines.push('function __axs_readonly_export_'+i+'(...args){return invoke('+i+','+JSON.stringify(f.ret)+','+f.arity+',args);}export {__axs_readonly_export_'+i+' as '+JSON.stringify(f.name)+'};'));
 fs.writeFileSync(out+'.mjs',lines.join('\n')+'\n');fs.writeFileSync(out+'.hir.json',JSON.stringify(result.hir,null,2)+'\n');return out;
}
