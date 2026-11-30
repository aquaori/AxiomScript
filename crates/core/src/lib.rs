#![forbid(unsafe_code)]
//! Experimental finite-world kernel. World masks represent *supplied* abstract
//! state facts, not independently established facts about arbitrary TS.
use std::collections::{BTreeMap, VecDeque};
use serde::{Serialize,Deserialize};

pub type Mask = u64;

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Edge {
    pub from: usize,
    pub to: usize,
    pub when: Mask,
}
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Graph {
    pub worlds: Mask,
    pub allocated: Vec<Mask>,
    pub roots: Vec<Mask>,
    pub edges: Vec<Edge>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Certificate {
    pub keep: Vec<Mask>,
    pub drop: Vec<Mask>,
}
pub type Result<T> = std::result::Result<T, &'static str>;

impl Graph {
    pub fn validate(&self) -> Result<()> {
        let n = self.allocated.len();
        if self.worlds == 0 || self.roots.len() != n {
            return Err("invalid world universe or root vector");
        }
        for (&a, &r) in self.allocated.iter().zip(&self.roots) {
            if a & !self.worlds != 0 || r & !a != 0 {
                return Err("invalid allocation/root predicate");
            }
        }
        for e in &self.edges {
            if e.from >= n || e.to >= n {
                return Err("invalid edge index");
            }
            if e.when & !(self.allocated[e.from] & self.allocated[e.to]) != 0 {
                return Err("edge outside allocated worlds");
            }
        }
        Ok(())
    }
    /// Monotone fixed point; each (vertex, world) is added at most once.
    pub fn solve(&self) -> Result<Certificate> {
        self.validate()?;
        let n = self.allocated.len();
        let mut adj = vec![Vec::new(); n];
        for e in &self.edges {
            adj[e.from].push((e.to, e.when));
        }
        let mut keep = self.roots.clone();
        let mut todo: VecDeque<usize> = (0..n).filter(|&i| keep[i] != 0).collect();
        let mut pending = keep.clone();
        while let Some(u) = todo.pop_front() {
            let delta = std::mem::take(&mut pending[u]);
            if delta == 0 { continue; }
            for &(v, when) in &adj[u] {
                let add = delta & when & !keep[v];
                if add != 0 {
                    keep[v] |= add;
                    if pending[v] == 0 { todo.push_back(v); }
                    pending[v] |= add;
                }
            }
        }
        let drop = self.allocated.iter().zip(&keep).map(|(&a, &k)| a & !k).collect();
        let c = Certificate { keep, drop };
        verify(self, &c)?;
        Ok(c)
    }
}

/// Independent certificate check. Does not execute the solver.
pub fn verify(g: &Graph, c: &Certificate) -> Result<()> {
    g.validate()?;
    let n = g.allocated.len();
    if c.keep.len() != n || c.drop.len() != n { return Err("wrong certificate length"); }
    for i in 0..n {
        let (k,d) = (c.keep[i], c.drop[i]);
        if k & d != 0 || k | d != g.allocated[i] { return Err("invalid live partition"); }
        if g.roots[i] & !k != 0 { return Err("root released"); }
    }
    for e in &g.edges {
        if c.keep[e.from] & e.when & !c.keep[e.to] != 0 {
            return Err("retained reference crosses release cut");
        }
    }
    Ok(())
}

/// PAC experiment: exact semantic-key reuse, with verification even on cache
/// hits. This is deliberately an in-memory cache, not a durable artifact cache.
#[derive(Default)]
pub struct ProofCache {
    entries: BTreeMap<Graph, Certificate>,
    pub hits: usize,
    pub misses: usize,
}
impl ProofCache {
    pub fn solve(&mut self, graph: &Graph) -> Result<Certificate> {
        graph.validate()?;
        let mut key = graph.clone();
        key.edges.sort();
        key.edges.dedup();
        if let Some(c) = self.entries.get(&key) {
            verify(graph,c)?;
            self.hits += 1;
            return Ok(c.clone());
        }
        self.misses += 1;
        let c = graph.solve()?;
        self.entries.insert(key,c.clone());
        Ok(c)
    }
}

pub mod regions;
pub mod mincut;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserves_branch_correlation() {
        let g = Graph { worlds:3, allocated:vec![3,3], roots:vec![1,0],
            edges:vec![Edge{from:0,to:1,when:2}] };
        let c=g.solve().unwrap();
        assert_eq!(c.keep,vec![1,0]);
        assert_eq!(c.drop,vec![2,3]);
        assert!(verify(&g,&Certificate{keep:vec![0,0],drop:vec![3,3]}).is_err());
    }
    #[test]
    fn cycle_without_root_is_reclaimed() {
        let g=Graph{worlds:1,allocated:vec![1,1],roots:vec![0,0],
            edges:vec![Edge{from:0,to:1,when:1},Edge{from:1,to:0,when:1}]};
        assert_eq!(g.solve().unwrap().drop,vec![1,1]);
    }
    #[test]
    fn malformed_graph_rejected() {
        let g=Graph{worlds:1,allocated:vec![1,0],roots:vec![0,0],
            edges:vec![Edge{from:0,to:1,when:1}]};
        assert!(g.solve().is_err());
    }
    #[test]
    fn exhaustive_two_worlds_three_vertices() {
        let edges:Vec<_>=(0..3).flat_map(|u|(0..3).filter(move|&v|v!=u).map(move|v|(u,v))).collect();
        fn reachable(state:usize,edges:&[(usize,usize)])->u64{
            let mut r=(state>>6) as u64;
            for _ in 0..3 {
                for (i,&(u,v)) in edges.iter().enumerate(){
                    if state&(1<<i)!=0 && r&(1<<u)!=0 {r|=1<<v;}
                }
            }
            r
        }
        let expected:Vec<_>=(0..512).map(|s|reachable(s,&edges)).collect();
        for a in 0..512usize {for b in 0..512usize {
            let roots=(0..3).map(|i|(((a>>(6+i))&1)|(((b>>(6+i))&1)<<1)) as u64).collect();
            let es=edges.iter().enumerate().map(|(i,&(u,v))|Edge{
                from:u,to:v,when:(((a>>i)&1)|(((b>>i)&1)<<1)) as u64
            }).collect();
            let g=Graph{worlds:3,allocated:vec![3;3],roots,edges:es};
            let c=g.solve().unwrap();
            for i in 0..3 {assert_eq!(c.keep[i],((expected[a]>>i)&1)|(((expected[b]>>i)&1)<<1));}
        }}
    }
    #[test]
    fn cache_revalidates_and_invalidates() {
        let mut cache=ProofCache::default();
        let mut g=Graph{worlds:1,allocated:vec![1],roots:vec![0],edges:vec![]};
        assert_eq!(cache.solve(&g).unwrap().drop,vec![1]);
        assert_eq!(cache.solve(&g).unwrap().drop,vec![1]);
        g.roots[0]=1;
        assert_eq!(cache.solve(&g).unwrap().drop,vec![0]);
        assert_eq!((cache.hits,cache.misses),(1,2));
    }
}

pub mod hir;
pub mod cir;
pub mod lower;
pub mod cir_verify;
pub mod llvm;

pub mod symbolic;

pub mod pac;

pub mod memory;

pub mod batch;

pub mod schedule;

pub mod effects;

pub mod reuse;

pub mod induction;
