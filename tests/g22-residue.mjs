import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createRequire} from 'node:module';
import {compileIR,linkIR} from '../src/axs.mjs';import {linkAddon} from '../src/addon.mjs';import {ts} from '../src/compiler.mjs';
const require=createRequire(import.meta.url),dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-residue-'));let checks=0,transforms=0;
try{
 const cases=[
 'export function run(n:number):number{let x=3,s=0;const f=(y:number)=>x+y*3;for(let i=0;i<n;i++){x=(x+i)%23;s+=f(i);x+=1;s+=f(2);}return s;}',
 'export function run(n:number):number{let s=0;for(let i=0;i<n;i++){if(i%7===0)continue;for(let j=0;j<9;j++){if(j>i%13)break;s+=j+i;}if(i>10000)break;}return s;}',
 'export function run(n:number):number{let x=0,s=0;for(let i=0;i<n;i++){x=(i+x)%31;s+=x;if(i>10000)break;}return s;}',
 'export function run(n:number):number{let x=0,s=0;for(let i=0;i<n;i++){x=(x+i)%3;x+=2;s+=x;if(i>10000)break;}return s;}',
 'export function run(n:number):number{let i=-0;while(i<n){if(i===0)return i%7;i+=1;}return 1;}',
 'export function run(n:number):number{let i=0,s=0;for(let j=0;j<3;j++){while(i<n+j){s+=i%5;i+=1;if(i>10000)break;}}return s;}',
 'export function run(n:number):number{let x=2,s=0;for(let i=0;i<n;i++){if(i%7===0)continue;x=(x+i)%11;s+=x;if(i>10000)break;}return s;}',
 'export function run(n:number):number{let s=0;for(let i=0;i<n;i++){s+=i%1073741823;if(i>10000)break;}return s;}'
 ];
 for(const [i,src] of cases.entries()){
  const file=path.join(dir,'case'+i+'.ts');fs.writeFileSync(file,src);
  const opts={entries:['run'],scalarInline:true,semanticAudit:true};
  const c=compileIR(file,opts),o=compileIR(file,{...opts,residueStrength:'all'}),w=compileIR(file,{...opts,residueStrength:'all',target:'wasm'}),p=compileIR(file,{...opts,residueStrength:true});
  if(!o.residueStrength.recurrences)assert.deepEqual(p.cir,c.cir);transforms+=o.residueStrength.loops;
  const n=require(linkAddon(c,path.join(dir,'old'+i+'.node'),{opt:'3'})),a=require(linkAddon(o,path.join(dir,'new'+i+'.node'),{opt:'3'})),z=(await WebAssembly.instantiate(fs.readFileSync(linkIR(w,path.join(dir,'w'+i+'.wasm'),{target:'wasm',opt:'3'})))).instance.exports;
  const js=await import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText).toString('base64'));
  const inputs=[-Infinity,-1,-0,0,.1,1,1.5,2,3,7,13,63,128,1024,NaN,10000,...(i===0||i===4||i===6?[]:[2147483647,2147483648,Infinity])];
  for(let n0=0;n0<128;n0++)inputs.push((n0*7919%1000)/3);
  for(const v of inputs)for(const engine of [n,a,z]){const expected=js.run(v),got=engine.run(v);assert(Object.is(got,expected),'fixture '+i+' input '+v+' actual '+got+' expected '+expected);checks++;}
  if([0,1,2,6,7].includes(i))assert(o.residueStrength.loops>0,'expected optimization '+i);
  if(i===0||i===2||i===6)assert(o.residueStrength.recurrences>0,'expected scalar recurrence '+i);
  if(i===3||i===4||i===5)assert.equal(o.residueStrength.loops,0,'must reject nonlocal or negative-zero origin '+i);
 }
 console.log('G22_RESIDUE_TEST '+JSON.stringify({checks,transforms}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
