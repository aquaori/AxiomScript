// WASM Graph has the same checked scalar entry and explicit region lifetimes
// as native Graph. The runtime uses bounded free-list storage, not a GC.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const here=path.dirname(fileURLToPath(import.meta.url));
const fail=m=>{throw Error('AXS-GRAPH-WASM: '+m);};
export function linkWasmGraph(result,out,{entry,opt='3'}={}){
 if(result.instrument||result.feedback||result.functions.some(f=>f.localGC))fail('requires explicit-lifetime uninstrumented graph');
 if(!/^[0-3]$/.test(String(opt)))fail('invalid optimization level');
 const exports=result.functions.filter(f=>f.exported&&(!entry||entry===f.name));
 if(!exports.length||exports.some(f=>['memory','__axs_graph_status'].includes(f.name)))fail('invalid or reserved export');
 out=path.resolve(out);fs.mkdirSync(path.dirname(out),{recursive:true});
 const wrappers=['\nextern void axs_graph_heap_boundary(void);','static int graph_status=0;',
  '__attribute__((export_name("__axs_graph_status"))) int axs_graph_status_get(void){return graph_status;}'];
 for(const [i,f] of exports.entries()){
  if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(f.name)||![f.ret,...f.params].every(k=>k==='num'||k==='bool'))fail('invalid scalar export');
  const params=f.params.map((k,j)=>(k==='num'?'double':'int')+' a'+j),args=f.params.map((k,j)=>k==='num'?'a'+j:'(a'+j+'!=0)'),ret=f.ret==='num'?'double':'int';
  wrappers.push('__attribute__((export_name("'+f.name+'"))) '+ret+' axs_graph_wasm_'+i+'('+params.join(',')+'){axs_graph_heap_boundary();graph_status=0;'+ret+' v=axs_graph_checked_'+f.name+'(&graph_status'+(args.length?','+args.join(','):'')+');axs_graph_heap_boundary();return v;}');
 }
 fs.writeFileSync(out+'.c',result.c+wrappers.join('\n')+'\n');
 const rem=fs.readFileSync(path.join(here,'../crates/core/src/number_rem.ll'),'utf8').replace('define internal double @axs_number_rem(','define double @fmod(');
 fs.writeFileSync(out+'.rem.ll',rem);
 const flags=['--target=wasm32','-O'+opt,'-fno-fast-math','-ffp-contract=off','-ffreestanding','-nostdlib','-I',path.join(here,'wasm-graph-include')];
 function clang(args){const r=spawnSync(process.env.CLANG||'clang',args,{encoding:'utf8',timeout:120000});if(r.error||r.status!==0)fail(r.error?.message||r.stderr||'link failed');}
 clang([...flags,'-fno-builtin','-c',path.join(here,'wasm-graph-runtime.c'),'-o',out+'.runtime.o']);
 clang([...flags,'-Wl,--no-entry','-Wl,--max-memory=134217728','-Wl,-z,stack-size=1048576',out+'.c',out+'.rem.ll',out+'.runtime.o','-o',out]);
 const spec=exports.map(({name,params,ret})=>({name,params,ret}));
 fs.writeFileSync(out+'.graph.json',JSON.stringify({functions:result.functions,exports:spec,target:'wasm',proofBoundary:result.proofBoundary,memory:'bounded explicit free-list, no GC, scalar boundary'},null,2));
 const mod=new WebAssembly.Module(fs.readFileSync(out));
 if(WebAssembly.Module.imports(mod).length)fail('unexpected WASM imports');
 const facade=['import fs from "node:fs";','const raw=(await WebAssembly.instantiate(fs.readFileSync(new URL("./"+'+JSON.stringify(path.basename(out))+',import.meta.url)))).instance.exports;'];
 for(const [i,f] of spec.entries()){
  const args=f.params.map((_,j)=>'a'+j);
  facade.push('function fn'+i+'('+args.join(',')+'){if(arguments.length!=='+args.length+f.params.map((k,j)=>'||typeof '+args[j]+'!=="'+(k==='num'?'number':'boolean')+'"').join('')+')throw new TypeError("AXS Graph argument mismatch");const v=raw['+JSON.stringify(f.name)+']('+args.join(',')+');const s=raw.__axs_graph_status();if(s)throw new Error("AXS graph error "+s);return '+(f.ret==='bool'?'v!==0':'v')+';}','export {fn'+i+' as '+f.name+'};');
 }
 fs.writeFileSync(out+'.mjs',facade.join('\n')+'\n');
 return out;
}
