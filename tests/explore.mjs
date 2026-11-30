import assert from 'node:assert/strict';
import {explore} from '../src/explore.mjs';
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
