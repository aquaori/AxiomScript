import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {writeMetadata} from './metadata.mjs';
import {aggregateBatchSpecs,aggregateBatchBody} from './aggregate-batch.mjs';
import {nativeStateCode} from './native-state-addon.mjs';
const ctype=k=>k==='num'?'double':'int';
export function wrapper(exports,batches=[],checked=false,valueABI=[],persistentABI=null,{nativeStateHandle=false,tagSeed=''}={}){
  const aggregate=new Map(valueABI.filter(f=>f.output).map(f=>[f.name,f.output])),aggregateBatches=aggregateBatchSpecs(exports,valueABI);
  const names=[...exports.map(f=>f.name),...batches.flatMap(f=>[f.name+'_batch',...(f.soa?[f.name+'_soa']:[])]),...aggregateBatches.map(f=>f.name+'_aggregate_batch')];if(new Set(names).size!==names.length)throw Error('addon public export collision');
  const symbol=checked?'axs_checked_':'axs_fn_';
  const state=nativeStateHandle?nativeStateCode(persistentABI,exports,symbol,checked,tagSeed):null;
  if(state&&state.names.some(n=>names.includes(n)))throw Error('native state public export collision');
  const out=['#include <node_api.h>','#include <stdbool.h>','#include <stdint.h>','#define CHECK(x) do { if ((x)!=napi_ok) { napi_throw_error(env,0,"AXS N-API operation failed"); return NULL; } } while(0)'];
  out.push('static int buffer(napi_env,napi_value,double**,size_t*);');
  if(exports.some(f=>f.params.includes('byte_buffer')))out.push('static int byte_buffer(napi_env env,napi_value v,const uint8_t **data,size_t *len){napi_typedarray_type kind; napi_value ab;size_t off;bool typed=false,regular=false,detached=false;void *ptr=NULL;if(napi_is_typedarray(env,v,&typed)!=napi_ok||!typed)return 0;if(napi_get_typedarray_info(env,v,&kind,len,&ptr,&ab,&off)!=napi_ok||kind!=napi_uint8_array)return 0;if(napi_is_arraybuffer(env,ab,&regular)!=napi_ok||!regular)return 0;if(napi_is_detached_arraybuffer(env,ab,&detached)!=napi_ok||detached)return 0;if(*len&&!ptr)return 0;*data=(const uint8_t*)ptr;return 1;}');
  if(aggregate.size||persistentABI)out.push('static int overlaps(const double*,size_t,const double*,size_t);');
  for(const f of exports){
    if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(f.name)||!['num','bool'].includes(f.ret)||!f.params.every(k=>['num','bool','buffer','byte_buffer'].includes(k)))throw Error('invalid addon signature');
    out.push('extern '+ctype(f.ret)+' '+symbol+f.name+'('+ ([...(checked?['int32_t*']:[]),...f.params.flatMap(k=>k==='buffer'?['double*','uint32_t']:k==='byte_buffer'?['const uint8_t*','uint32_t']:[ctype(k)])].join(', ')||'void')+');');
    out.push('static napi_value wrap_'+f.name+'(napi_env env,napi_callback_info info){',
      '  size_t argc='+ (f.params.length+1)+'; napi_value args['+(f.params.length+1)+'],result;',
      '  CHECK(napi_get_cb_info(env,info,&argc,args,NULL,NULL));',
      '  if(argc!='+f.params.length+'){napi_throw_type_error(env,0,"AXS argument count mismatch");return NULL;}');
    if(f.params.includes('byte_buffer')&&f.params.includes('buffer'))throw Error('mixed byte and mutable buffer ABI unsupported');
    for(const [i,k] of f.params.entries()){
      if(k==='byte_buffer'){
        out.push('  const uint8_t *a'+i+'=NULL; size_t n'+i+'=0; if(!byte_buffer(env,args['+i+'],&a'+i+',&n'+i+')||n'+i+'>10000000){napi_throw_type_error(env,0,"AXS borrowed Uint8Array required");return NULL;}');continue;
      }
      if(k==='buffer'){
        out.push('  double *a'+i+'=NULL; size_t n'+i+'=0; if(!buffer(env,args['+i+'],&a'+i+',&n'+i+')||n'+i+'>10000000){napi_throw_type_error(env,0,"AXS borrowed Float64Array required");return NULL;}');
        continue;
      }
      out.push('  napi_valuetype t'+i+'; CHECK(napi_typeof(env,args['+i+'],&t'+i+'));',
        '  if(t'+i+'!='+(k==='num'?'napi_number':'napi_boolean')+'){napi_throw_type_error(env,0,"AXS argument type mismatch");return NULL;}',
        '  '+(k==='num'?'double':'bool')+' a'+i+'; CHECK('+(k==='num'?'napi_get_value_double':'napi_get_value_bool')+'(env,args['+i+'],&a'+i+'));');
    }
    if(aggregate.has(f.name)){
      const last=f.params.length-1;if(f.params[last]!=='buffer')throw Error('invalid aggregate result buffer');
      for(let i=0;i<last;i++)if(f.params[i]==='buffer')out.push('  if(overlaps(a'+i+',n'+i+',a'+last+',n'+last+')){napi_throw_type_error(env,0,"AXS aggregate result overlaps input");return NULL;}');
    }
    if(persistentABI?.methods.some(m=>m.exportName===f.name)){
      for(let i=0;i<f.params.length;i++)if(f.params[i]==='buffer')for(let j=i+1;j<f.params.length;j++)if(f.params[j]==='buffer')out.push('  if(overlaps(a'+i+',n'+i+',a'+j+',n'+j+')){napi_throw_type_error(env,0,"AXS persistent buffers overlap");return NULL;}');
    }
    if(checked)out.push('  int32_t status=0;');
    out.push('  '+ctype(f.ret)+' v='+symbol+f.name+'('+[...(checked?['&status']:[]),...f.params.flatMap((k,i)=>k==='buffer'||k==='byte_buffer'?['a'+i,'(uint32_t)n'+i]:['a'+i])].join(',')+');');
    if(checked)out.push('  if(status){if(status==1)napi_throw_range_error(env,0,"AXS owned array length");else if(status==3)napi_throw_type_error(env,0,"AXS record index");else napi_throw_error(env,0,"AXS native allocation failed");return NULL;}');
    out.push('  CHECK('+(f.ret==='num'?'napi_create_double':'napi_get_boolean')+'(env,v'+(f.ret==='bool'?'!=0':'')+',&result));return result;}');
  }
  if(batches.length||exports.some(f=>f.params.includes('buffer'))){
    out.push('static int buffer(napi_env env,napi_value v,double **data,size_t *len){napi_typedarray_type kind; napi_value ab;size_t off;bool typed=false,regular=false,detached=false;void *ptr=NULL;',
      'if(napi_is_typedarray(env,v,&typed)!=napi_ok||!typed)return 0;',
      'if(napi_get_typedarray_info(env,v,&kind,len,&ptr,&ab,&off)!=napi_ok||kind!=napi_float64_array)return 0;',
      'if(napi_is_arraybuffer(env,ab,&regular)!=napi_ok||!regular)return 0;',
      'if(napi_is_detached_arraybuffer(env,ab,&detached)!=napi_ok||detached)return 0;',
      'if((*len&&ptr==NULL)||((uintptr_t)ptr%8)!=0)return 0;*data=(double*)ptr;return 1;}');
    if(batches.length||aggregate.size||persistentABI)out.push('static int overlaps(const double *a,size_t n,const double *b,size_t m){if(!n||!m)return 0;uintptr_t x=(uintptr_t)a,y=(uintptr_t)b;return x<=y?y-x<n*8:x-y<m*8;}');
    for(const f of batches){
      const count=f.buffers||0;
      if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(f.name)||!Number.isSafeInteger(f.arity)||f.arity<1||f.arity>32||!Number.isSafeInteger(count)||count<0||f.arity+count>32||f.max_rows!==10000000)throw Error('invalid batch metadata');
      const extra=Array.from({length:count},(_,i)=>i);
      const argc=2+count;
      out.push('extern int axs_batch_'+f.name+'(const double*,double*,uint32_t'+extra.map(()=>',double*,uint32_t').join('')+');',
        'static napi_value bulk_'+f.name+'(napi_env env,napi_callback_info info){size_t argc='+(argc+1)+',n=0,m=0;napi_value args['+(argc+1)+'],result;double *input=NULL,*output=NULL;',
        'CHECK(napi_get_cb_info(env,info,&argc,args,NULL,NULL));',
        'if(argc!='+argc+'||!buffer(env,args[0],&input,&n)||!buffer(env,args[1],&output,&m)||m>'+f.max_rows+'||n!=m*'+f.arity+'){napi_throw_type_error(env,0,"AXS batch requires correctly sized Float64Arrays");return NULL;}',
        'if(overlaps(input,n,output,m)){napi_throw_type_error(env,0,"AXS batch buffers overlap");return NULL;}');
      for(const i of extra)out.push('double *shared'+i+'=NULL;size_t length'+i+'=0; if(!buffer(env,args['+(i+2)+'],&shared'+i+',&length'+i+')||length'+i+'>10000000||overlaps(input,n,shared'+i+',length'+i+')||overlaps(output,m,shared'+i+',length'+i+')){napi_throw_type_error(env,0,"AXS shared batch buffer invalid or overlaps row IO");return NULL;}');
      out.push('int status=axs_batch_'+f.name+'(input,output,(uint32_t)m'+extra.map(i=>',shared'+i+', (uint32_t)length'+i).join('')+');if(status){if(status==3)napi_throw_error(env,0,"AXS native allocation failed");else if(status==4)napi_throw_type_error(env,0,"AXS record index");else napi_throw_range_error(env,0,"AXS batch or owned array length");return NULL;}CHECK(napi_get_undefined(env,&result));return result;}');
      if(f.soa){if(count)throw Error('SoA batch cannot have shared mutable buffers');const cols=Array.from({length:f.arity},(_,i)=>i),argc=cols.length+1;
       out.push('extern int axs_batch_soa_'+f.name+'('+cols.map(()=> 'const double*').join(',')+',double*,uint32_t);','static napi_value soa_'+f.name+'(napi_env env,napi_callback_info info){size_t argc='+(argc+1)+',rows=0;napi_value args['+(argc+1)+'],result;double *output=NULL;CHECK(napi_get_cb_info(env,info,&argc,args,NULL,NULL));if(argc!='+argc+'||!buffer(env,args['+cols.length+'],&output,&rows)||rows>'+f.max_rows+'){napi_throw_type_error(env,0,"AXS SoA output invalid");return NULL;}');
       for(const i of cols)out.push('double *col'+i+'=NULL;size_t n'+i+'=0;if(!buffer(env,args['+i+'],&col'+i+',&n'+i+')||n'+i+'!=rows||overlaps(col'+i+',n'+i+',output,rows)){napi_throw_type_error(env,0,"AXS SoA column invalid or overlaps output");return NULL;}');
       out.push('if(axs_batch_soa_'+f.name+'('+cols.map(i=>'col'+i).join(',')+',output,(uint32_t)rows)){napi_throw_range_error(env,0,"AXS SoA batch failed");return NULL;}CHECK(napi_get_undefined(env,&result));return result;}');
      }
    }
  }
  for(const f of aggregateBatches){
    out.push('static int aggregate_'+f.name+'(const double *input,double *output,double *tags,uint32_t rows){',aggregateBatchBody(f,symbol,checked),'}',
      'static napi_value aggregate_wrap_'+f.name+'(napi_env env,napi_callback_info info){size_t argc=4,n=0,m=0,r=0;napi_value args[4],result;double *input=NULL,*output=NULL,*tags=NULL;CHECK(napi_get_cb_info(env,info,&argc,args,NULL,NULL));',
      'if(argc!=3||!buffer(env,args[0],&input,&n)||!buffer(env,args[1],&output,&m)||!buffer(env,args[2],&tags,&r)||r>'+f.maxRows+'u||n!=r*'+f.arity+'u||m!=r*'+f.width+'u||overlaps(input,n,output,m)||overlaps(input,n,tags,r)||overlaps(output,m,tags,r)){napi_throw_type_error(env,0,"AXS aggregate batch capacity or overlap");return NULL;}',
      'int status=aggregate_'+f.name+'(input,output,tags,(uint32_t)r);if(status==10){napi_throw_type_error(env,0,"AXS aggregate batch boolean lane");return NULL;}if(status){napi_throw_error(env,0,"AXS aggregate batch native error");return NULL;}CHECK(napi_get_undefined(env,&result));return result;}');
  }
  if(state)out.push(...state.c);
  out.push('static napi_value init(napi_env env,napi_value exports){');
  for(const f of exports)out.push('  napi_value fn_'+f.name+';CHECK(napi_create_function(env,"'+f.name+'",NAPI_AUTO_LENGTH,wrap_'+f.name+',NULL,&fn_'+f.name+'));CHECK(napi_set_named_property(env,exports,"'+f.name+'",fn_'+f.name+'));');
  for(const f of batches){out.push('napi_value bulkfn_'+f.name+';CHECK(napi_create_function(env,"'+f.name+'_batch",NAPI_AUTO_LENGTH,bulk_'+f.name+',NULL,&bulkfn_'+f.name+'));CHECK(napi_set_named_property(env,exports,"'+f.name+'_batch",bulkfn_'+f.name+'));');if(f.soa)out.push('napi_value soafn_'+f.name+';CHECK(napi_create_function(env,"'+f.name+'_soa",NAPI_AUTO_LENGTH,soa_'+f.name+',NULL,&soafn_'+f.name+'));CHECK(napi_set_named_property(env,exports,"'+f.name+'_soa",soafn_'+f.name+'));');}
  for(const f of aggregateBatches)out.push('napi_value agg_'+f.name+';CHECK(napi_create_function(env,"'+f.name+'_aggregate_batch",NAPI_AUTO_LENGTH,aggregate_wrap_'+f.name+',NULL,&agg_'+f.name+'));CHECK(napi_set_named_property(env,exports,"'+f.name+'_aggregate_batch",agg_'+f.name+'));');
  if(state)out.push(...state.register);
  out.push('  return exports;}','NAPI_MODULE(axs,init)');
  return out.join('\n')+'\n';
}
export function linkAddon(result,out,{opt='2',include=process.env.AXS_NODE_INCLUDE,lto=false,specializedFacade=false,reuseResultBuffer=false,dynamicResult=false,lookup=false,fastReserve=false,recordArray=false,nativeStateHandle=false}={}){
  if(!['linux','darwin'].includes(process.platform)||!['x64','arm64'].includes(process.arch))throw Error('addon backend currently supports 64-bit Linux/macOS');
  if(nativeStateHandle&&(!result.hir?.persistent_abi||!specializedFacade))throw Error('native state handle requires specialized persistent class');
  if((reuseResultBuffer||dynamicResult||lookup||fastReserve||recordArray)&&!specializedFacade)throw Error('result scratch requires specialized facade');
  if(lto&&process.platform!=='linux')throw Error('addon LTO experiment currently requires Linux lld');
  if(!/^[0-3]$/.test(String(opt)))throw Error('invalid optimization level');
  const candidates=include?[include]:[path.resolve(path.dirname(process.execPath),'../include/node'),'/usr/include/node','/usr/local/include/node'];
  const headers=candidates.find(d=>fs.existsSync(path.join(d,'node_api.h')));if(!headers)throw Error('Node-API headers missing; set AXS_NODE_INCLUDE');
  out=path.resolve(out);if(!out.endsWith('.node'))throw Error('addon output must end in .node');
  fs.mkdirSync(path.dirname(out),{recursive:true});
  fs.writeFileSync(out+'.ll',result.llvm);fs.writeFileSync(out+'.wrapper.c',wrapper(result.exports,result.batch_exports,result.checked_native,result.hir?.value_abi??[],result.hir?.persistent_abi??null,{nativeStateHandle,tagSeed:result.llvm+'\0'+out}));
  fs.writeFileSync(out+'.plan.json',JSON.stringify(result.memory_plan,null,2));fs.writeFileSync(out+'.cir.json',JSON.stringify(result.cir,null,2));
  const flags=['-O'+opt,'-fno-fast-math','-ffp-contract=off','-shared','-fPIC','-DNAPI_VERSION=8','-I',headers,out+'.ll',out+'.wrapper.c','-o',out];
  if(lto)flags.push('-flto','-fuse-ld=lld','-Wl,-Bsymbolic-functions');
  if(process.platform==='darwin')flags.push('-undefined','dynamic_lookup');
  const r=spawnSync(process.env.CLANG||'clang',flags,{encoding:'utf8',timeout:120000});
  if(r.error||r.status!==0)throw Error(r.error?.message||r.stderr||'addon link failed');
  writeMetadata(result,out,'addon',{lto,specializedFacade,reuseResultBuffer,dynamicResult,lookup,fastReserve,recordArray,nativeStateHandle});
  return out;
}
