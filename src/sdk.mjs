// Stable checked C ABI. No JS engine is linked into these SDKs.
// Static cross-target builds are freestanding scalar CIR only.
import fs from 'node:fs';import path from 'node:path';import {spawnSync} from 'node:child_process';import {createHash} from 'node:crypto';
import {aggregateBatchSpecs,aggregateBatchBody} from './aggregate-batch.mjs';
import {compileHIR,invoke,linkIR} from './axs.mjs';import {extractHIR} from './frontend.mjs';import {compileRegionGraph} from './region-graph.mjs';
const clang=()=>process.env.CLANG||'clang';
function run(bin,args){const r=spawnSync(bin,args,{encoding:'utf8',timeout:120000,maxBuffer:8*1024*1024});if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'exit '+r.status);return r.stdout;}
const ct=k=>k==='num'?'double':'int32_t';
function parameters(f){return f.params.flatMap((k,i)=>k==='buffer'?['double *a'+i,'uint32_t n'+i]:[ct(k)+' a'+i]);}
function values(f){return f.params.flatMap((k,i)=>k==='buffer'?['a'+i,'n'+i]:['a'+i]);}
const validName=n=>/^[A-Za-z_][A-Za-z0-9_]*$/.test(n);
export function sdkSources(result,backend){
 const exports=backend==='cir'?result.exports:result.functions.filter(f=>f.exported);
 if(!exports.length||exports.some(f=>!validName(f.name)||!['num','bool'].includes(f.ret)||f.params.some(k=>!['num','bool','buffer'].includes(k))))throw Error('unsupported SDK ABI');
 const aggregateBatches=aggregateBatchSpecs(exports,result.hir?.value_abi??[]);
 const hasOwnedBuffers=exports.some(f=>f.params.includes('buffer'));const publicNames=['abi_version',...(hasOwnedBuffers?['buffer_create','buffer_destroy','buffer_view']:[]),...exports.flatMap(f=>[f.name,...(f.params.includes('buffer')?[f.name+'_ctx']:[])]),...(result.batch_exports||[]).flatMap(f=>[f.name+'_batch',...(f.soa?[f.name+'_soa']:[])]),...aggregateBatches.map(f=>f.name+'_aggregate_batch')];if(new Set(publicNames).size!==publicNames.length)throw Error('SDK public symbol collision');
 const header=['#ifndef AXS_SDK_V1_H','#define AXS_SDK_V1_H','#include <stdint.h>','#if defined(_WIN32) && defined(AXS_SDK_BUILD_DLL)','#define AXS_API __declspec(dllexport)','#elif defined(_WIN32) && defined(AXS_SDK_USE_DLL)','#define AXS_API __declspec(dllimport)','#else','#define AXS_API','#endif','#ifdef __cplusplus','extern "C" {','#endif','enum { AXS_OK=0, AXS_BAD_ARGUMENT=10, AXS_NATIVE_ERROR=11 };','AXS_API uint32_t axs_sdk_abi_version(void);'];
 const body=['#include "axs_sdk.h"','#include <stddef.h>','uint32_t axs_sdk_abi_version(void){return 1;}'];
 const hasBuffers=exports.some(f=>f.params.includes('buffer'));
 if(hasBuffers){header.push('typedef struct axs_sdk_buffer axs_sdk_buffer;','AXS_API int32_t axs_sdk_buffer_create(uint32_t length,axs_sdk_buffer **out);','AXS_API void axs_sdk_buffer_destroy(axs_sdk_buffer *handle);','AXS_API int32_t axs_sdk_buffer_view(axs_sdk_buffer *handle,double **data,uint32_t *length);');body.push('#include <stdlib.h>','struct axs_sdk_buffer{double *data;uint32_t length;};','int32_t axs_sdk_buffer_create(uint32_t length,axs_sdk_buffer **out){if(!out||length>10000000u)return AXS_BAD_ARGUMENT;*out=NULL;axs_sdk_buffer*h=calloc(1,sizeof(*h));if(!h)return AXS_NATIVE_ERROR;h->data=calloc(length?length:1,sizeof(double));if(!h->data){free(h);return AXS_NATIVE_ERROR;}h->length=length;*out=h;return AXS_OK;}','void axs_sdk_buffer_destroy(axs_sdk_buffer*h){if(h){free(h->data);free(h);}}','int32_t axs_sdk_buffer_view(axs_sdk_buffer*h,double **data,uint32_t *length){if(!h||!data||!length)return AXS_BAD_ARGUMENT;*data=h->data;*length=h->length;return AXS_OK;}');}
 const checked=backend==='graph'||result.checked_native,sym=backend==='graph'?'axs_graph_checked_':checked?'axs_checked_':'axs_fn_';
 const batch=result.batch_exports||[],aggregate=new Map((result.hir?.value_abi??[]).filter(f=>f.output).map(f=>[f.name,f.output]));
 if(aggregate.size)body.push('static int overlap_bytes(const void*a,uint64_t n,const void*b,uint64_t m){if(!n||!m)return 0;uintptr_t x=(uintptr_t)a,y=(uintptr_t)b;return x<=y?(uint64_t)(y-x)<n:(uint64_t)(x-y)<m;}');
 for(const f of exports){
  const args=parameters(f),vals=values(f),proto='int32_t axs_sdk_'+f.name+'('+[...args,ct(f.ret)+' *out'].join(', ')+')';
  const output=aggregate.get(f.name),last=f.params.length-1;
  if(output){if(f.params[last]!=='buffer')throw Error('aggregate output requires final buffer');header.push('/* Final buffer: '+(output.kind==='numeric_array'?'prefix capacity; *out is required number of elements. Retry with a larger buffer if needed.':'exact '+output.fields.length+' double slots; *out is '+(output.aliases?.length?'0=null, 1=fresh, 2+logical argument index=alias.':'1=fresh, 0=null/failure.'))+' */');}
  header.push('AXS_API '+proto+';');
  body.push('extern '+ct(f.ret)+' '+sym+f.name+'('+([...(checked?['int32_t *status']:[]),...args].join(', ')||'void')+');',proto+'{if(!out)return AXS_BAD_ARGUMENT;');
  for(const [i,k] of f.params.entries()){
   if(k==='bool')body.push('if(a'+i+'!=0&&a'+i+'!=1)return AXS_BAD_ARGUMENT;');
   if(k==='buffer')body.push('if(n'+i+'>10000000u||(n'+i+'&&!a'+i+')||((uintptr_t)a'+i+'%8u))return AXS_BAD_ARGUMENT;');
  }
  if(output){
   if(output.kind!=='numeric_array')body.push('if(n'+last+'!='+output.fields.length+'u)return AXS_BAD_ARGUMENT;');
   body.push('if(((uintptr_t)out%'+(f.ret==='num'?8:4)+'u)||overlap_bytes(out,sizeof(*out),a'+last+', (uint64_t)n'+last+'*8u))return AXS_BAD_ARGUMENT;');
   for(let i=0;i<last;i++)if(f.params[i]==='buffer')body.push('if(overlap_bytes(a'+i+', (uint64_t)n'+i+'*8u,a'+last+', (uint64_t)n'+last+'*8u)||overlap_bytes(out,sizeof(*out),a'+i+', (uint64_t)n'+i+'*8u))return AXS_BAD_ARGUMENT;');
  }
  if(checked)body.push('int32_t status=0;');
  body.push(ct(f.ret)+' v='+sym+f.name+'('+[...(checked?['&status']:[]),...vals].join(',')+');'+(checked?'if(status)return AXS_NATIVE_ERROR;':'')+'*out=v;return AXS_OK;}');
  if(f.params.includes('buffer')){const args=f.params.map((k,i)=>k==='buffer'?'axs_sdk_buffer *a'+i:ct(k)+' a'+i),vals=f.params.flatMap((k,i)=>k==='buffer'?['a'+i+'->data','a'+i+'->length']:['a'+i]),proto='int32_t axs_sdk_'+f.name+'_ctx('+[...args,ct(f.ret)+' *out'].join(', ')+')';header.push('AXS_API '+proto+';');body.push(proto+'{');for(const [i,k] of f.params.entries())if(k==='buffer')body.push('if(!a'+i+')return AXS_BAD_ARGUMENT;');body.push('return axs_sdk_'+f.name+'('+[...vals,'out'].join(',')+');}');}
 }
 if(batch.length)body.push('static int overlap(const double*a,uint64_t n,const double*b,uint64_t m){if(!n||!m)return 0;uintptr_t x=(uintptr_t)a,y=(uintptr_t)b;return x<=y?(uint64_t)(y-x)<n*8u:(uint64_t)(x-y)<m*8u;}');
 for(const f of batch){
  if(!validName(f.name)||!Number.isSafeInteger(f.arity)||f.arity<1||f.arity>32||!Number.isSafeInteger(f.buffers)||f.buffers<0||f.buffers>32)throw Error('invalid batch export');
  const extras=Array.from({length:f.buffers},(_,i)=>i),extra=extras.flatMap(i=>['double *s'+i,'uint32_t n'+i]),proto='int32_t axs_sdk_'+f.name+'_batch(const double *input,uint32_t input_len,double *output,uint32_t output_len,uint32_t rows'+(extra.length?', '+extra.join(', '):'')+')';
  header.push('AXS_API '+proto+';');body.push('extern int32_t axs_batch_'+f.name+'(const double*,double*,uint32_t'+extras.map(()=>',double*,uint32_t').join('')+');',proto+'{if(rows>10000000u||(uint64_t)rows*'+f.arity+'u!=input_len||output_len!=rows||(input_len&&!input)||(rows&&!output)||((uintptr_t)input%8u)||((uintptr_t)output%8u)||overlap(input,input_len,output,rows))return AXS_BAD_ARGUMENT;');
  for(const i of extras)body.push('if(n'+i+'>10000000u||(n'+i+'&&!s'+i+')||((uintptr_t)s'+i+'%8u)||overlap(input,input_len,s'+i+',n'+i+')||overlap(output,rows,s'+i+',n'+i+'))return AXS_BAD_ARGUMENT;');
  body.push('return axs_batch_'+f.name+'(input,output,rows'+extras.map(i=>',s'+i+',n'+i).join('')+')?AXS_NATIVE_ERROR:AXS_OK;}');
  if(f.soa){if(f.buffers)throw Error('SoA cannot share mutable buffers');const cols=Array.from({length:f.arity},(_,i)=>i),proto='int32_t axs_sdk_'+f.name+'_soa('+cols.flatMap(i=>['const double *c'+i,'uint32_t n'+i]).join(', ')+',double *output,uint32_t rows)';header.push('AXS_API '+proto+';');body.push('extern int32_t axs_batch_soa_'+f.name+'('+cols.map(()=> 'const double*').join(',')+',double*,uint32_t);',proto+'{if(rows>10000000u||(rows&&!output)||((uintptr_t)output%8u))return AXS_BAD_ARGUMENT;');for(const i of cols)body.push('if(n'+i+'!=rows||(rows&&!c'+i+')||((uintptr_t)c'+i+'%8u)||overlap(c'+i+',rows,output,rows))return AXS_BAD_ARGUMENT;');body.push('return axs_batch_soa_'+f.name+'('+cols.map(i=>'c'+i).join(',')+',output,rows)?AXS_NATIVE_ERROR:AXS_OK;}');}
 }
 for(const f of aggregateBatches){
  const proto='int32_t axs_sdk_'+f.name+'_aggregate_batch(const double *input,uint32_t input_len,double *output,uint32_t output_len,double *tags,uint32_t rows)';
  header.push('/* Packed row-major input, '+f.width+' result fields per row, '+f.status+' */','AXS_API '+proto+';');
  body.push(proto+'{if(rows>'+f.maxRows+'u||input_len!=(uint64_t)rows*'+f.arity+'u||output_len!=(uint64_t)rows*'+f.width+'u||(rows&&(!input||!output||!tags))||((uintptr_t)input%8u)||((uintptr_t)output%8u)||((uintptr_t)tags%8u)||overlap_bytes(input,(uint64_t)input_len*8u,output,(uint64_t)output_len*8u)||overlap_bytes(input,(uint64_t)input_len*8u,tags,(uint64_t)rows*8u)||overlap_bytes(output,(uint64_t)output_len*8u,tags,(uint64_t)rows*8u))return AXS_BAD_ARGUMENT;',aggregateBatchBody(f,sym,checked),'}');
 }
 header.push('#ifdef __cplusplus','}','#endif','#endif');
 return {header:header.join('\n')+'\n',body:body.join('\n')+'\n',exports,batch,aggregateBatches};
}
export function buildSDK(file,out,{backend='cir',entries,valueEntries,opt='3',triple,simd=false,wasm=false,dynamicMaps=false,referenceLoops=false,optionalRecords=false,nativeClasses=false,finiteStringKeys=false,nativeVectors=false,narrowArrays=false,projectRoot,projectConfig,inferJS=false}={}){
 if(backend!=='graph'&&nativeVectors)throw Error('native vectors require graph SDK');
 if(backend==='graph'&&narrowArrays)throw Error('narrow arrays require CIR');
 if(!['cir','graph'].includes(backend)||!['0','1','2','3'].includes(String(opt)))throw Error('invalid SDK options');
 if(triple&&!/^(?:(?:aarch64|x86_64)-(?:unknown-)?linux-gnu|aarch64-linux-android(?:2[4-9]|3[0-9])|arm64-apple-ios(?:1[5-9]|2[0-9])\.0(?:-simulator)?)$/.test(triple))throw Error('unsupported static cross SDK triple');
 if(triple&&backend!=='cir')throw Error('cross SDK requires freestanding CIR');
 if(triple&&simd)throw Error('cross SDK cannot use host SIMD flags');
 out=path.resolve(out);fs.mkdirSync(out,{recursive:true});
 const hir=backend==='cir'?extractHIR(file,{entries,valueEntries,boundedMaps:true,narrowArrays,projectRoot,projectConfig,inferJS}):null;
 const hasAggregate=hir?.value_abi?.some(f=>f.output||f.identityPairs?.length);
 const r=backend==='cir'?compileHIR(hir,{batch:!hasAggregate,scalarInline:true,joint:true,semanticAudit:true}):compileRegionGraph(file,{entries,dynamicMaps,referenceLoops,optionalRecords,nativeClasses,finiteStringKeys,nativeVectors,integerStorage:true,projectRoot,projectConfig,inferJS});
 if(backend==='cir')invoke(['--verify-cir'],JSON.stringify(r.cir));
 if(triple&&(r.checked_native||r.exports.some(f=>f.params.includes('buffer'))||/\b(?:malloc|free)\b/.test(r.llvm)))throw Error('cross SDK only supports freestanding unchecked CIR');
 const s=sdkSources(r,backend),src=path.join(out,backend==='cir'?'kernel.ll':'kernel.c'),wrap=path.join(out,'abi.c');
 fs.writeFileSync(src,backend==='cir'?r.llvm:r.c);fs.writeFileSync(wrap,s.body);fs.writeFileSync(path.join(out,'axs_sdk.h'),s.header);
 const flags=['-O'+opt,'-fno-fast-math','-ffp-contract=off',...(triple?['--target='+triple,'-ffreestanding']:[]),...(simd?['-march=native']:[]),...(process.platform==='win32'?[]:['-fPIC'])];
 const obj=path.join(out,'kernel.o'),abi=path.join(out,'abi.o');
 run(clang(),[...flags,'-c',src,'-o',obj]);run(clang(),[...flags,'-c',wrap,'-o',abi]);
 const lib=path.join(out,'libaxs.a');run(process.env.LLVM_AR||'llvm-ar',['rcs',lib,obj,abi]);
 const artifacts=[lib,path.join(out,'axs_sdk.h')];
 if(!triple){const shared=path.join(out,process.platform==='win32'?'axs.dll':process.platform==='darwin'?'libaxs.dylib':'libaxs.so');run(clang(),[...flags,'-shared',...(process.platform==='win32'?['-DAXS_SDK_BUILD_DLL']:[]),src,wrap,...(process.platform==='win32'?[]:['-lm']),'-o',shared]);artifacts.push(shared);}
 if(wasm){if(backend!=='cir')throw Error('WASM SDK currently CIR only');const w=compileHIR(hir,{target:'wasm',batch:!hasAggregate,scalarInline:true,semanticAudit:true});const target=path.join(out,'axs.wasm');linkIR(w,target,{target:'wasm',opt});artifacts.push(target);}
 const report={version:1,abi:1,backend,platform:process.platform,arch:process.arch,triple:triple||null,simd,wasm,exports:s.exports,valueABI:r.hir?.value_abi??[],batches:s.batch,aggregateBatches:s.aggregateBatches,artifacts:artifacts.map(p=>({file:path.basename(p),bytes:fs.statSync(p).size,sha256:createHash('sha256').update(fs.readFileSync(p)).digest('hex')})),nativeOnly:true,globalGC:false,limits:'caller owns all borrowed buffer memory; nonzero status may leave prior writes; no external object handles; cross static archive is not executed unless target runner available; WASM uses existing export ABI'};
 fs.writeFileSync(path.join(out,'sdk.json'),JSON.stringify(report,null,2)+'\n');return report;
}
