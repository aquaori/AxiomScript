import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {ts} from '../src/compiler.mjs';import {compileRegionGraph,compileGraphHIR,linkRegionGraph} from '../src/region-graph.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-grid-')),file=path.join(dir,'source.ts');
let checks=0;
const arg=x=>Object.is(x,-0)?'-0':String(x),decode=x=>/^[+-]?nan$/i.test(x)?NaN:/^-inf$/i.test(x)?-Infinity:/^\+?inf$/i.test(x)?Infinity:Number(x);
const run=(bin,args)=>spawnSync(bin,args.map(arg),{encoding:'utf8',timeout:30000,env:{...process.env,ASAN_OPTIONS:'detect_leaks=1:halt_on_error=1',UBSAN_OPTIONS:'halt_on_error=1'}});
const cases=[
 'const rows:number[][]=[[n,1],[2,3]];const a=rows[0]!;for(let i=0;i<100;i++)rows.push([i,i+1]);a.push(n,3);a.splice(1,1,8,9);let s=0;for(const row of rows){for(const x of row)s+=x;}return s+(rows[1]![n]??-5)+a.indexOf(3);',
 'const rows:number[][]=[];for(let i=0;i<130;i++){rows.push([]);for(let j=0;j<70;j++)rows[i]!.push(i+j+n);}let s=0;for(const row of rows){row.splice(n,2,1,2,3);s+=row.length;for(const x of row)s+=x;}return s;',
 'const rows:number[][]=[[1,2,3],[4,5]];const a=rows[0]!,b=rows[0]!;a.push(9);b.splice(n,1);const x=a.pop()??0;b.length=0;return a.length+x+rows[1]!.length;',
 'const rows:number[][]=[[n,0/0,-0,0,1]];const a=rows[0]!;return a.indexOf(n)*10+(a.includes(n)?100:0)+(a.includes(0/0)?1:0);',
 'const rows:number[][]=[[1,2,3,4]];const a=rows[0]!;a.splice(a.pop()??n,a.pop()??n,a.pop()??n,a.length);let s=0;for(const x of a)s=s*10+x;return s+a.length/10;',
 'const rows:number[][]=[[1],[2,3]];let s=0;for(const row of rows){if(rows.length<4)rows.push([n]);for(let x of row){if(x===2)continue;x+=1;s+=x;if(row.length<3)row.push(2);if(x===4)break;}}return s+rows.length;',
 'let s=0;for(let i=0;i<50;i++){const rows:number[][]=[[n,i],[]];rows[1]!.push(i);rows[0]!.splice(1);s+=(rows[0]![0]??0)+(rows[1]![0]??0);rows.length=0;rows.push([i]);s+=(rows[0]![0]??0);}return s;',
 'const rows:number[][]=[[1,2,3],[]];rows[1]!.push(rows[0]!.pop()??n,rows[0]!.length);rows[0]!.length=0;return (rows[1]![n]??-5)+rows[0]!.length;',
 'const rows:number[][]=[[1,2,3,4],[7,8]];let s=0;for(const x of rows[0]!){s+=x;if(x===1)rows[0]!.splice(0,n);if(x===3)break;}return s+rows[0]!.length;',
 'const rows:number[][]=[[1,2],[3,4]];for(const row of rows){for(const x of row){if(x>n)return x;}}return -1;',
 'const rows:number[][]=[];const a=rows[0]!;rows.push([n]);return rows.length;',
 'const rows:number[][]=[[1],[2]];const a=rows[0]!;return a[0]??n;'
];
const inputs=[-Infinity,-100,-3,-1,-0,0,.5,1,2,3,5,70,100,1024,NaN,Infinity,Number.MAX_VALUE];
try{
 for(const [i,body] of cases.entries()){
  const source='export function run(n:number):number{'+body+'}';fs.writeFileSync(file,source);
  const ref=(await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'))).run;
  const g=compileRegionGraph(file,{entries:['run'],nativeVectors:true,semanticAudit:true});assert.equal(g.functions.find(f=>f.exported).nativeGrids,1);
  const bin=linkRegionGraph(g,path.join(dir,'grid'+i),{entry:'run'}),san=bin+'-san';const build=run(process.env.CLANG||'clang',['-O1','-fsanitize=address,undefined',bin+'.c','-lm','-o',san]);assert.equal(build.status,0,build.stderr);
  for(const n of inputs)for(const exe of [bin,san]){const r=run(exe,[n]);assert.equal(r.status,0,r.stderr);assert(Object.is(decode(r.stdout.trim()),ref(n)),i+' '+arg(n)+' got '+r.stdout.trim()+' expected '+ref(n));checks++;}
 }
 const negatives=[
 'const rows:number[][]=[[1]];const a=rows[0]!;rows.length=0;return a.length;',
 'const rows:number[][]=[[1]];for(const a of rows){rows.length=0;}return 0;',
 'const rows:number[][]=[[1]];for(const a of rows[0]!){rows.length=0;}return 0;',
 'const rows:number[][]=[[1]];const a=rows;return a.length;',
 'const rows:number[][]=[[1]];const a=rows[0]!;rows.push(a);return a.length;',
 'const rows:number[][]=[[1]];const a=rows[0]!;const b=a;return b.length;',
 'const rows:number[][]=[[1]];rows[0]![n]=3;return 0;',
 'const rows:number[][]=[[1]];return rows[0]![n];',
 'const rows:number[][]=[[1]];rows.splice(0,1);return rows.length;',
 'const rows:number[][]=[[1]];const a=rows[0]!;const f=(x:number)=>a.length+x;return f(n);',
 'const rows:number[][]=[[1]];rows.length=2;return rows.length;',
 'const rows:number[][]=[[1]];const x=rows[0]!.splice(0,1);return x.length;',
 'const rows:number[][]=[[1]];return rows[0]===rows[0]?1:0;'
 ];
 for(const b of negatives){fs.writeFileSync(file,'export function run(n:number):number{'+b+'}');assert.throws(()=>compileRegionGraph(file,{entries:['run'],nativeVectors:true,semanticAudit:true}),b);checks++;}
 // Invalid row access never dereferences stale/undefined descriptors, even
 // when the invalid alias index would become valid after a later append.
 for(const [i,b] of ['const rows:number[][]=[[1]];return rows[n]!.length;','const rows:number[][]=[];const a=rows[0]!;rows.push([n]);return a.length;'].entries()){
  fs.writeFileSync(file,'export function run(n:number):number{'+b+'}');
  const g=compileRegionGraph(file,{entries:['run'],nativeVectors:true,semanticAudit:true}),bin=linkRegionGraph(g,path.join(dir,'guard'+i),{entry:'run'}),san=bin+'-san';
  const build=run(process.env.CLANG||'clang',['-O1','-fsanitize=address,undefined',bin+'.c','-lm','-o',san]);assert.equal(build.status,0,build.stderr);
  for(const x of [-1,1,NaN,Infinity,.5])for(const exe of [bin,san]){const r=run(exe,[x]);assert.notEqual(r.status,0);assert.match(r.stderr,/error 3/);assert(!/AddressSanitizer|runtime error:/.test(r.stderr));checks++;}
  // Forge a nonnumeric nested row operand and a grid escape: independent
  // graph replay must reject each, even when source analysis is bypassed.
  const forged=structuredClone(g.hir),f=forged.functions.find(f=>f.exported);
  const visit=x=>{if(!x||typeof x!=='object')return false;if(x.op==='grid_row_size'){x.row={op:'bool',value:true};return true;}return Object.values(x).some(v=>Array.isArray(v)?v.some(visit):visit(v));};
  assert(visit(f.body));assert.throws(()=>compileGraphHIR(forged,{semanticAudit:true}));checks++;
 }
 // A fixed nested literal passed to reference helpers must retain the
 // existing dense representation even when dynamic vectors are enabled.
 fs.writeFileSync(file,'function read(a:number[][]):number{return a[0][0]+a[1][1];}export function run(n:number):number{const rows=[[n,1],[2,3]];return read(rows)+read(rows);}');
 const fixed=compileRegionGraph(file,{entries:['run'],nativeVectors:true,denseArrays:true,referenceLoops:true,semanticAudit:true});
 assert.equal(fixed.functions.find(f=>f.exported).nativeGrids,0);
 const fixedBin=linkRegionGraph(fixed,path.join(dir,'fixed'),{entry:'run'});
 for(const n of inputs){const r=run(fixedBin,[n]);assert.equal(r.status,0,r.stderr);assert(Object.is(decode(r.stdout.trim()),(n+3)*2));checks++;}
 console.log('G24_GRIDS '+JSON.stringify({checks,fixtures:cases.length,negative:negatives.length,asanUbsan:true,scope:'closed local append-only outer vectors; independently growable scalar rows, stable checked row-index aliases; outer clear only without row aliases, no escaping identity'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
