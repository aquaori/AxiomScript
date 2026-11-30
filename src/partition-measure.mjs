// Bounded independent training measurement. Run in a child process so a
// bad profile cannot stall the compiler indefinitely. Measure the actual
// guard and counters, not just the raw native call.
import fs from 'node:fs';import {createRequire} from 'node:module';import {performance} from 'node:perf_hooks';
const require=createRequire(import.meta.url),req=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
const native=require(req.bin),fn=native[req.name],ref=(await import('data:text/javascript;base64,'+Buffer.from(req.js).toString('base64')))[req.name];
let calls=0,hostCalls=0;const guard=(...args)=>{if(args.length===req.kinds.length&&args.every((x,i)=>typeof x===(req.kinds[i]==='num'?'number':'boolean'))){try{const v=fn(...args);calls++;return v;}catch{}}hostCalls++;return ref(...args);};
const exact=Object.is,decode=(x,k)=>k==='num'?Number(x):x;
function timed(f,args,expected){
 for(let i=0;i<12;i++)if(!exact(f(...args),expected))return {correct:false,ns:0};
 const t0=performance.now();let v;for(let i=0;i<4;i++)v=f(...args);
 const unit=Math.max(1e-6,(performance.now()-t0)/4),n=Math.min(512,Math.max(4,Math.ceil(1.5/unit)));
 let total=0;for(let r=0;r<3;r++){const t=performance.now();for(let j=0;j<n;j++)v=f(...args);total+=(performance.now()-t)*1e6/n;if(!exact(v,expected))return {correct:false,ns:0};}
 return {correct:true,ns:Math.max(1,total/3)};
}
const training=[];
for(const sample of req.samples){
 const args=sample.map((x,i)=>decode(x,req.kinds[i])),expected=ref(...args),h=timed(ref,args,expected),n=timed(guard,args,expected);
 training.push({hostNs:h.ns,nativeNs:n.ns,correct:h.correct&&n.correct&&exact(fn(...args),expected)});
}
const batchTraining=[];
if(req.batch&&req.kinds.length===1&&req.kinds[0]==='num'&&req.ret==='num'){
 const bulk=native[req.name+'_batch'];for(const n of [256,1024,4096]){
  const input=Float64Array.from({length:n},(_,i)=>Number(req.samples[i%req.samples.length][0])),out=new Float64Array(n),expected=Float64Array.from(input,x=>ref(x));
  const host=()=>{for(let i=0;i<n;i++)out[i]=ref(input[i]);},nat=()=>bulk(input,out);
  let correct=true;for(const f of [host,nat]){f();if(!out.every((v,i)=>Object.is(v,expected[i])))correct=false;}
  const t=f=>{for(let i=0;i<8;i++)f();const start=performance.now();for(let i=0;i<32;i++)f();return (performance.now()-start)*1e6/32;};
  batchTraining.push({rows:n,hostNs:t(host),nativeNs:t(nat),correct});
 }
}
console.log(JSON.stringify({training,batchTraining,rssKiB:process.resourceUsage().maxRSS,guardCalls:calls,hostCalls}));
