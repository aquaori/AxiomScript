// Candidate generation is untrusted. Only Rust-verified plans reach codegen.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {compileIR} from './axs.mjs';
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
    f.frame_bytes=f.regions.reduce((n,r)=>n+r.bytes,0)+objects.filter(o=>o.place.kind==='scalar').reduce((n,o)=>n+o.fields.length*8,0);
    f.heap_sites=p.heap.length;f.strategy='external-candidate';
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
export async function explore(file,{target='native',budget=256,frameBudget=65536,cache,agent=false,provider=requestCandidate}={}){
  const opts={target,budget,frameBudget,cache};
  const base=compileIR(file,{...opts,memory:'auto'});
  let best=base,bestScore=score(base.memory_plan);
  const trials=[{name:'auto',accepted:true,score:bestScore}];
  function consider(name,c){const s=score(c.memory_plan);trials.push({name,accepted:true,score:s});if(better(s,bestScore)){best=c;bestScore=s;}}
  for(const memory of ['stack','scalar',...(target==='native'?['heap']:[])]){
    try{consider(memory,compileIR(file,{...opts,memory}));}catch(e){trials.push({name:memory,accepted:false,reason:e.message.slice(0,500)});}
  }
  if(agent){
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-explore-'));
    try{
      const proposal=await provider({target,budget:frameBudget,plan:base.memory_plan,cir:base.cir});
      const plan=applyProposal(base.memory_plan,proposal),p=path.join(dir,'plan.json');
      fs.writeFileSync(p,JSON.stringify(plan));
      consider('agent',compileIR(file,{...opts,memory:'auto',plan:p}));
    }catch(e){trials.push({name:'agent',accepted:false,reason:e.message.slice(0,500)});}
    finally{fs.rmSync(dir,{recursive:true,force:true});}
  }
  return {result:best,report:{version:1,objective:'lexicographic heap sites, logical frame bytes, region count; not measured execution time',selected:bestScore,trials}};
}
