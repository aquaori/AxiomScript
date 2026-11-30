// Candidate generation is untrusted. Only Rust-verified plans reach codegen.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {compileIR,compileHIR,compiler} from './axs.mjs';
import {createHash} from 'node:crypto';
const digest=x=>createHash('sha256').update(x).digest('hex');
const jsonHash=x=>digest(JSON.stringify(x));
export function applyProposal(base,proposal){
  if(proposal?.version!==1||!Array.isArray(proposal.functions))throw Error('invalid proposal schema');
  const plan=structuredClone(base);plan.mode='auto';
  const names=new Set();
  for(const p of proposal.functions){
    if(names.has(p.name))throw Error('duplicate function proposal');names.add(p.name);
    const f=plan.functions.find(f=>f.name===p.name);
    if(!f||!Array.isArray(p.scalar)||!Array.isArray(p.heap)||!Array.isArray(p.regions))throw Error('invalid function proposal');
    const used=new Set();
    function assign(id,place){
      if(!Number.isSafeInteger(id)||id<0||used.has(id)||!Object.hasOwn(f.objects,id)||f.objects[id].bytes===0)throw Error('invalid or duplicate object site');
      used.add(id);f.objects[id].place=place;
    }
    for(const id of p.scalar)assign(id,{kind:'scalar'});
    for(const id of p.heap)assign(id,{kind:'heap'});
    f.regions=p.regions.map((members,region)=>{
      if(!Array.isArray(members)||!members.length)throw Error('empty region');
      for(const id of members)assign(id,{kind:'stack',region});
      return {members,bytes:Math.max(...members.map(id=>f.objects[id].bytes))};
    });
    const objects=Object.values(f.objects);
    if(used.size!==objects.filter(o=>o.bytes>0).length)throw Error('incomplete site partition');
    f.frame_bytes=(f.owned_frame_bytes||0)+f.regions.reduce((n,r)=>n+r.bytes,0)+objects.filter(o=>o.place.kind==='scalar').reduce((n,o)=>n+o.fields.length*8,0);
    f.heap_sites=p.heap.length+((f.owned_sites||[]).length-Object.keys(f.owned_stack||{}).length);f.strategy='external-candidate';
  }
  return plan;
}
const score=p=>[p.functions.reduce((n,f)=>n+f.heap_sites,0),p.functions.reduce((n,f)=>n+f.frame_bytes,0),p.functions.reduce((n,f)=>n+f.regions.length,0)];
const better=(a,b)=>{for(let i=0;i<a.length;i++)if(a[i]!==b[i])return a[i]<b[i];return false;};
export async function requestJSON(context,system,env=process.env){
  const endpoint=new URL(env.AXS_AGENT_ENDPOINT||'');
  if(endpoint.username||endpoint.password||!(endpoint.protocol==='https:'||(endpoint.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(endpoint.hostname))))throw Error('agent requires HTTPS or loopback HTTP endpoint');
  if(!env.AXS_AGENT_MODEL)throw Error('AXS_AGENT_MODEL is required');
  const headers={'content-type':'application/json'};
  if(env.AXS_AGENT_API_KEY)headers.authorization='Bearer '+env.AXS_AGENT_API_KEY;
  const prompt=JSON.stringify(context);
  if(prompt.length>256000)throw Error('agent input exceeds 256000 characters');
  const r=await fetch(endpoint,{method:'POST',headers,redirect:'error',signal:AbortSignal.timeout(30000),body:JSON.stringify({model:env.AXS_AGENT_MODEL,messages:[{role:'system',content:system},{role:'user',content:prompt}]})});
  if(!r.ok)throw Error('agent HTTP status '+r.status);
  const reader=r.body.getReader();const chunks=[];let count=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;count+=value.length;if(count>512000)throw Error('agent output too large');chunks.push(value);}}finally{await reader.cancel().catch(()=>{});}
  const envelope=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  return envelope.proposal??JSON.parse(envelope.choices[0].message.content);
}
export const requestCandidate=(context,env=process.env)=>requestJSON(context,"Suggest only a JSON object with version:1 and functions:[{name,scalar:[integer object IDs],heap:[integer object IDs],regions:[[integer object IDs]]}]. For each proposed function partition all nonempty object sites exactly once. Never group overlapping lifetimes. Omit functions to retain baseline. No code, commands or markdown. Objective: fewer heap sites, then fewer logical frame bytes.",env);
export async function explore(file,{target='native',budget=256,frameBudget=65536,cache,agent=false,provider=requestCandidate,attempts=3,lock,replay=false,entries,valueEntries}={}){
  const opts={target,budget,frameBudget,cache};
  if(replay&&(!lock||agent))throw Error('replay requires lock and offline mode');
  const base=compileIR(file,{...opts,entries,valueEntries,memory:'auto'});
  const identity={version:1,target,budget,frameBudget,hir:jsonHash(base.hir),cir:jsonHash(base.cir),compiler:digest(fs.readFileSync(compiler())),harness:digest(fs.readFileSync(new URL(import.meta.url)))};
  const trace=[];
  const snapshot=structuredClone(base.hir);
  let saved=null;
  if(replay){
    if(fs.statSync(lock).size>2*1024*1024)throw Error('agent lock exceeds limit');
    saved=JSON.parse(fs.readFileSync(lock,'utf8'));
    if(JSON.stringify(saved.identity)!==JSON.stringify(identity)||!Array.isArray(saved.proposals)||saved.proposals.length>5)throw Error('agent lock identity mismatch');
  }
  let best=base,bestScore=score(base.memory_plan);
  const trials=[{name:'auto',accepted:true,score:bestScore}];
  function consider(name,c){const s=score(c.memory_plan);trials.push({name,accepted:true,score:s});if(better(s,bestScore)){best=c;bestScore=s;}}
  for(const memory of ['stack','scalar',...(target==='native'?['heap']:[])]){
    try{consider(memory,compileHIR(snapshot,{...opts,memory}));}catch(e){trials.push({name:memory,accepted:false,reason:e.message.slice(0,500)});}
  }
  try{consider('joint',compileHIR(snapshot,{...opts,memory:'auto',joint:true}));}catch(e){trials.push({name:'joint',accepted:false,reason:e.message.slice(0,500)});}
  if(agent||replay){
    if(!Number.isSafeInteger(attempts)||attempts<1||attempts>5)throw Error('agent attempt budget must be 1..5');
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-explore-'));
    try{
      let feedback=null;const seen=new Set();
      for(let i=0;i<(replay?saved.proposals.length:attempts);i++){
        const name=i===0?'agent':'agent-'+(i+1);
        let proposal;
        try{proposal=replay?saved.proposals[i]:await provider({target,budget:frameBudget,plan:structuredClone(base.memory_plan),cir:structuredClone(base.cir),attempt:i+1,feedback,bestScore});}
        catch(e){trials.push({name,accepted:false,reason:e.message.slice(0,500)});break;}
        const key=JSON.stringify(proposal);
        if(typeof key!=='string'||key.length>256000){trials.push({name,accepted:false,reason:'candidate exceeds limit'});break;}
        trace.push(structuredClone(proposal));
        if(seen.has(key)){trials.push({name,accepted:false,reason:'duplicate proposal'});break;}
        seen.add(key);
        try{
          const plan=applyProposal(base.memory_plan,proposal),p=path.join(dir,'plan.json');
          fs.writeFileSync(p,JSON.stringify(plan));
          consider(name,compileHIR(snapshot,{...opts,memory:'auto',plan:p}));
          feedback={accepted:true,score:trials.at(-1).score,bestScore};
          // A valid candidate is enough; additional calls are reserved for repairs.
          break;
        }catch(e){feedback={accepted:false,reason:e.message.slice(0,500)};trials.push({name,accepted:false,reason:feedback.reason});}
      }
    }finally{fs.rmSync(dir,{recursive:true,force:true});}
  }
  if(replay&&JSON.stringify(saved.selected)!==JSON.stringify(bestScore))throw Error('agent lock replay score mismatch');
  if(replay&&saved.llvm!==digest(best.llvm))throw Error('agent lock replay output mismatch');
  if(lock&&!replay){const record={identity,proposals:trace,selected:bestScore,llvm:digest(best.llvm)};fs.writeFileSync(lock,JSON.stringify(record,null,2)+'\n',{flag:'wx'});}
  return {result:best,report:{version:1,replay,identity,objective:'lexicographic heap sites, logical frame bytes, region count; not measured execution time',selected:bestScore,trials}};
}
