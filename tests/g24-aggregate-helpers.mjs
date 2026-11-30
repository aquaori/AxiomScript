import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {ts} from '../src/compiler.mjs';import {compileRegionGraph,linkRegionGraph} from '../src/region-graph.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-aggregate-helper-')),file=path.join(dir,'source.ts');
const cases=[
 'function pair(n:number){let i=0;while(true){if(i>=3)return [i,n];if(n)return [n,i];i++;}}',
 'function pair(n:number){for(let i=0;i<4;i++){for(let j=0;j<4;j++){if(j===n)return [i,j];}if(i===n)return [n,i+1];}return [5,n];}',
 'function pair(n:number){let i=0;while(true){i++;if(i<3)continue;if(n>0)return [n,i];if(i===5)break;}return [i,n];}',
 'function pair(n:number){if(n){return [n,1];}let x=2;return [x,n];}',
 'function pair(n:number){let x=0;while(n>0&&x<2){x++;}return [n,x];}',
 'function pair(n:number){let i=0;while(true){if(i===3)return [i,n];if(n){i++;continue;}return [n,i];}}'
];
const inputs=[-Infinity,-3,-1,-0,0,.5,1,2,3,4,5,100,NaN,Infinity,Number.MAX_VALUE];
let checks=0;
try{
 for(const [i,h] of cases.entries()){
  const source=h+'\nexport function run(n:number):number{const a=pair(n);const b=pair(n+1);return a[0]+a[1]+b[0]+b[1];}';fs.writeFileSync(file,source);
  const ref=(await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText).toString('base64'))).run;
  const g=compileRegionGraph(file,{entries:['run'],referenceLoops:true,denseArrays:true,semanticAudit:true});
  const bin=linkRegionGraph(g,path.join(dir,'case'+i),{entry:'run'});
  for(const n of inputs){
   const a=spawnSync(bin,[Object.is(n,-0)?'-0':String(n)],{encoding:'utf8',timeout:2000});
   assert.equal(a.status,0,a.stderr);const s=a.stdout.trim(),v=/^[+-]?nan$/i.test(s)?NaN:/^-inf$/i.test(s)?-Infinity:/^\+?inf$/i.test(s)?Infinity:Number(s);
   assert(Object.is(v,ref(n)),i+' '+n+' '+v+' != '+ref(n));checks++;
  }
 }
 const negatives=[
 'function pair(n:number){if(n)return [1,2];}',
 'function pair(n:number){if(n)return [1,2];return [1];}',
 'function pair(n:number){if(n)return [true,2];return [false,3];}',
 'function pair(n:number){while(true){if(n)return [1,2];break;}}'
 ];
 for(const h of negatives){fs.writeFileSync(file,h+'\nexport function run(n:number):number{return pair(n)![0] as number;}');assert.throws(()=>compileRegionGraph(file,{entries:['run'],referenceLoops:true,denseArrays:true,semanticAudit:true}));checks++;}
 console.log('G24_AGGREGATE_HELPERS '+JSON.stringify({checks,fixtures:cases.length,negative:negatives.length,scope:'fresh fixed numeric aggregates; nested loop exits, continue, numeric truthiness, no implicit undefined'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
