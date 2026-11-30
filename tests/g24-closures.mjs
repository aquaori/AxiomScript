import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createRequire} from 'node:module';import {spawnSync} from 'node:child_process';
import {ts} from '../src/compiler.mjs';import {compileIR,linkIR,invoke} from '../src/axs.mjs';import {linkAddon} from '../src/addon.mjs';
import {compileRegionGraph,linkRegionGraph} from '../src/region-graph.mjs';
const require=createRequire(import.meta.url),dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-g24-closure-')),file=path.join(dir,'src.ts');
const inputs=[-Infinity,-1e100,-5,-3,-1,-0,0,Number.MIN_VALUE,.5,1,2,3,4,7,21,128,1e100,Infinity,NaN];
let seed=0xd3e77821;for(let i=0;i<256;i++){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;inputs.push((seed>>>0)%1000/17-30);}
const sources=[
 'export function run(n:number):number{let x=n,c=0;const f=(v:number):boolean=>{if(v===0)return false;const q=v*2;x+=q;c++;return x>0;};const read=(v:number)=>x+v;const b=f(2)&&f(-3);return read(7)+c*100+(b?1000:0);}',
 'export function run(n:number):number{const f=(v:number):number=>{let r=v; if(r>0){r*=2;return r;} return r-1;};return f(n)+f(n+1);}',
 'export function run(n:number):number{let x=n;const f=(a:number):number=>{x+=a;return x;};const g=(a:number)=>x+a;return f(f(1))+g(2)+f(3);}',
 'export function run(n:number):number{let x=n;const f=(v:number):number=>{if(v>0){x+=v;return x;}else{const t=v*v;x-=t;}x+=1;return x;};const y=n>0?f(4):f(-2);return y+x;}',
 'export function run(n:number):number{let x=n,b=true;const f=(v:number):boolean=>{b=!b;x+=v;return b;};const q=f(1)||f(2);const r=f(3)&&f(4);return x+(q?100:0)+(r?1000:0)+(b?10000:0);}',
 'export function run(n:number):number{const f=(v:number):number=>{n+=v;return n;};return f(1)+f(2)+n;}',
 'export function run(n:number):number{let x=n,s=0;const f=(v:number):number=>{x+=v;return x;};for(let i=0;i<10;i++){if(i%3===0)continue;s+=f(i);if(i===7)break;}return x+s;}',
 'export function run(n:number):number{let s=n;for(let i=0;i<8;i++){let x=i+n;const f=(v:number):number=>{x+=v;return x;};s+=f(1)+f(2)+x;}return s;}',
 'export function run(n:number):number{let x=n;const r=(v:number)=>x+v;const f=(v:number):number=>{x+=v;return x;};const a=r(f(3));x-=1;return a+r(7)+x;}',
 'export function run(n:number):number{let x=n;const f=(v:number):number=>{if(v>0){if(x>0)return x; x-=v;}else{x+=1;return x;}const y=x+v;return y*y;};return f(1)+f(-2)+x;}',
 'export function run(n:number):number{let x=n;const f=(x:number):number=>{x+=2;return x;};const g=(v:number):number=>{x+=v;return x;};return f(g(3))+x;}',
 'export function run(n:number):number{let x=n;const f=(v:number):number=>{if(v===0)return -0; x+=v;return x;};return f(n);}',
];
let cirChecks=0,graphChecks=0;
try{
 for(const [i,source] of sources.entries()){
  fs.writeFileSync(file,source);
  const js=(await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText).toString('base64'))).run;
  const opts={entries:['run'],semanticAudit:true,joint:true,scalarInline:true};
  const c=compileIR(file,opts),w=compileIR(file,{...opts,target:'wasm'});invoke(['--verify-cir'],JSON.stringify(c.cir));assert.deepEqual(c.cir,w.cir);
  const native=require(linkAddon(c,path.join(dir,'native'+i+'.node'),{opt:'3'})).run;
  const wasm=(await WebAssembly.instantiate(fs.readFileSync(linkIR(w,path.join(dir,'out'+i+'.wasm'),{target:'wasm',opt:'3'})))).instance.exports.run;
  for(const x of inputs){const expected=js(x);for(const [name,f] of [['native',native],['wasm',wasm]]){assert(Object.is(f(x),expected),name+' fixture '+i+' input '+x+' expected '+expected+' got '+f(x));cirChecks++;}}
  const g=compileRegionGraph(file,{entries:['run'],semanticAudit:true,referenceLoops:true});
  const exe=linkRegionGraph(g,path.join(dir,'graph'+i),{entry:'run'}),san=exe+'-san';
  const build=spawnSync(process.env.CLANG||'clang',['-O1','-fsanitize=address,undefined',exe+'.c','-lm','-o',san],{encoding:'utf8'});assert.equal(build.status,0,build.stderr);
  for(const x of inputs.slice(0,19))for(const bin of [exe,san]){
   const r=spawnSync(bin,[Object.is(x,-0)?'-0':String(x)],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);
   const got=Number(r.stdout.trim().replace(/^(-?)inf$/,'$1Infinity').replace(/^-?nan$/i,'NaN'));assert(Object.is(got,js(x)),'graph fixture '+i+' input '+x+' got '+got+' expected '+js(x));graphChecks++;
  }
 }
 const negative=[
 'export function run(n:number):number{let x=n;const f=(v:number):number=>{x+=v;return x;};const g=f;return g(1);}',
 'export function run(n:number):number{let x=n;const f=(v:number):number=>{x+=v;return x;};const g=(v:number)=>f(v);return g(1);}',
 'export function run(n:number):number{const a={x:n};const f=(v:number):number=>{a.x+=v;return a.x;};return f(1);}',
 'export function run(n:number):number{const f=(v:number):number=>{x+=v;return x;};const y=f(1);let x=n;return y+x;}',
 'export function run(n:number):number{let x=n;const f=(v:number):number=>{while(v>0){v-=1;x+=v;}return x;};return f(1);}',
 ];
 for(const source of negative){fs.writeFileSync(file,source);assert.throws(()=>compileIR(file,{entries:['run'],semanticAudit:true}));}
 console.log('G24_CLOSURES '+JSON.stringify({cirChecks,graphChecks,negative:negative.length,fixtures:sources.length,scope:'nonescaping scalar capture cells with structured block returns; verified CIR/Graph, no arbitrary function values or nested closure calls'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
