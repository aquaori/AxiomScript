// G11: deterministic bounded cost model. Profiles are hints, not proofs.
// Durations are nanoseconds per call; use a conservative lower quantile
// across distinct training inputs so one hot input cannot dominate.
export const LEVELS=Object.freeze({
 O0:{llvm:'0',partition:false,profile:false,search:false,batch:false},
 O1:{llvm:'1',partition:true,profile:false,search:false,batch:false},
 O2:{llvm:'2',partition:true,profile:true,search:false,batch:true},
 O3:{llvm:'3',partition:true,profile:true,search:true,batch:true},
 O4:{llvm:'3',partition:true,profile:true,search:true,batch:true,train:true}
});
export function levelConfig(level='O2'){if(!Object.hasOwn(LEVELS,level))throw Error('optimization level must be O0..O4');return LEVELS[level];}
export function median(a){const s=[...a].sort((x,y)=>x-y);return s.length?(s[(s.length-1)>>1]+s[s.length>>1])/2:0;}
export function choosePartition(candidates,profile,config,{loops=0,nodes=0}={}){
 const viable=candidates.filter(c=>c.available);
 if(!config.partition||!viable.length)return {selected:null,reason:config.partition?'no verified candidate':'O0 host-only'};
 if(profile){
  if(profile.calls<4||profile.eligible/profile.calls<0.8)return {selected:null,reason:'low observed scalar eligibility'};
  const ranked=viable.filter(c=>c.training?.length&&c.training.every(t=>Number.isFinite(t.nativeNs)&&t.nativeNs>0&&Number.isFinite(t.hostNs)&&t.hostNs>0&&t.correct)).map(c=>{
   const ratios=c.training.map(t=>t.hostNs/t.nativeNs).sort((a,b)=>a-b);
   const lower=ratios[Math.floor((ratios.length-1)*.25)],gain=median(c.training.map(t=>t.hostNs-t.nativeNs));
   // Estimate guard cost even for calls that fall back.
   const net=gain*profile.eligible-(profile.calls-profile.eligible)*80;
   return {c,lower,net,gain};
  }).filter(x=>x.lower>=1.10&&x.gain>=80&&x.net>0).sort((a,b)=>{
   // Within 5% of estimated speed benefit, prefer smaller peak process
   // RSS, binary and build cost. RSS includes host runtime; not heap-only.
   if(Math.abs(a.net-b.net)>Math.max(a.net,b.net)*.05)return b.net-a.net;
   return (a.c.rssKiB??Infinity)-(b.c.rssKiB??Infinity)||(a.c.bytes??Infinity)-(b.c.bytes??Infinity)||(a.c.buildMs??Infinity)-(b.c.buildMs??Infinity)||a.c.label.localeCompare(b.c.label);
  });
  return ranked.length?{selected:ranked[0].c.label,reason:'training-only lower-quartile speedup and net gain',lower:ranked[0].lower,estimatedNetNs:ranked[0].net}:{selected:null,reason:'training did not amortize native boundary'};
 }
 // No training: avoid small expressions and preserve predictable builds.
 return loops>=1&&nodes>=18?{selected:viable[0].label,reason:'static loop heuristic (unmeasured)'}:{selected:null,reason:'static boundary cost heuristic'};
}
