import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {spawnSync} from 'node:child_process';import {buildSDK} from '../src/sdk.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-sdk-platform-')),file=path.join(dir,'kernel.ts');
function run(bin,args){const r=spawnSync(bin,args,{encoding:'utf8',timeout:120000});assert.equal(r.status,0,r.stderr||String(r.error));return r.stdout.trim();}
try{
 fs.writeFileSync(file,'export function run(x:number,y:number):number{return x*y+3*x-2;}');
 const out=path.join(dir,'sdk'),r=buildSDK(file,out,{entries:['run']});assert(r.batches[0].soa);
 const source='#include "axs_sdk.h"\n#include <assert.h>\nint main(void){double v=0,a[4]={0,1,2,3},b[4]={4,5,6,7},o[4]={0};assert(axs_sdk_abi_version()==1);assert(axs_sdk_run(3,7,&v)==0&&v==28);assert(axs_sdk_run_soa(a,4,b,4,o,4)==0);for(int i=0;i<4;i++)assert(o[i]==a[i]*b[i]+3*a[i]-2);assert(axs_sdk_run_soa(a,4,b,4,a,4)==AXS_BAD_ARGUMENT);return 0;}\n',c=path.join(dir,'consumer.c');fs.writeFileSync(c,source);
 const windows=process.platform==='win32',exe=path.join(dir,'consumer'+(windows?'.exe':'')),clang=process.env.CLANG||'clang';
 run(clang,['-I',out,c,path.join(out,'libaxs.a'),...(windows?[]:['-lm']),'-o',exe]);run(exe,[]);
 const shared=path.join(out,windows?'axs.dll':process.platform==='darwin'?'libaxs.dylib':'libaxs.so');
 assert(fs.statSync(shared).size>0);
 if(windows){
  const d=path.join(dir,'dll-consumer.c');fs.writeFileSync(d,'#include <windows.h>\n#include <stdint.h>\n#include <assert.h>\ntypedef int32_t (*fn)(double,double,double*);int main(int argc,char**argv){assert(argc==2);HMODULE h=LoadLibraryA(argv[1]);assert(h);fn f=(fn)GetProcAddress(h,"axs_sdk_run");assert(f);double v=0;assert(f(3,7,&v)==0&&v==28);FreeLibrary(h);return 0;}');run(clang,[d,'-o',exe]);run(exe,[shared]);
 }else{run(clang,['-I',out,c,shared,'-Wl,-rpath,'+out,'-lm','-o',exe]);run(exe,[]);}
 const cross={};
 if(process.platform==='linux'){
  for(const triple of ['aarch64-linux-gnu','aarch64-linux-android24','arm64-apple-ios15.0','arm64-apple-ios15.0-simulator']){
   const out=path.join(dir,triple),meta=buildSDK(file,out,{triple}),obj=fs.readFileSync(path.join(out,'kernel.o'));
   if(triple.includes('apple')){assert.equal(obj.readUInt32LE(0),0xfeedfacf);assert.equal(obj.readUInt32LE(4),0x0100000c);}else{assert.equal(obj.readUInt16LE(18),183);}
   cross[triple]={archive:meta.artifacts[0].bytes,executed:false};
   if(triple==='aarch64-linux-gnu'&&process.env.AXS_QEMU_TEST==='1'){
    const bin=path.join(dir,'arm-consumer');run('aarch64-linux-gnu-gcc',['-static','-I',out,c,path.join(out,'libaxs.a'),'-lm','-o',bin]);run('qemu-aarch64',[bin]);cross[triple].executed=true;
   }
  }
 }
 console.log('G14_PLATFORM '+JSON.stringify({platform:process.platform,arch:process.arch,static:true,shared:true,cAbi:true,soa:true,cross}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
