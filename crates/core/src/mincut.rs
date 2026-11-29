//! Minimum additive proof boundary for a fixed potential graph, one world.
//! Missing active edges are not inferred: the caller supplies trusted facts.
use crate::Result;
use std::collections::VecDeque;

#[derive(Debug,Clone,Copy)]
pub struct PotentialEdge {pub from:usize,pub to:usize,pub absent_cost:Option<u64>}
#[derive(Debug,Clone,PartialEq,Eq)]
pub struct Cut {pub keep:Vec<bool>,pub cost:u128}

pub fn verify(n:usize,edges:&[PotentialEdge],roots:&[usize],targets:&[usize],cut:&Cut)->Result<()> {
    if cut.keep.len()!=n {return Err("wrong cut size");}
    for &r in roots {if r>=n||!cut.keep[r] {return Err("root outside cut");}}
    for &t in targets {if t>=n||cut.keep[t] {return Err("target inside cut");}}
    let mut cost=0u128;
    for e in edges {
        if e.from>=n||e.to>=n {return Err("bad edge");}
        if cut.keep[e.from]&&!cut.keep[e.to] {
            cost=cost.checked_add(u128::from(e.absent_cost.ok_or("unproved edge crosses cut")?)).ok_or("cost overflow")?;
        }
    }
    if cost!=cut.cost {return Err("bad cut cost");}
    Ok(())
}
pub fn minimum_cut(n:usize,edges:&[PotentialEdge],roots:&[usize],targets:&[usize])->Result<Cut> {
    if n>512||edges.len()>100_000 {return Err("cut budget exceeded");}
    let total=edges.iter().map(|e|u128::from(e.absent_cost.unwrap_or(0))).sum::<u128>();
    let inf=total+1;
    let (s,t)=(n,n+1);
    let mut residual=vec![vec![0u128;n+2];n+2];
    for e in edges {
        if e.from>=n||e.to>=n {return Err("bad edge");}
        if e.from!=e.to {residual[e.from][e.to]+=e.absent_cost.map(u128::from).unwrap_or(inf);}
    }
    for &r in roots {if r>=n{return Err("bad root");}residual[s][r]=inf;}
    for &d in targets {if d>=n{return Err("bad target");}residual[d][t]=inf;}
    let mut flow=0u128;
    loop {
        let mut prev=vec![None;n+2];prev[s]=Some(s);
        let mut q=VecDeque::from([s]);
        while let Some(u)=q.pop_front() {
            for (v,&cap) in residual[u].iter().enumerate() {
                if cap>0&&prev[v].is_none(){prev[v]=Some(u);q.push_back(v);}
            }
        }
        if prev[t].is_none() {
            let cut=Cut{keep:prev[..n].iter().map(Option::is_some).collect(),cost:flow};
            verify(n,edges,roots,targets,&cut)?;
            return Ok(cut);
        }
        let mut delta=u128::MAX;let mut v=t;
        while v!=s {let u=prev[v].unwrap();delta=delta.min(residual[u][v]);v=u;}
        v=t;
        while v!=s {let u=prev[v].unwrap();residual[u][v]-=delta;residual[v][u]+=delta;v=u;}
        flow+=delta;
        if flow>=inf {return Err("no finite proof cut");}
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]fn minimum_cost(){
        let e=[PotentialEdge{from:0,to:1,absent_cost:Some(2)},PotentialEdge{from:1,to:2,absent_cost:Some(5)}];
        assert_eq!(minimum_cut(3,&e,&[0],&[2]).unwrap().cost,2);
        assert!(minimum_cut(3,&e,&[0],&[0]).is_err());
    }
    #[test]fn exhaustive_small_graphs(){
        let pairs:Vec<_>=(0..3).flat_map(|u|(0..3).filter(move|&v|u!=v).map(move|v|(u,v))).collect();
        for mask in 0..64 {
            let es:Vec<_>=pairs.iter().enumerate().map(|(i,&(from,to))|PotentialEdge{from,to,absent_cost:if mask&(1<<i)!=0{None}else{Some(i as u64+1)}}).collect();
            let mut expected=None;
            for bits in 0..8 {
                let keep:Vec<_>=(0..3).map(|i|bits&(1<<i)!=0).collect();
                if !keep[0]||keep[2] {continue;}
                let mut cost=0;let mut valid=true;
                for e in &es{if keep[e.from]&&!keep[e.to]{if let Some(c)=e.absent_cost{cost+=u128::from(c)}else{valid=false;}}}
                if valid{expected=Some(expected.map_or(cost,|x:u128|x.min(cost)));}
            }
            assert_eq!(minimum_cut(3,&es,&[0],&[2]).ok().map(|c|c.cost),expected);
        }
    }
}
