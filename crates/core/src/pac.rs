//! PAC v1: cache only independently checkable exact reachability proofs,
//! never executable code, unverified source semantics, or model claims.
use crate::{Graph,Edge,Certificate,Mask,Result};
use serde::{Serialize,Deserialize};
use std::{collections::{BTreeMap,VecDeque},fs,io::{Read,Write},path::Path};
const FORMAT:u32=1;
const MAX_ENTRIES:usize=4096;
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
struct Disk{version:u32,entries:Vec<Entry>}
#[derive(Debug,Default,Serialize)]
pub struct Stats{pub hits:usize,pub misses:usize,pub entries:usize}
#[derive(Default)]
pub struct Cache{entries:BTreeMap<Graph,ExactProof>,pub hits:usize,pub misses:usize}
impl Cache{
    pub fn stats(&self)->Stats{Stats{hits:self.hits,misses:self.misses,entries:self.entries.len()}}
    pub fn solve(&mut self,g:&Graph)->Result<Certificate>{
        let key=canonical(g)?;
        if let Some(p)=self.entries.get(&key){
            verify_exact(g,p)?;self.hits+=1;return Ok(p.certificate.clone());
        }
        self.misses+=1;let p=derive(&key)?;
        let cert=p.certificate.clone();
        if self.entries.len()<MAX_ENTRIES{self.entries.insert(key,p);}
        Ok(cert)
    }
    pub fn load(path:&Path)->std::result::Result<Self,String>{
        let f=match fs::File::open(path){Ok(f)=>f,Err(e) if e.kind()==std::io::ErrorKind::NotFound=>return Ok(Self::default()),Err(e)=>return Err(e.to_string())};
        let mut data=Vec::new();f.take((MAX_BYTES+1) as u64).read_to_end(&mut data).map_err(|e|e.to_string())?;
        if data.len()>MAX_BYTES{return Err("PAC cache file exceeds budget".into());}
        let disk:Disk=serde_json::from_slice(&data).map_err(|e|format!("invalid PAC cache: {e}"))?;
        if disk.version!=FORMAT||disk.entries.len()>MAX_ENTRIES{return Err("PAC cache version or entry budget mismatch".into());}
        let mut cache=Self::default();
        for e in disk.entries{
            let g=canonical(&e.graph).map_err(str::to_owned)?;
            verify_exact(&g,&e.proof).map_err(str::to_owned)?;
            if cache.entries.insert(g,e.proof).is_some(){return Err("duplicate PAC cache key".into());}
        }
        Ok(cache)
    }
    pub fn save(&self,path:&Path)->std::result::Result<(),String>{
        let disk=Disk{version:FORMAT,entries:self.entries.iter().map(|(g,p)|Entry{graph:g.clone(),proof:p.clone()}).collect()};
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
    #[test]fn cache_canonicalizes_parallel_edges(){
        let mut c=Cache::default();let mut g=Graph{worlds:3,allocated:vec![3,3],roots:vec![3,0],edges:vec![Edge{from:0,to:1,when:3}]};
        c.solve(&g).unwrap();g.edges=vec![Edge{from:0,to:1,when:2},Edge{from:0,to:1,when:1}];
        c.solve(&g).unwrap();assert_eq!((c.hits,c.misses),(1,1));
        g.roots[0]=0;c.solve(&g).unwrap();assert_eq!((c.hits,c.misses),(1,2));
    }
}
