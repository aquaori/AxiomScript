import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {ts} from '../src/compiler.mjs';
import {compileRegionGraph,compileGraphHIR,linkRegionGraph} from '../src/region-graph.mjs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-stable-grid-')),file=path.join(dir,'source.ts');
const source=[
 'export function orderShift(n:number):number {',
 ' const rows:number[][]=[[10,11],[20,21],[30,31]];',
 ' const keep=rows[1]!;',
 ' rows.splice(0,0,[n,1]);',
 ' rows.splice(2,0,[n+1,2]);',
 ' keep.push(99);',
 ' return (keep[0]??-1)*10000+(keep[1]??-1)*100+(keep[2]??-1)+rows.length;',
 '}',
 'export function suffixMove(n:number):number {',
 ' const rows:number[][]=[[1,2,3,4,5],[8,9]];',
 ' const keep=rows[0]!;',
 ' const suffix=keep.splice(n);',
 ' rows.splice(1,0,suffix);',
 ' keep.push(7);',
 ' let s=rows.length*1000+keep.length*100;',
 ' for(const row of rows)for(const x of row)s+=x;',
 ' return s;',
 '}',
 'export function freshInsert(n:number):number {',
 ' const rows:number[][]=[[1],[4]];',
 ' const keep=rows[1]!;',
 ' rows.splice(n,0,[2,3]);',
 ' keep.push(5);',
 ' let s=0;for(const row of rows){s=s*10+row.length;for(const x of row)s+=x;}',
 ' return s+keep.length*100;',
 '}'
].join('\n');
const inputs=[-8,-2,-1,-0,0,1,2,3,4,8,100];
const arg=x=>Object.is(x,-0)?'-0':String(x);
const decode=x=>Number(x.trim());
const run=(bin,args)=>spawnSync(bin,args.map(arg),{encoding:'utf8',timeout:30000,env:{...process.env,ASAN_OPTIONS:'detect_leaks=1:halt_on_error=1',UBSAN_OPTIONS:'halt_on_error=1'}});

let checks=0;
try{
 fs.writeFileSync(file,source);
 const js=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'));
 const graph=compileRegionGraph(file,{entries:['orderShift','suffixMove','freshInsert'],nativeVectors:true,semanticAudit:true});
 assert.equal(graph.hir.features?.stableGrid,true);checks++;
 for(const opt of ['0','3']){
  for(const name of ['orderShift','suffixMove','freshInsert']){
   const native=linkRegionGraph(graph,path.join(dir,'native-'+opt+'-'+name),{entry:name,opt});
   const san=native+'-san';
   const build=run(process.env.CLANG||'clang',['-O1','-fsanitize=address,undefined','-fno-omit-frame-pointer',native+'.c','-lm','-o',san]);
   assert.equal(build.status,0,build.stderr);checks++;
   for(const n of inputs){
    const expected=js[name](n);
    for(const exe of [native,san]){
     const r=run(exe,[n]);assert.equal(r.status,0,name+' '+opt+' '+arg(n)+' '+r.stderr);
     assert(Object.is(decode(r.stdout),expected),name+' '+opt+' '+arg(n)+' got '+r.stdout+' expected '+expected);checks+=2;
    }
   }
  }
  const wasm=linkRegionGraph(graph,path.join(dir,'graph-'+opt+'.wasm'),{target:'wasm',opt});
  const mod=new WebAssembly.Module(fs.readFileSync(wasm));assert.deepEqual(WebAssembly.Module.imports(mod),[]);checks++;
  const raw=new WebAssembly.Instance(mod).exports,sdk=await import(pathToFileURL(wasm+'.mjs').href+'?o='+opt);
  for(const name of ['orderShift','suffixMove','freshInsert'])for(const n of inputs){
   const expected=js[name](n);
   assert(Object.is(raw[name](n),expected),name+' wasm raw '+opt+' '+arg(n));assert.equal(raw.__axs_graph_status(),0);
   assert(Object.is(sdk[name](n),expected),name+' wasm sdk '+opt+' '+arg(n));checks+=3;
  }
 }
 const badOwner=structuredClone(graph.hir),bf=badOwner.functions.find(f=>f.name==='orderShift');
 let changed=false;
 const ownerWalk=x=>{if(!x||typeof x!=='object')return;if(!changed&&x.op==='grid_row_ref'){x.id+=100;changed=true;return;}for(const v of Object.values(x))if(v&&typeof v==='object')Array.isArray(v)?v.forEach(ownerWalk):ownerWalk(v);};
 ownerWalk(bf.body);assert(changed);assert.throws(()=>compileGraphHIR(badOwner,{semanticAudit:true}));checks++;
 const badMove=structuredClone(graph.hir),mf=badMove.functions.find(f=>f.name==='suffixMove');
 let move=null,parent=null,index=-1;
 const find=(xs)=>{for(let i=0;i<xs.length;i++){const x=xs[i];if(x?.op==='grid_insert_move'&&!move){move=x;parent=xs;index=i;return;}if(x?.op==='block'||x?.op==='while')find(x.body);if(x?.op==='if'){find(x.yes);find(x.no);}}};
 find(mf.body);assert(move);parent.splice(index+1,0,structuredClone(move));
 assert.throws(()=>compileGraphHIR(badMove,{semanticAudit:true}));checks++;
 const z={op:'num',bits:'0000000000000000'};
 const badCrossOwner={version:1,features:{stableGrid:true},functions:[{name:'run',exported:true,params:[],ret:'num',body:[
  {op:'grid_init',id:0,rows:[[z]]},{op:'grid_init',id:1,rows:[[z]]},
  {op:'let',id:2,mutable:false,value:{op:'grid_row_ref',id:0,index:z}},
  {op:'let',id:3,mutable:false,value:{op:'grid_row_size',id:1,ref:{op:'var',id:2}}},
  {op:'return',value:{op:'var',id:3}}
 ]}],inline_functions:[]};
 assert.throws(()=>compileGraphHIR(badCrossOwner,{semanticAudit:true}),/owner mismatch|resolved kind mismatch|invalid/);checks++;
 const badClearLifetime={version:1,features:{stableGrid:true},functions:[{name:'run',exported:true,params:[],ret:'num',body:[
  {op:'grid_init',id:0,rows:[[z]]},
  {op:'let',id:1,mutable:false,value:{op:'grid_row_ref',id:0,index:z}},
  {op:'grid_clear',id:0},
  {op:'return',value:z}
 ]}],inline_functions:[]};
 assert.throws(()=>compileGraphHIR(badClearLifetime,{semanticAudit:true}),/clear invalidates|lifetime|row reference/);checks++;
 console.log('G26_STABLE_GRID '+JSON.stringify({checks,targets:['native O0/O3','wasm O0/O3'],sanitizers:['ASan','UBSan','LSan'],scope:'slot+epoch stable row identity, arbitrary fresh insertion, suffix exclusive move, order-shift aliases, independent HIR owner/lifetime rejection'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
