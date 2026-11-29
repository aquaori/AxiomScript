import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {compile,ts} from '../src/compiler.mjs';
import {verifyCertificate} from '../src/certificate.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-test-'));
const source=path.join(root,'examples/graph.ts');
const run=(cmd,args)=>{const p=spawnSync(cmd,args,{encoding:'utf8'});if(p.error||p.status!==0)throw Error(`${cmd} ${args.join(' ')}\n${p.error||p.stderr||p.stdout}`);return p.stdout.trim();};
const clang=process.env.CLANG||'clang';
const cli=path.join(root,'src/cli.mjs');
const js=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(fs.readFileSync(source,'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext}}).outputText).toString('base64'));
const cases=[];
for(const x of [-10,-0,0,0.1,5,100,1e100]){
  for(const name of ['cycle','identity','distinct','reassigned'])cases.push([name,[x]]);
  for(const flag of [true,false])for(const name of ['frontier','detached'])cases.push([name,[flag,x]]);
  for(const y of [-2,-0,0,3])for(const name of ['numeric','divide'])cases.push([name,[x,y]]);
}
let nativeChecks=0, wasmChecks=0, sanitizerChecks=0, rejected=0;
try{
  const native=compile(source), wasm=compile(source,{target:'wasm'});
  assert(native.certificates.some(c=>c.drop.length>=2&&c.edges.some(([u,v])=>c.edges.some(([a,b])=>a===v&&b===u))));
  assert.deepEqual(native.certificates,wasm.certificates);
  for(const c of native.certificates)assert(verifyCertificate(c));
  const tampered={allocated:[0,1],roots:[0],keep:[0],drop:[1],edges:[[0,1]]};assert.throws(()=>verifyCertificate(tampered));rejected++;
  assert.throws(()=>verifyCertificate({...tampered,roots:[],keep:[0],drop:[0,1]}));rejected++;
  assert.throws(()=>verifyCertificate({...tampered,roots:[],keep:[0],drop:[1,1],edges:[]}));rejected++;
  const exe=path.join(dir,process.platform==='win32'?'native.exe':'native');
  const cFile=path.join(dir,'native.c');
  const dispatch=native.exports.map(f=>`if (!strcmp(argv[1], "${f.name}") && argc == ${f.paramKinds.length+2}) { printf("%.17g\\n", (double)axs_fn_${f.name}(${f.paramKinds.map((k,i)=>k==='bool'?`(strtod(argv[${i+2}],0)!=0.0)`:`strtod(argv[${i+2}],0)`).join(',')})); return 0; }`).join('\n');
  fs.writeFileSync(cFile,native.c+'\n#include <stdio.h>\n#include <string.h>\nint main(int argc,char **argv){if(argc<2)return 2;\n'+dispatch+'\nreturn 2;}\n');
  run(clang,['-std=c11','-O2','-fno-fast-math','-ffp-contract=off',cFile,'-o',exe]);
  const wasmFile=path.join(dir,'graph.wasm');run(process.execPath,[cli,'build',source,'--target','wasm','--out',wasmFile]);
  const {module,instance}=await WebAssembly.instantiate(fs.readFileSync(wasmFile));assert.deepEqual(WebAssembly.Module.imports(module),[]);
  const normalize=s=>/^[-+]?nan$/i.test(s)?NaN:/^\+?inf(?:inity)?$/i.test(s)?Infinity:/^-inf(?:inity)?$/i.test(s)?-Infinity:Number(s);
  const arg=x=>typeof x==='boolean'?String(Number(x)):Object.is(x,-0)?'-0':String(x);
  const expected=(name,args)=>{const v=js[name](...args);return typeof v==='boolean'?Number(v):v;};
  for(const [name,args] of cases){const exp=expected(name,args);assert(Object.is(normalize(run(exe,[name,...args.map(arg)])),exp),`native ${name}(${args})`);nativeChecks++;assert(Object.is(instance.exports[name](...args.map(x=>typeof x==='boolean'?Number(x):x)),exp),`wasm ${name}(${args})`);wasmChecks++;}
  if(process.env.AXS_SANITIZE==='1'){
    const san=path.join(dir,'san');run(clang,['-std=c11','-O0','-g','-fsanitize=address,undefined','-fno-omit-frame-pointer',cFile,'-o',san]);
    for(const [name,args] of cases){assert(Object.is(normalize(run(san,[name,...args.map(arg)])),expected(name,args)));sanitizerChecks++;}
  }
  const bad=[
    'export function f(x:number):number { while(x>0){x=x-1;} return x; }',
    'export function f(x:number):number { return Math.sqrt(x); }',
    'export function f(x:number):number { const a={x}; return a["x"]; }',
    'export function f(x:number):number { const a={get x(){return x}}; return a.x; }',
    'export function f(x:number):number { return (x as any); }',
    'export function f(x:number):number { return x+"a"; }',
    'export function f(x:number):number { const a={__proto__:null,x};return a.x; }',
    'export function f(x:number):number { if(x>0){return x;}return 0; }',
  ];
  for(let i=0;i<bad.length;i++){const f=path.join(dir,`bad${i}.ts`);fs.writeFileSync(f,bad[i]);assert.throws(()=>compile(f,{budget:i===bad.length-1?1:256}));rejected++;}
  const cliExe=path.join(dir,'cli-native');run(process.execPath,[cli,'build',source,'--entry','cycle','--out',cliExe]);assert.equal(run(cliExe,['5']),'10');
  const result={nativeChecks,wasmChecks,sanitizerChecks,rejected,certificateCount:native.certificates.length,compiledPaths:native.stats.paths,wasmBytes:fs.statSync(wasmFile).size,wasmImports:0};
  console.log(JSON.stringify(result,null,2));
  if(process.env.AXS_TEST_REPORT)fs.writeFileSync(process.env.AXS_TEST_REPORT,JSON.stringify(result,null,2)+'\n');
} finally {fs.rmSync(dir,{recursive:true,force:true});}
