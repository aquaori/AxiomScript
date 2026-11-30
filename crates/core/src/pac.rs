//! PAC v1: cache only independently checkable exact reachability proofs,
//! never executable code, unverified source semantics, or model claims.
use crate::{Graph,Edge,Certificate,Mask,Result};
use serde::{Serialize,Deserialize};
use std::{collections::{BTreeMap,VecDeque},fs,io::{Read,Write},path::Path};
const FORMAT:u32=1;
const MAX_ENTRIES:usize=4096;
const MAX_QUERIES:usize=16384;
const MAX_BYTES:usize=32*1024*1024;
#[derive(Debug,Clone,Serialize,Deserialize)]
pub struct Step{pub to:usize,pub from:Option<usize>,pub worlds:Mask}
#[derive(Debug,Clone,Serialize,Deserialize)]
pub struct ExactProof{pub certificate:Certificate,pub witness:Vec<Step>}
pub fn verify_exact(g:&Graph,p:&ExactProof)->Result<()>{
    crate::verify(g,&p.certificate)?;
    let mut edges=BTreeMap::<(usize,usize),Mask>::new();
    for e in &g.edges{*edges.entry((e.from,e.to)).or_default()|=e.when;}
    let mut proven=vec![0;g.allocated.len()];
    for s in &p.witness{
        if s.to>=proven.len()||s.worlds==0||s.worlds&proven[s.to]!=0
            ||s.worlds&!p.certificate.keep[s.to]!=0{return Err("invalid reachability witness step");}
        let available=if let Some(from)=s.from{
            let source=*proven.get(from).ok_or("invalid witness predecessor")?;
            source&edges.get(&(from,s.to)).copied().unwrap_or(0)
        }else{g.roots[s.to]};
        if s.worlds&!available!=0{return Err("unproved witness predecessor");}
        proven[s.to]|=s.worlds;
    }
    if proven!=p.certificate.keep{return Err("incomplete exact reachability witness");}
    Ok(())
}
pub fn derive(g:&Graph)->Result<ExactProof>{
    g.validate()?;
    let mut adj=vec![Vec::new();g.allocated.len()];
    for e in &g.edges{adj[e.from].push((e.to,e.when));}
    let mut keep=g.roots.clone();let mut pending=keep.clone();
    let mut q=VecDeque::new();let mut witness=Vec::new();
    for (i,&w) in keep.iter().enumerate(){if w!=0{q.push_back(i);witness.push(Step{to:i,from:None,worlds:w});}}
    while let Some(u)=q.pop_front(){
        let delta=std::mem::take(&mut pending[u]);
        for &(v,when) in &adj[u]{
            let add=delta&when&!keep[v];
            if add!=0{
                keep[v]|=add;witness.push(Step{to:v,from:Some(u),worlds:add});
                if pending[v]==0{q.push_back(v);}pending[v]|=add;
            }
        }
    }
    let drop=g.allocated.iter().zip(&keep).map(|(&a,&k)|a&!k).collect();
    let p=ExactProof{certificate:Certificate{keep,drop},witness};verify_exact(g,&p)?;Ok(p)
}
/// Repair an exact reachability witness after roots or guarded edges change.
/// Preserve only bits justified in the new graph; no old reachability
/// assumption is trusted. Complete by monotone propagation and replay.
pub fn repair_exact(g:&Graph,old:&ExactProof)->Result<(ExactProof,usize)>{
    g.validate()?;
    let mut edges=BTreeMap::<(usize,usize),Mask>::new();
    let mut adj=vec![Vec::new();g.allocated.len()];
    for e in &g.edges{*edges.entry((e.from,e.to)).or_default()|=e.when;adj[e.from].push((e.to,e.when));}
    let mut keep=vec![0;g.allocated.len()];
    let mut witness=Vec::new();let mut reused=0usize;
    for step in &old.witness{
        if step.to>=keep.len(){continue;}
        let allowed=match step.from{
            None=>g.roots[step.to],
            Some(u)=>keep.get(u).copied().unwrap_or(0)&edges.get(&(u,step.to)).copied().unwrap_or(0),
        };
        let add=step.worlds&allowed&!keep[step.to];
        if add!=0{keep[step.to]|=add;reused+=add.count_ones() as usize;witness.push(Step{to:step.to,from:step.from,worlds:add});}
    }
    for (i,&root) in g.roots.iter().enumerate(){
        let add=root&!keep[i];if add!=0{keep[i]|=add;witness.push(Step{to:i,from:None,worlds:add});}
    }
    let mut pending=keep.clone();
    let mut q:VecDeque<_>=(0..keep.len()).filter(|&i|keep[i]!=0).collect();
    while let Some(u)=q.pop_front(){
        let delta=std::mem::take(&mut pending[u]);
        for &(v,when) in &adj[u]{
            let add=delta&when&!keep[v];
            if add!=0{
                keep[v]|=add;witness.push(Step{to:v,from:Some(u),worlds:add});
                if pending[v]==0{q.push_back(v);}pending[v]|=add;
            }
        }
    }
    let drop=g.allocated.iter().zip(&keep).map(|(&a,&k)|a&!k).collect();
    let p=ExactProof{certificate:Certificate{keep,drop},witness};
    verify_exact(g,&p)?;Ok((p,reused))
}
fn canonical(g:&Graph)->Result<Graph>{
    g.validate()?;
    let mut edges=BTreeMap::<(usize,usize),Mask>::new();
    for e in &g.edges{if e.when!=0{*edges.entry((e.from,e.to)).or_default()|=e.when;}}
    let mut g=g.clone();
    g.edges=edges.into_iter().map(|((from,to),when)|Edge{from,to,when}).collect();
    Ok(g)
}
#[derive(Serialize,Deserialize)]
struct Entry{graph:Graph,proof:ExactProof}
#[derive(Serialize,Deserialize)]
struct Disk{version:u32,entries:Vec<Entry>,#[serde(default)]queries:Vec<Query>}
#[derive(Serialize,Deserialize)]
struct Query{site:String,entry:usize}
#[derive(Debug,Default,Serialize)]
pub struct Stats{pub hits:usize,pub misses:usize,pub entries:usize,pub repaired:usize,pub reused_witness_bits:usize,pub full_derivations:usize,pub query_hits:usize,pub query_repairs:usize,pub queries:usize}
#[derive(Default)]
pub struct Cache{entries:BTreeMap<Graph,ExactProof>,pub hits:usize,pub misses:usize,repaired:usize,reused_witness_bits:usize,full_derivations:usize,queries:BTreeMap<String,Graph>,query_hits:usize,query_repairs:usize}
impl Cache{
    pub fn stats(&self)->Stats{Stats{hits:self.hits,misses:self.misses,entries:self.entries.len(),repaired:self.repaired,reused_witness_bits:self.reused_witness_bits,full_derivations:self.full_derivations,query_hits:self.query_hits,query_repairs:self.query_repairs,queries:self.queries.len()}}
    pub fn solve(&mut self,g:&Graph)->Result<Certificate>{self.solve_internal(g,None)}
    pub fn solve_at(&mut self,g:&Graph,site:&str)->Result<Certificate>{
        if site.len()>1024{return self.solve(g);}
        self.solve_internal(g,Some(site))
    }
    fn remember(&mut self,site:Option<&str>,key:&Graph){
        if let Some(site)=site{if self.entries.contains_key(key)&&(self.queries.len()<MAX_QUERIES||self.queries.contains_key(site)){self.queries.insert(site.into(),key.clone());}}
    }
    fn solve_internal(&mut self,g:&Graph,site:Option<&str>)->Result<Certificate>{
        let key=canonical(g)?;
        if let Some(p)=self.entries.get(&key){
            verify_exact(g,p)?;let cert=p.certificate.clone();self.hits+=1;
            if site.and_then(|x|self.queries.get(x))==Some(&key){self.query_hits+=1;}
            self.remember(site,&key);return Ok(cert);
        }
        self.misses+=1;
        // Bounded selection of structurally compatible witnesses. Reuse is
        // optional; exact graph equality remains the fast path.
        let prior=site.and_then(|x|self.queries.get(x)).filter(|g|g.worlds==key.worlds&&g.allocated==key.allocated).and_then(|g|self.entries.get(g));
        let contextual=prior.is_some();
        let candidate=prior.or_else(||self.entries.iter().rev().take(32).filter(|(g,_)|g.worlds==key.worlds&&g.allocated==key.allocated)
            .min_by_key(|(g,_)|g.roots.iter().zip(&key.roots).filter(|(a,b)|a!=b).count()+g.edges.len().abs_diff(key.edges.len()))
            .map(|(_,p)|p));
        let p=if let Some(old)=candidate{
            let (p,reused)=repair_exact(&key,old)?;
            self.repaired+=1;if contextual{self.query_repairs+=1;}self.reused_witness_bits+=reused;p
        }else{self.full_derivations+=1;derive(&key)?};
        let cert=p.certificate.clone();
        if self.entries.len()<MAX_ENTRIES{self.entries.insert(key.clone(),p);}
        self.remember(site,&key);Ok(cert)
    }
    pub fn load(path:&Path)->std::result::Result<Self,String>{
        let f=match fs::File::open(path){Ok(f)=>f,Err(e) if e.kind()==std::io::ErrorKind::NotFound=>return Ok(Self::default()),Err(e)=>return Err(e.to_string())};
        let mut data=Vec::new();f.take((MAX_BYTES+1) as u64).read_to_end(&mut data).map_err(|e|e.to_string())?;
        if data.len()>MAX_BYTES{return Err("PAC cache file exceeds budget".into());}
        let disk:Disk=serde_json::from_slice(&data).map_err(|e|format!("invalid PAC cache: {e}"))?;
        if disk.version!=FORMAT||disk.entries.len()>MAX_ENTRIES||disk.queries.len()>MAX_QUERIES{return Err("PAC cache version or entry budget mismatch".into());}
        let mut cache=Self::default();
        let mut keys=Vec::new();
        for e in disk.entries{
            let g=canonical(&e.graph).map_err(str::to_owned)?;
            verify_exact(&g,&e.proof).map_err(str::to_owned)?;
            keys.push(g.clone());
            if cache.entries.insert(g,e.proof).is_some(){return Err("duplicate PAC cache key".into());}
        }
        for q in disk.queries{
            if q.site.len()>1024{return Err("invalid PAC query site".into());}
            let g=keys.get(q.entry).ok_or("invalid PAC query dependency")?.clone();
            if cache.queries.insert(q.site,g).is_some(){return Err("duplicate PAC query site".into());}
        }
        Ok(cache)
    }
    pub fn save(&self,path:&Path)->std::result::Result<(),String>{
        let index:BTreeMap<_,_>=self.entries.keys().enumerate().map(|(i,g)|(g,i)).collect();
        let queries=self.queries.iter().filter_map(|(site,g)|index.get(g).map(|&entry|Query{site:site.clone(),entry})).collect();
        let disk=Disk{version:FORMAT,entries:self.entries.iter().map(|(g,p)|Entry{graph:g.clone(),proof:p.clone()}).collect(),queries};
        let data=serde_json::to_vec(&disk).map_err(|e|e.to_string())?;
        if data.len()>MAX_BYTES{return Err("PAC cache exceeds disk budget".into());}
        if let Some(dir)=path.parent(){if !dir.as_os_str().is_empty(){fs::create_dir_all(dir).map_err(|e|e.to_string())?;}}
        let mut tmp=path.as_os_str().to_os_string();tmp.push(format!(".{}.tmp",std::process::id()));
        let tmp=std::path::PathBuf::from(tmp);
        let mut f=fs::OpenOptions::new().write(true).create_new(true).open(&tmp).map_err(|e|e.to_string())?;
        let res=(||->std::io::Result<()>{f.write_all(&data)?;f.sync_all()?;drop(f);fs::rename(&tmp,path)})();
        if res.is_err(){let _=fs::remove_file(&tmp);}
        res.map_err(|e|e.to_string())
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]fn exact_witness_rejects_conservative_forgery(){
        let g=Graph{worlds:3,allocated:vec![3,3,3],roots:vec![1,0,0],edges:vec![Edge{from:0,to:1,when:1},Edge{from:1,to:0,when:3}]};
        let p=derive(&g).unwrap();assert_eq!(p.certificate.keep,vec![1,1,0]);
        let mut fake=p.clone();fake.certificate.keep[2]=1;fake.certificate.drop[2]=2;
        assert!(crate::verify(&g,&fake.certificate).is_ok());assert!(verify_exact(&g,&fake).is_err());
        let mut fake=p;fake.witness.reverse();assert!(verify_exact(&g,&fake).is_err());
    }
    #[test]fn repair_matches_fresh_oracle_on_edge_and_root_edits(){
        let mut seed=1337u64;
        let mut random=||{seed^=seed<<13;seed^=seed>>7;seed^=seed<<17;seed&15};
        let mut g=Graph{worlds:15,allocated:vec![15;8],roots:vec![0;8],edges:vec![]};
        for from in 0..8{for to in 0..8{g.edges.push(Edge{from,to,when:random()});}}
        g.roots[0]=15;
        let mut p=derive(&g).unwrap();let mut reused=0;
        for i in 0..1024{
            if i%2==0{g.roots[i%8]=random();}else{g.edges[i%64].when=random();}
            let (next,bits)=repair_exact(&g,&p).unwrap();reused+=bits;
            assert_eq!(next.certificate,g.solve().unwrap());p=next;
        }
        assert!(reused>0);
    }
    #[test]fn cache_canonicalizes_parallel_edges(){
        let mut c=Cache::default();let mut g=Graph{worlds:3,allocated:vec![3,3],roots:vec![3,0],edges:vec![Edge{from:0,to:1,when:3}]};
        c.solve(&g).unwrap();g.edges=vec![Edge{from:0,to:1,when:2},Edge{from:0,to:1,when:1}];
        c.solve(&g).unwrap();assert_eq!((c.hits,c.misses),(1,1));
        g.roots[0]=0;c.solve(&g).unwrap();assert_eq!((c.hits,c.misses),(1,2));
    }
}
