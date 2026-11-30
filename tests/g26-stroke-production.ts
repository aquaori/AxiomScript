import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {compileReadOnlyGraph,linkReadOnlyGraph,emitReadOnlyGraph} from '../src/readonly-graph.mjs';
import {verifyReadOnlyHIR} from '../src/readonly-graph-hir.mjs';
import {encodeReadOnlySnapshot,decodeRegionResult} from '../src/readonly-graph-abi.mjs';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-stroke-prod-'));
const root=path.resolve('build/aevia-project');
const file=path.join(root,'apps/frontend/src/scene/strokeCompiler.ts');
const cfg=path.join(root,'apps/frontend/tsconfig.json');
const manifest=JSON.parse(fs.readFileSync('benchmarks/aevia/scene-manifest.json','utf8'));
const git=(...args)=>{const r=spawnSync('git',['-C',root,...args],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
assert.equal(git('rev-parse','HEAD'),manifest.commit);assert.equal(git('status','--porcelain','--untracked-files=no'),'');
for(const rel of [manifest.directory+'/strokeCompiler.ts','apps/frontend/src/service/strokeRasterizer.ts']){const b=fs.readFileSync(path.join(root,rel));assert.equal(createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex'),git('rev-parse','HEAD:'+rel));}
const esbuild=createRequire(path.join(root,'package.json'))('esbuild');
const oracle=await import('data:text/javascript;base64,'+Buffer.from(esbuild.buildSync({entryPoints:[file],bundle:true,write:false,platform:'node',format:'esm',tsconfig:cfg,target:'node22',logLevel:'silent'}).outputFiles[0].text).toString('base64'));
const {compileStrokeSample:oracleCompile,finishCompiledStroke:oracleFinish}=oracle;
let checks=0;

const style=(size=3)=>({color:'#123456',size,strokePattern:'solid',opacity:1});
const order=(lamport=1,sourceIndex=0,subIndex=0)=>({lamport,opId:'op-'+lamport,sourceIndex,subIndex});
const input=(i,prev=undefined,tool='pen',pressure=.5)=>({
  elementId:'el-'+i,elementRevision:i+1,pageId:7,
  descriptor:{elementKind:'path',toolId:tool,recipeId:'stroke',style:style(2.5+i*.25)},
  point:{x:(i-2)*.125,y:(3-i)*.2,p:pressure,lamport:i+10},
  order:order(i+10,i,0),sourceIndex:i,...(prev===undefined?{}:{previousState:prev})
});
function same(a,b,path='root',seen=new Map()){
  if(typeof a!=='object'||a===null||typeof b!=='object'||b===null){assert(Object.is(a,b),path+': '+String(a)+' != '+String(b));checks++;return;}
  if(seen.get(a)===b)return;seen.set(a,b);
  assert.equal(Array.isArray(a),Array.isArray(b),path+' array');checks++;
  const ak=Reflect.ownKeys(a),bk=Reflect.ownKeys(b);assert.deepEqual(ak,bk,path+' keys');checks++;
  for(const k of ak)same(a[k],b[k],path+'.'+String(k),seen);
}
function cloneInput(x){
  const prev=x.previousState;
  const y={...x,descriptor:{...x.descriptor,style:{...x.descriptor.style}},point:{...x.point},order:{...x.order}};
  if(prev!==undefined)y.previousState={...prev,lastOrder:{...prev.lastOrder}};
  return y;
}
try{
  const result=compileReadOnlyGraph(file,{entries:['compileStrokeSample','finishCompiledStroke'],owned:true,inoutRecords:true,projectRoot:root,projectConfig:cfg});
  assert.equal(result.hir.kind,'owned-call-graph-inout');checks++;
  assert.match(result.proof.ownership,/shadow\/writeback/);checks++;
  const targets=[];
  for(const target of ['native','wasm'])for(const opt of ['0','3']){
    const out=path.join(dir,'stroke-'+target+'-O'+opt+(target==='native'?'.node':'.wasm'));
    const linked=linkReadOnlyGraph(result,out,{target,opt});
    if(target==='wasm'){const imports=WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(linked)));assert.equal(imports.length,0);checks++;}
    targets.push({name:target+'-O'+opt,mod:await import(pathToFileURL(linked+'.mjs').href+'?'+Date.now()+Math.random())});
  }

  const firstCases=[
    input(0,undefined,'pen',0),input(1,undefined,'eraser',1),input(2,undefined,'highlighter',.2),
    input(3,undefined,'pen',NaN),input(4,undefined,'pen',Infinity),input(5,undefined,'pen',-0)
  ];
  for(const src of firstCases){
    const expectInput=cloneInput(src),expected=oracleCompile(expectInput);
    for(const t of targets){
      const actualInput=cloneInput(src),actual=t.mod.compileStrokeSample(actualInput);
      same(actual,expected,t.name+'.first');
      assert.notEqual(actual.state,actualInput);checks++;
      assert.equal(actual.state.lastOrder,actualInput.order);checks++;
      assert.equal(actual.atoms[0].order,actualInput.order);checks++;
      assert.equal(actual.atoms[0].style,actualInput.descriptor.style);checks++;
    }
  }

  for(let i=0;i<16;i++){
    const seed=input(i,undefined,i%5===0?'eraser':'pen',(i%7)/6);
    const e0=oracleCompile(cloneInput(seed)).state;
    const expectedPrev={...e0,lastOrder:{...e0.lastOrder}};
    const expectedInput=input(i+1,expectedPrev,seed.descriptor.toolId,(i%9)/8);
    const expected=oracleCompile(expectedInput);
    for(const t of targets){
      const prev={...e0,lastOrder:{...e0.lastOrder}};
      const actualInput=input(i+1,prev,seed.descriptor.toolId,(i%9)/8);
      const actual=t.mod.compileStrokeSample(actualInput);
      same(actual,expected,t.name+'.next'+i);
      assert.equal(actual.state,prev);checks++;
      assert.equal(actual.state,actualInput.previousState);checks++;
      assert.equal(actual.state.lastOrder,actualInput.order);checks++;
      assert.equal(actual.atoms[0].order,actualInput.order);checks++;
      assert.equal(actual.atoms[0].style,actualInput.descriptor.style);checks++;
      same(prev,expectedPrev===expected.state?expectedPrev:expected.state,t.name+'.prev'+i);
    }
  }

  const finishStates=[
    null,undefined,
    {...oracleCompile(input(1)).state,finished:true},
    {...oracleCompile(input(1)).state,pointCount:1,finished:false},
    (()=>{const a=oracleCompile(input(1)).state;return oracleCompile(input(2,a)).state;})()
  ];
  for(const st of finishStates){
    const expState=st&&{...st,lastOrder:{...st.lastOrder}};
    const eIn={elementId:'finish',elementRevision:9,pageId:7,descriptor:{elementKind:'path',toolId:'pen',recipeId:'stroke',style:style(4)},state:expState};
    const expected=oracleFinish(eIn);
    for(const t of targets){
      const state=st&&{...st,lastOrder:{...st.lastOrder}};
      const aIn={elementId:'finish',elementRevision:9,pageId:7,descriptor:{elementKind:'path',toolId:'pen',recipeId:'stroke',style:style(4)},state};
      const actual=t.mod.finishCompiledStroke(aIn);
      same(actual,expected,t.name+'.finish');
      if(state&&state.pointCount>1&&!st.finished){assert.equal(state.finished,true);checks++;assert.equal(actual[0].style,aIn.descriptor.style);checks++;assert.notEqual(actual[0].order,state.lastOrder);checks++;}
    }
  }

  for(const t of targets){
    const first=t.mod.compileStrokeSample(input(0));
    const frozen={...first.state};Object.defineProperty(frozen,'x',{value:frozen.x,writable:false,enumerable:true,configurable:true});
    const bad=input(1,frozen);
    assert.throws(()=>t.mod.compileStrokeSample(bad),/readonly|inout|record/i);checks++;
    const sealed=input(1,{...first.state,lastOrder:{...first.state.lastOrder}});Object.preventExtensions(sealed.previousState);
    assert.throws(()=>t.mod.compileStrokeSample(sealed),/inout|record/i);checks++;
  }
  // Template numeric interpolation is admitted only for safe integer source indexes.
  for(const t of targets){const a=input(1);a.sourceIndex=1.5;assert.throws(()=>t.mod.compileStrokeSample(a),/rejected|type|bound|region/i);checks++;}

  // A malicious packet must not cause a partial write or alias an imported patch.
  const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
  const str=s=>Buffer.concat([u32(s.length),Buffer.from(s,'utf16le')]);
  const record=(id,k)=>Buffer.concat([Buffer.from([6]),u32(id),u32(1),str(k),Buffer.from([3,1])]);
  const packet=(...patches)=>Buffer.concat([Buffer.from([0,9]),u32(patches.length),...patches]);
  const patch=(id,b)=>Buffer.concat([u32(id),b]);
  const a={ok:false},b={};Object.defineProperty(b,'locked',{value:false,enumerable:true});
  assert.throws(()=>decodeRegionResult(packet(patch(0,record(0,'ok')),patch(1,record(1,'locked'))),[a,b],true));assert.equal(a.ok,false);checks+=2;
  assert.throws(()=>decodeRegionResult(packet(patch(0,record(0,'ok'))),[a]));assert.equal(a.ok,false);checks+=2;
  assert.throws(()=>decodeRegionResult(packet(patch(0,record(0,'ok')),patch(0,record(1,'ok'))),[a],true));assert.equal(a.ok,false);checks+=2;
  assert.throws(()=>decodeRegionResult(packet(patch(0,Buffer.concat([Buffer.from([7]),u32(0)]))),[a],true));checks++;
  assert.throws(()=>decodeRegionResult(packet(patch(0,record(0,'__proto__'))),[a],true));assert.equal(Object.getPrototypeOf(a),Object.prototype);checks+=2;

  const emitted=emitReadOnlyGraph(result.hir),which=emitted.exports.findIndex(x=>x.name==='compileStrokeSample');
  assert(which>=0);checks++;
  const seed=encodeReadOnlySnapshot([input(2)],true,true).bytes;
  const cfile=path.join(dir,'stroke-sanitize.c'),bin=path.join(dir,'stroke-sanitize');
  fs.writeFileSync(cfile,emitted.c+'\n#include <assert.h>\n#include <stdlib.h>\n#include <string.h>\nstatic unsigned char seed[]={'+[...seed].join(',')+'};\nint main(void){unsigned char *arena=malloc(32u*1024u*1024u),*out=malloc(16u*1024u*1024u);assert(arena&&out);uint32_t n=0;for(int i=0;i<256;i++){int s=axs_region_eval(seed,sizeof(seed),'+which+',arena,out,&n);assert(s==0&&n>0);}unsigned char b[sizeof(seed)];for(size_t i=0;i<sizeof(seed);i+=sizeof(seed)/31+1){memcpy(b,seed,sizeof(seed));b[i]^=0x5a;(void)axs_region_eval(b,sizeof(b),'+which+',arena,out,&n);}free(arena);free(out);return 0;}\n');
  const cc=spawnSync(process.env.CLANG||'clang',['-O1','-g','-fsanitize=address,undefined','-fno-sanitize-recover=all',cfile,'-lm','-o',bin],{encoding:'utf8'});
  assert.equal(cc.status,0,cc.stderr);const sr=spawnSync(bin,[],{encoding:'utf8',timeout:30000});assert.equal(sr.status,0,sr.stderr);checks+=2;

  const bad=structuredClone(result.hir);
  const templ=[];
  const walk=x=>{if(!x||typeof x!=='object')return;if(x.op==='template')templ.push(x);for(const v of Object.values(x))Array.isArray(v)?v.forEach(walk):walk(v);};
  walk(bad);assert(templ.length>0);templ[0].spans[0].mode='object';assert.throws(()=>verifyReadOnlyHIR(bad),/template/);checks++;

  console.log('G26_STROKE_PRODUCTION '+JSON.stringify({checks,targets:targets.map(t=>t.name),functions:result.proof.functions,nodes:result.proof.nodes,scope:'unchanged production compileStrokeSample + finishCompiledStroke; owned-call-graph-inout; borrowed alias preservation and verified writeback'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
