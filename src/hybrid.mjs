// Explicit hybrid boundary. Unsupported ECMAScript semantics remain in
// the host JS engine, not silently counted as native compilation.
// Native kernels are opt-in, scalar-only, pure, nonrecursive functions.
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {compileIR} from './axs.mjs';
import {linkAddon} from './addon.mjs';
const require=createRequire(import.meta.url);
function verifyPure(hir){
 const allowed=new Set(['num','bool','var','unary','binary','conditional','call','let','assign','if','block','while','return','break','continue']);
 function walk(x){if(!x||typeof x!=='object')return;if(x.op&&!allowed.has(x.op))throw Error('hybrid scalar kernel rejects '+x.op);for(const v of Object.values(x))if(typeof v==='object')Array.isArray(v)?v.forEach(walk):walk(v);}
 for(const f of hir.functions)walk(f.body);
 if(hir.inline_functions?.length||hir.value_abi?.length)throw Error('hybrid only supports ordinary scalar functions');
}
export function buildHybridKernel(file,out,{entry='run',scalarInline=true,opt='3'}={}){
 const result=compileIR(file,{entries:[entry],scalarInline});verifyPure(result.hir);
 const f=result.exports.find(f=>f.name===entry);
 if(!f||!['num','bool'].includes(f.ret)||f.params.some(x=>!['num','bool'].includes(x)))throw Error('hybrid scalar ABI only');
 const binary=linkAddon(result,path.resolve(out),{opt});
 fs.writeFileSync(binary+'.hybrid.json',JSON.stringify({version:1,entry,params:f.params,return:f.ret,dependencies:result.hir.dependencies,scope:'explicit pure scalar native kernel; all other JS is host-executed'},null,2)+'\n');
 return binary;
}
export function bindHybridKernel(binary,fallback,{trainingProfile,minNativeFraction=.8}={}){
 if(typeof fallback!=='function')throw Error('explicit original JS fallback required');
 const meta=JSON.parse(fs.readFileSync(binary+'.hybrid.json','utf8')),native=require(path.resolve(binary))[meta.entry];
 if(!Number.isFinite(minNativeFraction)||minNativeFraction<0||minNativeFraction>1)throw Error('invalid native fraction');
 const enabled=!trainingProfile||Number.isSafeInteger(trainingProfile.native)&&Number.isSafeInteger(trainingProfile.host)&&trainingProfile.native>=0&&trainingProfile.host>=0&&trainingProfile.native+trainingProfile.host>0&&trainingProfile.native/(trainingProfile.native+trainingProfile.host)>=minNativeFraction;
 const stats={native:0,host:0,types:{},enabled};
 const fn=function(...args){
  const valid=args.length===meta.params.length&&args.every((v,i)=>typeof v===(meta.params[i]==='num'?'number':'boolean'));
  const key=args.map(x=>typeof x).join(',');if(Object.keys(stats.types).length<64||Object.hasOwn(stats.types,key))stats.types[key]=(stats.types[key]||0)+1;
  if(enabled&&valid){stats.native++;return native(...args);}
  stats.host++;return Reflect.apply(fallback,this,args);
 };
 return {fn,stats,meta};
}
