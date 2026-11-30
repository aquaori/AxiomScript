import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {extractHIR} from '../src/frontend.mjs';import {analyzeSemanticHIR} from '../src/semantic.mjs';import {compileIR,linkIR} from '../src/axs.mjs';import {compileRegionGraph,linkRegionGraph} from '../src/region-graph.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-g18-')),file=path.join(dir,'source.ts');let checks=0;
const run=(bin,args)=>{const r=spawnSync(bin,args.map(String),{encoding:'utf8',timeout:30000});assert.equal(r.status,0,r.stderr||String(r.error));return r.stdout.trim();};
try{
 const source='function helper(x:number):number{return x*x+1;} export function run(n:number):number{let s=0;for(let i=0;i<n;i++){if(i===3)continue;if(i===9)break;s+=helper(i);}return s;}';
 fs.writeFileSync(file,source);const hir=extractHIR(file,{entries:['run']}),r=analyzeSemanticHIR(hir),f=r.functions.find(x=>x.name==='run');
 assert.deepEqual(f.effects.calls,['helper']);assert(f.effects.mayLoop);assert(!f.effects.mayAllocate);assert(f.cfg.edges.some(x=>x.kind==='continue'));assert(f.cfg.edges.some(x=>x.kind==='break'));assert(f.cfg.edges.some(x=>x.kind==='return'));checks+=6;
 assert.deepEqual(analyzeSemanticHIR(hir),r);for(const fn of r.functions){const ids=new Set(fn.cfg.nodes.map(n=>n.id));assert(fn.cfg.edges.every(e=>ids.has(e.from)&&ids.has(e.to)));}checks+=2;
 const cir=compileIR(file,{entries:['run'],semanticAudit:true}),graph=compileRegionGraph(file,{entries:['run'],semanticAudit:true});assert(cir.semantic&&graph.semantic);assert.deepEqual(cir.semantic.functions,graph.semantic.functions);checks+=2;
 const native=linkIR(cir,path.join(dir,'cir'),{entry:'run'}),g=linkRegionGraph(graph,path.join(dir,'graph'),{entry:'run'});for(const n of [0,1,3,4,9,50]){let s=0;for(let i=0;i<n;i++){if(i===3)continue;if(i===9)break;s+=i*i+1;}assert.equal(Number(run(native,[n])),s);assert.equal(Number(run(g,[n])),s);checks+=2;}
 const cli=path.join(dir,'semantic.json');run(process.execPath,['src/axs.mjs','semantic',file,'--out',cli]);assert.equal(JSON.parse(fs.readFileSync(cli,'utf8')).version,1);checks++;
 fs.writeFileSync(file,'interface R{x:number;y?:number} export function run(n:number):number{const r:R={x:n};r.y=2;const m=new Map<number,number>();m.set(n,r.y??0);let s=m.get(n)??7;delete r.y;return s+(r.y??0)+m.size;}');
 const gr=compileRegionGraph(file,{entries:['run'],dynamicMaps:true,optionalRecords:true,semanticAudit:true}),fr=gr.semantic.functions.find(x=>x.name==='run');assert(fr.effects.mayAllocate);assert(fr.effects.writes.includes('collection'));assert(fr.effects.writes.includes('field:y'));assert(fr.effects.reads.includes('field:y'));assert(fr.cfg.edges.some(e=>e.kind==='may-fail'));checks+=5;
 const graphBin=linkRegionGraph(gr,path.join(dir,'map'),{entry:'run'});for(const n of [0,-3,5]){assert.equal(Number(run(graphBin,[n])),3);checks++;}
 const malformed=[x=>x.functions.at(-1).body.push({op:'break'}),x=>x.functions.at(-1).body.push({op:'eval',value:{op:'var',id:4294967295}}),x=>x.functions.at(-1).body.push({op:'eval',value:{op:'call',function:'absent',args:[]}}),x=>x.functions.at(-1).body.push({op:'mystery'}),x=>x.functions.at(-1).body.push({op:'eval',value:{op:'num',bits:'bad'}}),x=>x.functions.push(x.functions[0])];
 for(const mutate of malformed){const bad=structuredClone(hir);mutate(bad);assert.throws(()=>analyzeSemanticHIR(bad),/semantic/);checks++;}
 const rec={version:1,functions:[{name:'a',exported:true,params:[],ret:'num',body:[{op:'return',value:{op:'call',function:'b',args:[]}}]},{name:'b',exported:false,params:[],ret:'num',body:[{op:'let',id:1,mutable:false,value:{op:'object',fields:[]}},{op:'return',value:{op:'call',function:'a',args:[]}}]}]};
 const rr=analyzeSemanticHIR(rec);for(const f of rr.functions){assert(f.effects.mayAllocate);assert(f.effects.mayLoop);assert(f.effects.calls.includes('a')&&f.effects.calls.includes('b'));checks+=3;}
 console.log('G18_SEMANTIC '+JSON.stringify({checks,negative:malformed.length,cir:true,graph:true,cli:true,recursiveEffects:true,scope:'statement CFG and may-effects, not a memory certificate'}));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
