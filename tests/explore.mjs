import assert from 'node:assert/strict';
import {explore,requestCandidate} from '../src/explore.mjs';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import http from 'node:http';
const file='examples/loops.ts';
const proposal=(ctx,conflict)=>{const f=ctx.plan.functions.find(f=>f.name==='cyclicLoop');const ids=Object.keys(f.objects).map(Number).filter(id=>f.objects[id].bytes>0);assert(ids.length>1);return {version:1,functions:[{name:f.name,scalar:conflict?[]:ids,heap:[],regions:conflict?[ids]:[]}]};};
const good=await explore(file,{agent:true,provider:async ctx=>proposal(ctx,false)});
assert.equal(good.report.trials.find(t=>t.name==='agent').accepted,true);
const bad=await explore(file,{agent:true,provider:async ctx=>proposal(ctx,true)});
const rejected=bad.report.trials.find(t=>t.name==='agent');assert.equal(rejected.accepted,false);assert.match(rejected.reason,/overlapping live objects/);
const offline=await explore(file,{agent:true,provider:async()=>{throw Error('offline');}});
assert.equal(offline.report.trials.find(t=>t.name==='agent').accepted,false);
let feedbackSeen=false;
const repaired=await explore(file,{agent:true,provider:async ctx=>{
  if(ctx.attempt===1)return proposal(ctx,true);
  assert.equal(ctx.feedback.accepted,false);assert.match(ctx.feedback.reason,/overlapping live objects/);feedbackSeen=true;return proposal(ctx,false);
}});
assert(feedbackSeen);assert.equal(repaired.report.trials.find(t=>t.name==='agent-2').accepted,true);
console.log(JSON.stringify({feedbackRepair:true,verifiedCandidate:true,overlapRejected:true,offlineFallback:true,selected:good.report.selected},null,2));

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'axs-agent-lock-'));
let calls=0;
const server=http.createServer((req,res)=>{
  let body='';req.on('data',c=>body+=c);
  req.on('end',()=>{
    try{
      assert.equal(req.method,'POST');
      const data=JSON.parse(body);assert.equal(data.model,'fixture');
      const ctx=JSON.parse(data.messages[1].content);calls++;
      if(calls===2)assert.match(ctx.feedback.reason,/overlapping live objects/);
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(proposal(ctx,calls===1))}}]}));
    }catch(e){res.statusCode=500;res.end(String(e));}
  });
});
try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const source=path.join(dir,'loops.ts');fs.copyFileSync(file,source);
  const lock=path.join(dir,'agent.lock.json');
  const first=await explore(source,{agent:true,lock,provider:ctx=>requestCandidate(ctx,{AXS_AGENT_ENDPOINT:'http://127.0.0.1:'+server.address().port+'/v1/chat/completions',AXS_AGENT_MODEL:'fixture'})});
  assert.equal(calls,2);assert.equal(first.report.trials.find(t=>t.name==='agent-2').accepted,true);
  const second=await explore(source,{lock,replay:true,provider:()=>{throw Error('must not call provider');}});
  assert.equal(calls,2);assert.equal(second.result.llvm,first.result.llvm);
  assert.deepEqual(second.report.selected,first.report.selected);
  const raw=fs.readFileSync(lock,'utf8'),tampered=JSON.parse(raw);tampered.llvm='0'.repeat(64);
  fs.writeFileSync(lock,JSON.stringify(tampered));await assert.rejects(explore(source,{lock,replay:true}),/output mismatch/);
  fs.writeFileSync(lock,raw);fs.appendFileSync(source,'\n// changed source\n');
  await assert.rejects(explore(source,{lock,replay:true}),/identity mismatch/);
  console.log('agent HTTP protocol, verifier repair, offline replay, changed source and tampered output checks passed');
}finally{
  await new Promise(resolve=>server.close(resolve));fs.rmSync(dir,{recursive:true,force:true});
}
