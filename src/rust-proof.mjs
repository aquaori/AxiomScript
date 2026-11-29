// Batch protocol bridge. If explicitly enabled, checker errors are fatal.
import {spawnSync} from 'node:child_process';
export function verifyRust(certificates, checker=process.env.AXS_PROOF_CHECKER) {
  if (!checker) return false;
  const lines=[String(certificates.length)];
  for (const c of certificates) {
    const ids=new Map(c.allocated.map((id,i)=>[id,i]));
    if(ids.size!==c.allocated.length || c.allocated.some(id=>!Number.isSafeInteger(id)||id<0)) throw Error('AXS invalid allocation ids');
    for(const key of ['roots','keep','drop']) { const xs=c[key]; if(!Array.isArray(xs)||new Set(xs).size!==xs.length||xs.some(id=>!ids.has(id))) throw Error('AXS invalid '+key+' ids'); }
    for(const e of c.edges) if(!Array.isArray(e)||e.length!==2||e.some(id=>!ids.has(id))) throw Error('AXS invalid edge');
    const setMask=xs=>{const set=new Set(xs);return c.allocated.map(x=>set.has(x)?1:0).join(' ');};
    lines.push(c.allocated.length+' '+c.edges.length,c.allocated.map(()=>1).join(' '),setMask(c.roots));
    for (const [u,v] of c.edges) lines.push(ids.get(u)+' '+ids.get(v)+' 1');
    lines.push(setMask(c.keep),setMask(c.drop),'1');
  }
  const r=spawnSync(checker,[],{input:lines.join('\n')+'\n',encoding:'utf8',maxBuffer:1024*1024});
  if(r.error||r.status!==0||r.stdout.trim()!=='verified '+certificates.length+' certificates') {
    throw Error('AXS independent proof checker failed: '+(r.error?.message||r.stderr||r.stdout));
  }
  return true;
}
