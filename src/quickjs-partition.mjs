// Standalone QuickJS + native scalar partitions. No Node/V8 inside the
// generated executable. Only single ESM modules without imports, sync
// scalar entry and closed kernels; arbitrary dynamic code stays QuickJS.
import fs from 'node:fs';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {ts} from './compiler.mjs';
import {analysis,insert,transpile} from './partition.mjs';import {compileIR} from './axs.mjs';import {compileRegionGraph} from './region-graph.mjs';import {levelConfig,choosePartition} from './partition-cost.mjs';
const run=(bin,args)=>{const r=spawnSync(bin,args,{encoding:'utf8',timeout:120000,maxBuffer:8*1024*1024});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'exit '+r.status);return r.stdout;};
export function quickjsBuild(file,out,{entry='run',level='O2',quickjs=process.env.AXS_QUICKJS_DIR}={}){
 if(!quickjs||!['linux','darwin'].includes(process.platform))throw Error('set AXS_QUICKJS_DIR to a built QuickJS source directory (libquickjs.a)');
 quickjs=path.resolve(quickjs);if(!fs.existsSync(path.join(quickjs,'quickjs.h'))||!fs.existsSync(path.join(quickjs,'libquickjs.a')))throw Error('QuickJS headers or static archive missing');
 if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(entry)||level==='O4')throw Error('QuickJS standalone supports O0-O3 and named scalar entry');
 const cfg=levelConfig(level);file=path.resolve(file);out=path.resolve(out);const folder=out+'.build';if(fs.existsSync(folder)&&fs.readdirSync(folder).length)throw Error('QuickJS build directory must be empty');fs.mkdirSync(folder,{recursive:true});
 const source=fs.readFileSync(file,'utf8'),{sf,rows}=analysis(file,undefined,{allowDependencies:false}),main=rows.find(r=>r.name===entry);
 if(!main||!main.ret||main.params.some(x=>!x.kind)||main.n.modifiers?.some(m=>m.kind===ts.SyntaxKind.AsyncKeyword))throw Error('QuickJS requires named scalar entry');
 let unsupported=false;function scan(n){if(ts.isImportDeclaration(n)&&!n.importClause?.isTypeOnly||ts.isExportDeclaration(n)&&n.moduleSpecifier&&!n.isTypeOnly||ts.isCallExpression(n)&&n.expression.kind===ts.SyntaxKind.ImportKeyword)unsupported=true;ts.forEachChild(n,scan);}scan(sf);if(unsupported)throw Error('QuickJS standalone has no module loader');
 let prefix='__axs_q'+createHash('sha256').update(source).digest('hex').slice(0,10);while(source.includes(prefix))prefix+='_';
 const edits=[],nativeSources=[],defs=[],register=[],decisions=[];
 for(const [i,r] of rows.entries()){
  const row={name:r.name,status:'host',reason:r.reason};decisions.push(row);
  if(r.reason||!cfg.partition)continue;
  const decision=choosePartition([{label:'native',available:true}],null,cfg,{loops:r.loops,nodes:r.nodes});if(!decision.selected){row.reason=decision.reason;continue;}
  const src=path.join(folder,'kernel'+i+'.ts');fs.writeFileSync(src,r.source);let result,backend;
  try{result=compileIR(src,{entries:[r.name],scalarInline:cfg.search,joint:cfg.search});backend='cir';}catch(e){try{result=compileRegionGraph(src,{entries:[r.name],integerStorage:cfg.search,guardedIntegers:cfg.search});backend='graph';}catch(e2){row.reason=String(e2.message||e2).slice(0,500);continue;}}
  const checked=backend==='graph'||result.checked_native,sym=backend==='graph'?'axs_graph_checked_'+r.name:checked?'axs_checked_'+r.name:'axs_fn_'+r.name;
  const pathNative=path.join(folder,'kernel'+i+(backend==='graph'?'.c':'.ll'));fs.writeFileSync(pathNative,backend==='graph'?result.c:result.llvm);nativeSources.push(pathNative);
  const ctype=k=>k==='num'?'double':'int',args=r.params.map((p,j)=>'a'+j);
  defs.push('extern '+ctype(r.ret)+' '+sym+'('+[...(checked?['int32_t*']:[]),...r.params.map(p=>ctype(p.kind))].join(',')+');');
  defs.push('static JSValue wrap'+i+'(JSContext *ctx,JSValueConst self,int argc,JSValueConst *argv){if(argc!='+args.length+')return JS_UNDEFINED;');
  for(const [j,p] of r.params.entries())defs.push(p.kind==='num'?'double a'+j+';if(!JS_IsNumber(argv['+j+'])||JS_ToFloat64(ctx,&a'+j+',argv['+j+']))return JS_UNDEFINED;':'if(!JS_IsBool(argv['+j+']))return JS_UNDEFINED;int a'+j+'=JS_ToBool(ctx,argv['+j+']);');
  if(checked)defs.push('int32_t st=0;');
  defs.push(ctype(r.ret)+' v='+sym+'('+[...(checked?['&st']:[]),...args].join(',')+');'+(checked?'if(st)return JS_UNDEFINED;':'')+'native_calls++;return '+(r.ret==='num'?'JS_NewFloat64(ctx,v)':'JS_NewBool(ctx,v!=0)')+';}');
  register.push('JS_SetPropertyStr(ctx,dispatch,"'+r.name+'",JS_NewCFunction(ctx,wrap'+i+',"'+r.name+'",'+args.length+'));');
  const valid=r.params.map(p=>'typeof '+p.name+'==="'+(p.kind==='num'?'number':'boolean')+'"').join('&&')||'true';
  edits.push({at:r.n.body.getStart(sf)+1,code:'if(new.target===undefined&&arguments.length==='+args.length+'&&'+valid+'){const '+prefix+'v='+prefix+'dispatch['+JSON.stringify(r.name)+']('+r.params.map(p=>p.name).join(',')+');if('+prefix+'v!==undefined)return '+prefix+'v;}'+prefix+'fallback();'});
  row.status='native';row.backend=backend;
 }
 const js='const '+prefix+'dispatch=globalThis['+JSON.stringify(prefix+'dispatch')+'],'+prefix+'fallback=globalThis['+JSON.stringify(prefix+'fallback')+'],'+prefix+'now=globalThis['+JSON.stringify(prefix+'now')+'],'+prefix+'emit=globalThis['+JSON.stringify(prefix+'emit')+'];\n'+transpile(insert(source,edits),file)+'\nfor(let '+prefix+'i=0;'+prefix+'i<globalThis['+JSON.stringify(prefix+'repeats')+'];'+prefix+'i++){const t='+prefix+'now(),v='+entry+'(...globalThis['+JSON.stringify(prefix+'args')+']);'+prefix+'emit(v,'+prefix+'now()-t);}\n';
 const bytes=Array.from(Buffer.from(js)).join(',')+',0';
 const c=String.raw`#define _POSIX_C_SOURCE 200809L
#include "quickjs.h"
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <math.h>
#include <time.h>
static unsigned long long native_calls=0,host_calls=0;
static JSValue fallback(JSContext *ctx,JSValueConst self,int argc,JSValueConst *argv){host_calls++;return JS_UNDEFINED;}
static JSValue now(JSContext *ctx,JSValueConst self,int argc,JSValueConst *argv){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return JS_NewFloat64(ctx,t.tv_sec*1000.0+t.tv_nsec/1000000.0);}
static JSValue emit(JSContext *ctx,JSValueConst self,int argc,JSValueConst *argv){double dt=0,v=0;if(argc!=2||JS_ToFloat64(ctx,&dt,argv[1]))return JS_ThrowTypeError(ctx,"bad timing");if(JS_IsBool(argv[0]))printf("%s %.12g\n",JS_ToBool(ctx,argv[0])?"true":"false",dt);else if(JS_IsNumber(argv[0])&&!JS_ToFloat64(ctx,&v,argv[0]))printf("%.17g %.12g\n",v,dt);else return JS_ThrowTypeError(ctx,"scalar result required");return JS_UNDEFINED;}
static void error(JSContext *ctx){JSValue e=JS_GetException(ctx);const char *s=JS_ToCString(ctx,e);fprintf(stderr,"%s\n",s?s:"QuickJS error");if(s)JS_FreeCString(ctx,s);JS_FreeValue(ctx,e);}
`+defs.join('\n')+'\nstatic const unsigned char source[]={'+bytes+'};\nint main(int argc,char**argv){if(argc<2)return 2;int repeats=atoi(argv[1]);if(repeats<1||repeats>1000)return 2;JSRuntime *rt=JS_NewRuntime();if(!rt)return 3;JS_SetMemoryLimit(rt,256*1024*1024);JS_SetMaxStackSize(rt,8*1024*1024);JSContext *ctx=JS_NewContext(rt);if(!ctx){JS_FreeRuntime(rt);return 3;}JSValue global=JS_GetGlobalObject(ctx),dispatch=JS_NewObject(ctx),args=JS_NewArray(ctx);'+register.join('\n')+'\nJS_SetPropertyStr(ctx,global,"'+prefix+'dispatch",dispatch);JS_SetPropertyStr(ctx,global,"'+prefix+'fallback",JS_NewCFunction(ctx,fallback,"fallback",0));JS_SetPropertyStr(ctx,global,"'+prefix+'now",JS_NewCFunction(ctx,now,"now",0));JS_SetPropertyStr(ctx,global,"'+prefix+'emit",JS_NewCFunction(ctx,emit,"emit",2));JS_SetPropertyStr(ctx,global,"'+prefix+'repeats",JS_NewInt32(ctx,repeats));for(int i=2;i<argc;i++){JSValue v;if(argv[i][0]==\'s\'&&argv[i][1]==\':\')v=JS_NewString(ctx,argv[i]+2);else if(argv[i][0]==\'b\'&&argv[i][1]==\':\')v=JS_NewBool(ctx,atoi(argv[i]+2)!=0);else v=JS_NewFloat64(ctx,strtod(argv[i],0));JS_SetPropertyUint32(ctx,args,i-2,v);}JS_SetPropertyStr(ctx,global,"'+prefix+'args",args);JS_FreeValue(ctx,global);JSValue v=JS_Eval(ctx,(const char*)source,sizeof(source)-1,"axs-module.mjs",JS_EVAL_TYPE_MODULE);int status=0;if(JS_IsException(v)){error(ctx);status=3;}else{JSContext *jobctx;int r;while((r=JS_ExecutePendingJob(rt,&jobctx))>0){}if(r<0){error(jobctx);status=3;}else if(JS_PromiseState(ctx,v)==JS_PROMISE_REJECTED){JSValue e=JS_PromiseResult(ctx,v);const char *s=JS_ToCString(ctx,e);fprintf(stderr,"%s\\n",s?s:"module rejected");if(s)JS_FreeCString(ctx,s);JS_FreeValue(ctx,e);status=3;}}JS_FreeValue(ctx,v);printf("stats %llu %llu\\n",native_calls,host_calls);JS_FreeContext(ctx);JS_FreeRuntime(rt);return status;}\n';
 const driver=path.join(folder,'main.c');fs.writeFileSync(driver,c);run(process.env.CLANG||'clang',['-O'+cfg.llvm,'-fno-fast-math','-ffp-contract=off','-I',quickjs,driver,...nativeSources,path.join(quickjs,'libquickjs.a'),'-lm','-ldl','-pthread','-o',out]);
 const report={version:1,level,entry,decisions,nativeFunctions:decisions.filter(x=>x.status==='native').length,scope:'single ESM module, scalar native boundary, QuickJS dynamic semantics; no Node APIs or arbitrary import, no native dynamic code generation'};
 fs.writeFileSync(out+'.quickjs.json',JSON.stringify(report,null,2)+'\n');return {entry:out,report};
}
