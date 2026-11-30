import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {ts} from '../src/compiler.mjs';
import {compileIR,linkIR} from '../src/axs.mjs';
import {linkAddon} from '../src/addon.mjs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-scene-stroke-projection-'));
const repo=path.resolve('build/aevia-project');
const config=path.join(repo,'apps/frontend/tsconfig.json');
const stroke=path.join(repo,'apps/frontend/src/scene/strokeCompiler.ts');
const raster=path.join(repo,'apps/frontend/src/service/strokeRasterizer.ts');
const require=createRequire(import.meta.url);
let checks=0;

function exactPrivateOracle(file,name){
  const source=fs.readFileSync(file,'utf8');
  const sf=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  const node=sf.statements.find(n=>
    (ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&d.name.text===name)) ||
    (ts.isFunctionDeclaration(n)&&n.name?.text===name)
  );
  assert(node,'missing original helper '+name);
  const text=source.slice(node.getFullStart(),node.getEnd())+'\nexport {'+name+'};';
  const js=ts.transpileModule(text,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
  return import('data:text/javascript;base64,'+Buffer.from(js).toString('base64')).then(m=>m[name]);
}
function sameRecord(actual,expected,label){
  assert.deepEqual(Object.keys(actual),Object.keys(expected),label+' keys');
  for(const k of Object.keys(expected)){assert(Object.is(actual[k],expected[k]),label+'.'+k+': '+String(actual[k])+' != '+String(expected[k]));checks++;}
}
try{
  const base={projectRoot:repo,projectConfig:config,semanticAudit:true,scalarInline:true,joint:true,boundedMaps:true,narrowArrays:true};
  const nativeIR=compileIR(stroke,{...base,entries:['boundsOf'],valueEntries:['boundsOf']});
  const wasmIR=compileIR(stroke,{...base,entries:['boundsOf'],valueEntries:['boundsOf'],target:'wasm'});
  assert.deepEqual(wasmIR.cir,nativeIR.cir);checks++;
  assert.deepEqual(nativeIR.hir.value_abi,[{name:'boundsOf',params:[{kind:'rest_num'}],ret:'bool',output:{kind:'record',fields:[
    {name:'minX',kind:'num'},{name:'minY',kind:'num'},{name:'maxX',kind:'num'},{name:'maxY',kind:'num'},{name:'width',kind:'num'},{name:'height',kind:'num'}
  ],nullable:false}}]);checks++;
  const nativePath=linkAddon(nativeIR,path.join(dir,'bounds.node'),{opt:process.env.AXS_OWNED_OPT??'3',specializedFacade:true});
  const native=(await import(pathToFileURL(nativePath+'.mjs').href)).boundsOf;
  const genericPath=linkAddon(nativeIR,path.join(dir,'bounds-generic.node'),{opt:process.env.AXS_OWNED_OPT??'3'});
  const generic=(await import(pathToFileURL(genericPath+'.mjs').href)).boundsOf;
  const wasmPath=linkIR(wasmIR,path.join(dir,'bounds.wasm'),{target:'wasm',opt:process.env.AXS_OWNED_OPT??'3'});
  const wasmModule=new WebAssembly.Module(fs.readFileSync(wasmPath));
  assert.equal(WebAssembly.Module.imports(wasmModule).length,0);checks++;
  const wasm=(await import(pathToFileURL(wasmPath+'.mjs').href)).boundsOf;
  const oracle=await exactPrivateOracle(stroke,'boundsOf');

  const cases=[
    [],[5],[5,7],[5,7,-2],[5,7,-2,9],[0,-0,-0,0],
    [NaN,1,2,3],[1,NaN,2,3],[Infinity,-Infinity,-Infinity,Infinity],
    [Number.MAX_VALUE,-Number.MAX_VALUE,Number.MIN_VALUE,-Number.MIN_VALUE],
    Array.from({length:4097},(_,i)=>(i%2?-(i+0.25):i+0.5))
  ];
  let seed=0x5a17b4c3;
  const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)/4294967296;};
  for(let n=0;n<128;n++){const len=n%23;cases.push(Array.from({length:len},()=>rand()*2000-1000));}
  for(const xs of cases){
    const expected=oracle(...xs);
    sameRecord(native(...xs),expected,'native bounds '+xs.length);
    sameRecord(generic(...xs),expected,'generic native bounds '+xs.length);
    sameRecord(wasm(...xs),expected,'wasm bounds '+xs.length);
  }
  for(const bad of [['1'],[1,'2'],[1,null],[undefined],[{}],[Symbol('x')]]){
    assert.throws(()=>native(...bad),TypeError);assert.throws(()=>generic(...bad),TypeError);assert.throws(()=>wasm(...bad),TypeError);checks+=3;
  }

  const widthNativeIR=compileIR(raster,{...base,entries:['getStrokeWidthBounds'],valueEntries:['getStrokeWidthBounds']});
  const widthWasmIR=compileIR(raster,{...base,entries:['getStrokeWidthBounds'],valueEntries:['getStrokeWidthBounds'],target:'wasm'});
  assert.deepEqual(widthWasmIR.cir,widthNativeIR.cir);checks++;
  const widthNativePath=linkAddon(widthNativeIR,path.join(dir,'width.node'),{opt:process.env.AXS_OWNED_OPT??'3',specializedFacade:true});
  const widthNative=(await import(pathToFileURL(widthNativePath+'.mjs').href)).getStrokeWidthBounds;
  const widthWasmPath=linkIR(widthWasmIR,path.join(dir,'width.wasm'),{target:'wasm',opt:process.env.AXS_OWNED_OPT??'3'});
  assert.equal(WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(widthWasmPath))).length,0);checks++;
  const widthWasm=(await import(pathToFileURL(widthWasmPath+'.mjs').href)).getStrokeWidthBounds;
  const widthOracle=await exactPrivateOracle(raster,'getStrokeWidthBounds');
  for(const n of [-Infinity,-Number.MAX_VALUE,-100,-1,-0,0,0.01,0.5,1,2.5,3,100,Number.MAX_VALUE,Infinity,NaN]){
    const expected=widthOracle(n);
    sameRecord(widthNative(n),expected,'native width '+String(n));
    sameRecord(widthWasm(n),expected,'wasm width '+String(n));
  }

  const genericFile=path.join(dir,'generic-rest.ts');
  fs.writeFileSync(genericFile,'export function sum(scale:number,...xs:number[]):number{let total=0;for(let i=0;i<xs.length;i+=1)total+=(xs[i]??0)*scale;return total;}');
  const genericOptions={projectRoot:dir,entries:['sum'],valueEntries:['sum'],semanticAudit:true,scalarInline:true,joint:true};
  const genericIR=compileIR(genericFile,genericOptions),genericWIR=compileIR(genericFile,{...genericOptions,target:'wasm'});
  assert.deepEqual(genericWIR.cir,genericIR.cir);checks++;
  const genericNativePath=linkAddon(genericIR,path.join(dir,'generic-rest.node'),{opt:process.env.AXS_OWNED_OPT??'3',specializedFacade:true});
  const genericNative=(await import(pathToFileURL(genericNativePath+'.mjs').href)).sum;
  const genericWasmPath=linkIR(genericWIR,path.join(dir,'generic-rest.wasm'),{target:'wasm',opt:process.env.AXS_OWNED_OPT??'3'});
  assert.equal(WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(genericWasmPath))).length,0);checks++;
  const genericWasm=(await import(pathToFileURL(genericWasmPath+'.mjs').href)).sum;
  for(const [scale,xs] of [[2,[]],[2,[1,2,3]],[-0,[1,-2,3]],[NaN,[1,2]],[Infinity,[0,1]]]){
    const expected=xs.reduce((a,x)=>a+x*scale,0);
    assert(Object.is(genericNative(scale,...xs),expected));assert(Object.is(genericWasm(scale,...xs),expected));checks+=2;
  }
  for(const bad of [
    'export function run(...xs:number[]):number{xs[0]=1;return 0;}',
    'export function run(...xs:number[]):number{return xs[0]!;}',
    'export function run(...xs:number[]):number[]{return xs;}',
    'export function run(...xs:string[]):number{return xs.length;}'
  ]){
    fs.writeFileSync(genericFile,bad);assert.throws(()=>compileIR(genericFile,{projectRoot:dir,entries:['run'],valueEntries:['run'],semanticAudit:true}));checks++;
  }
  console.log('G26_SCENE_STROKE_PROJECTION '+JSON.stringify({checks,boundsCases:cases.length,widthCases:15,scope:'original strokeCompiler boundsOf numeric rest + strokeRasterizer getStrokeWidthBounds; generic final numeric-rest read-only snapshot; exact Native/WASM logical ABI; zero WASM imports'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
