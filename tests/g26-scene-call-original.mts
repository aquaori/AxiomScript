import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {compileReadOnlyGraph,linkReadOnlyGraph} from '../src/readonly-graph.mjs';
import {verifyReadOnlyHIR} from '../src/readonly-graph-hir.mjs';
import {createRequire} from 'node:module';

const out=path.resolve('build/g26/scene-call-original');
fs.mkdirSync(out,{recursive:true});
const matrixFile=path.resolve('build/aevia-project/apps/frontend/src/scene/matrix.ts');
const protocolFile=path.resolve('build/aevia-project/packages/shared/src/protocol/sceneProtocol.ts');
const esbuild=createRequire(path.resolve('build/aevia-project/package.json'))('esbuild');
const oracle=async(file,tsconfig)=>import('data:text/javascript;base64,'+Buffer.from(esbuild.buildSync({entryPoints:[file],bundle:true,write:false,platform:'node',format:'esm',tsconfig:path.resolve(tsconfig),target:'node22',logLevel:'silent'}).outputFiles[0].text).toString('base64'));
const matrixOracle=await oracle(matrixFile,'build/aevia-project/apps/frontend/tsconfig.app.json');
const protocolOracle=await oracle(protocolFile,'build/aevia-project/packages/shared/tsconfig.json');

const matrix=compileReadOnlyGraph(matrixFile,{
  entries:['cloneMatrix','unionBounds','transformBounds','isIdentityMatrix'],
  projectRoot:path.resolve('build/aevia-project'),
  projectConfig:path.resolve('build/aevia-project/apps/frontend/tsconfig.app.json'),
  owned:true,
  inoutRecords:true
});
const protocol=compileReadOnlyGraph(protocolFile,{
  entries:['sceneOperationOrderKey','compareRenderOrder'],
  projectRoot:path.resolve('build/aevia-project/packages/shared'),
  projectConfig:path.resolve('build/aevia-project/packages/shared/tsconfig.json'),
  owned:true,
  inoutRecords:true
});
assert.equal(matrix.hir.kind,'owned-call-graph-inout');
assert.equal(protocol.hir.kind,'owned-call-graph-inout');

let checks=0;
for(const target of ['native','wasm'])for(const opt of ['0','3']){
  const ext=target==='native'?'.node':'.wasm';
  const mp=linkReadOnlyGraph(matrix,path.join(out,`matrix-${target}-O${opt}${ext}`),{target,opt});
  const pp=linkReadOnlyGraph(protocol,path.join(out,`protocol-${target}-O${opt}${ext}`),{target,opt});
  if(target==='wasm'){
    assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(mp))),[]);
    assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(pp))),[]);
    checks+=2;
  }
  const m=await import(pathToFileURL(mp+'.mjs').href+`?${target}${opt}`);
  const p=await import(pathToFileURL(pp+'.mjs').href+`?${target}${opt}`);
  const matrices=[
    [1,0,0,1,0,0],
    [2,0,0,3,1,-1],
    [-1,0.5,0.25,2,-3,4]
  ];
  for(const x of matrices){
    assert.deepEqual(m.cloneMatrix(x),matrixOracle.cloneMatrix(x));
    assert.equal(m.isIdentityMatrix(x),matrixOracle.isIdentityMatrix(x));
    checks+=2;
  }
  assert.deepEqual(m.cloneMatrix(),matrixOracle.cloneMatrix());
  checks++;
  const boxes=[
    {minX:0,minY:0,maxX:2,maxY:1,width:2,height:1},
    {minX:-3,minY:-2,maxX:4,maxY:5,width:7,height:7}
  ];
  for(const x of matrices)for(const b of boxes){
    assert.deepEqual(m.transformBounds(x,b),matrixOracle.transformBounds(x,b));
    checks++;
  }
  for(const b of boxes){
    assert.deepEqual(m.unionBounds(null,b),matrixOracle.unionBounds(null,b));
    assert.deepEqual(m.unionBounds(boxes[0],b),matrixOracle.unionBounds(boxes[0],b));
    checks+=2;
  }
  const ids=['','a','b','aa','é','😀','\ud800','\udc00','\ue000','𐀀'];
  for(const left of ids)for(const right of ids){
    const a={lamport:7,opId:left,sourceIndex:2,subIndex:3};
    const b={lamport:7,opId:right,sourceIndex:2,subIndex:3};
    assert.equal(p.compareRenderOrder(a,b),protocolOracle.compareRenderOrder(a,b),`${target} O${opt} ${JSON.stringify(left)} vs ${JSON.stringify(right)}`);
    checks++;
  }
  for(const op of [{lamport:0,opId:'a'},{lamport:9,opId:'é'}]){
    assert.deepEqual(p.sceneOperationOrderKey(op),protocolOracle.sceneOperationOrderKey(op));
    assert.deepEqual(p.sceneOperationOrderKey(op,3),protocolOracle.sceneOperationOrderKey(op,3));
    assert.deepEqual(p.sceneOperationOrderKey(op,3,4),protocolOracle.sceneOperationOrderKey(op,3,4));
    checks+=3;
  }
}
const forged=structuredClone(matrix.hir);
const f=forged.functions.find(f=>f.name==='cloneMatrix');
assert(f);
f.body=[{op:'return',value:{op:'var',id:f.params[0]}}];
assert.throws(()=>verifyReadOnlyHIR(forged),/aggregate default identity/);
checks++;
const bad=structuredClone(protocol.hir);
const cmp=bad.functions.find(f=>f.body.some(s=>s.value?.op==='utf8_compare'));
assert(cmp);
cmp.body[0].value.extra=true;
assert.throws(()=>verifyReadOnlyHIR(bad),/utf8 comparator schema/);
checks++;
console.log(JSON.stringify({
  checks,
  matrix:matrix.proof,
  protocol:protocol.proof,
  matrixDefaults:matrix.hir.functions.find(f=>f.name==='cloneMatrix')?.defaults,
  outputs:fs.readdirSync(out).filter(x=>/\.(node|wasm)$/.test(x)).sort()
}));
