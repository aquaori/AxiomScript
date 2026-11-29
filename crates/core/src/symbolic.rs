//! Canonical reduced ordered BDD predicates for guarded heap graphs.
//! This is a budgeted symbolic domain, not a complete arbitrary TS analyzer.
use std::collections::{BTreeMap,VecDeque};
use crate::{Result,cir::{self,Inst}};
use serde::Serialize;
pub type Id=u32;
pub const FALSE:Id=0;
pub const TRUE:Id=1;
const TERMINAL:u16=u16::MAX;
const MAX_VARIABLES:u16=512;
#[derive(Debug,Clone,Copy)]
struct Node{var:u16,lo:Id,hi:Id}
#[derive(Debug,Clone,Copy,PartialEq,Eq,PartialOrd,Ord)]
enum Op{And,Or,Xor}
pub struct Bdd{
    nodes:Vec<Node>,
    unique:BTreeMap<(u16,Id,Id),Id>,
    computed:BTreeMap<(Op,Id,Id),Id>,
    node_budget:usize, operation_budget:usize, operations:usize,
}
impl Bdd{
    pub fn new(node_budget:usize,operation_budget:usize)->Self{
        Self{nodes:vec![Node{var:TERMINAL,lo:0,hi:0},Node{var:TERMINAL,lo:1,hi:1}],
            unique:BTreeMap::new(),computed:BTreeMap::new(),node_budget:node_budget.max(2),operation_budget,operations:0}
    }
    pub fn nodes(&self)->usize{self.nodes.len()}
    fn node(&self,id:Id)->Result<Node>{self.nodes.get(id as usize).copied().ok_or("invalid BDD id")}
    fn mk(&mut self,var:u16,lo:Id,hi:Id)->Result<Id>{
        let l=self.node(lo)?;let h=self.node(hi)?;
        if lo==hi{return Ok(lo);}
        if var>=MAX_VARIABLES||l.var<=var||h.var<=var{return Err("invalid BDD variable order or budget");}
        let k=(var,lo,hi);
        if let Some(id)=self.unique.get(&k){return Ok(*id);}
        if self.nodes.len()>=self.node_budget||self.nodes.len()>=u32::MAX as usize{return Err("BDD node budget exceeded");}
        let id=self.nodes.len() as Id;
        self.nodes.push(Node{var,lo,hi});self.unique.insert(k,id);Ok(id)
    }
    pub fn var(&mut self,v:u16)->Result<Id>{self.mk(v,FALSE,TRUE)}
    fn apply(&mut self,op:Op,a:Id,b:Id)->Result<Id>{
        let (a,b)=if a<=b{(a,b)}else{(b,a)};
        let an=self.node(a)?;let bn=self.node(b)?;
        match op{
            Op::And=>{if a==FALSE{return Ok(FALSE);}if a==TRUE||a==b{return Ok(b);}}
            Op::Or=>{if a==FALSE||a==b{return Ok(b);}if a==TRUE{return Ok(TRUE);}}
            Op::Xor=>{if a==FALSE{return Ok(b);}if a==b{return Ok(FALSE);}}
        }
        let key=(op,a,b);
        if let Some(r)=self.computed.get(&key){return Ok(*r);}
        self.operations+=1;
        if self.operations>self.operation_budget{return Err("BDD operation budget exceeded");}
        let v=an.var.min(bn.var);
        if v==TERMINAL{return Err("invalid terminal operation");}
        let (al,ah)=if an.var==v{(an.lo,an.hi)}else{(a,a)};
        let (bl,bh)=if bn.var==v{(bn.lo,bn.hi)}else{(b,b)};
        let lo=self.apply(op,al,bl)?;let hi=self.apply(op,ah,bh)?;
        let r=self.mk(v,lo,hi)?;self.computed.insert(key,r);Ok(r)
    }
    pub fn and(&mut self,a:Id,b:Id)->Result<Id>{self.apply(Op::And,a,b)}
    pub fn or(&mut self,a:Id,b:Id)->Result<Id>{self.apply(Op::Or,a,b)}
    pub fn not(&mut self,a:Id)->Result<Id>{self.apply(Op::Xor,a,TRUE)}
    pub fn implies(&mut self,a:Id,b:Id)->Result<bool>{let n=self.not(b)?;Ok(self.and(a,n)?==FALSE)}
    pub fn evaluate(&self,mut id:Id,assignment:&[bool])->Result<bool>{
        while id>TRUE{
            let n=self.node(id)?;
            id=if *assignment.get(n.var as usize).ok_or("missing BDD variable")?{n.hi}else{n.lo};
        }
        Ok(id==TRUE)
    }
}
#[derive(Debug,Clone)]
pub struct Edge{pub from:usize,pub to:usize,pub when:Id}
#[derive(Debug,Clone)]
pub struct Graph{pub universe:Id,pub allocated:Vec<Id>,pub roots:Vec<Id>,pub edges:Vec<Edge>}
#[derive(Debug,Clone)]
pub struct Certificate{pub keep:Vec<Id>,pub drop:Vec<Id>}
impl Graph{
    fn validate(&self,m:&mut Bdd)->Result<()>{
        let n=self.allocated.len();
        m.node(self.universe)?;
        if self.roots.len()!=n{return Err("symbolic root length mismatch");}
        for (&a,&r) in self.allocated.iter().zip(&self.roots){
            if !m.implies(a,self.universe)?||!m.implies(r,a)?{return Err("invalid symbolic allocation or root");}
        }
        for e in &self.edges{
            if e.from>=n||e.to>=n{return Err("invalid symbolic edge");}
            let both=m.and(self.allocated[e.from],self.allocated[e.to])?;
            if !m.implies(e.when,both)?{return Err("symbolic edge outside live worlds");}
        }
        Ok(())
    }
    pub fn solve(&self,m:&mut Bdd)->Result<Certificate>{
        self.validate(m)?;
        let mut adj=vec![Vec::new();self.allocated.len()];
        for e in &self.edges{adj[e.from].push((e.to,e.when));}
        let mut keep=self.roots.clone();let mut pending=keep.clone();
        let mut q:VecDeque<_>=(0..keep.len()).filter(|&i|keep[i]!=FALSE).collect();
        let mut updates=0usize;
        while let Some(u)=q.pop_front(){
            let delta=std::mem::replace(&mut pending[u],FALSE);
            for &(v,when) in &adj[u]{
                let flow=m.and(delta,when)?;let absent=m.not(keep[v])?;let add=m.and(flow,absent)?;
                if add!=FALSE{
                    updates+=1;if updates>1_000_000{return Err("symbolic propagation budget exceeded");}
                    keep[v]=m.or(keep[v],add)?;
                    if pending[v]==FALSE{q.push_back(v);}
                    pending[v]=m.or(pending[v],add)?;
                }
            }
        }
        let mut drop=Vec::new();
        for (&a,&k) in self.allocated.iter().zip(&keep){let nk=m.not(k)?;drop.push(m.and(a,nk)?);}
        let c=Certificate{keep,drop};self.verify(m,&c)?;Ok(c)
    }
    pub fn verify(&self,m:&mut Bdd,c:&Certificate)->Result<()>{
        self.validate(m)?;
        let n=self.allocated.len();
        if c.keep.len()!=n||c.drop.len()!=n{return Err("symbolic certificate length");}
        for i in 0..n{
            if m.and(c.keep[i],c.drop[i])?!=FALSE||m.or(c.keep[i],c.drop[i])?!=self.allocated[i]||!m.implies(self.roots[i],c.keep[i])?{
                return Err("invalid symbolic partition or root");
            }
        }
        for e in &self.edges{
            let crossing=m.and(c.keep[e.from],e.when)?;
            if !m.implies(crossing,c.keep[e.to])?{return Err("symbolic retained edge crosses cut");}
        }
        Ok(())
    }
}
/// Independent symbolic release-coverage audit of structured CIR. Branches
/// conservatively use independent predicates; loop scopes are checked per
/// iteration, after the temporal checker has proved an empty boundary heap.
#[derive(Debug,Default,Serialize)]
pub struct Audit{pub scopes:usize,pub variables:usize,pub nodes:usize,pub allocation_sites:usize}
#[derive(Default)]
struct Coverage{alloc:BTreeMap<usize,Id>,release:BTreeMap<usize,Id>,next:u16}
fn walk(xs:&[Inst],guard:Id,m:&mut Bdd,c:&mut Coverage,a:&mut Audit)->Result<()>{
    for x in xs{
        match x{
            Inst::Alloc{object}|Inst::OwnedAlloc{object,..}=>{
                if c.alloc.insert(*object,guard).is_some(){return Err("duplicate symbolic allocation site");}
            }
            Inst::Release{drop,..}=>for object in drop{
                let allocated=*c.alloc.get(object).ok_or("release without allocation in symbolic scope")?;
                let previous=*c.release.get(object).unwrap_or(&FALSE);
                if !m.implies(guard,allocated)?||m.and(previous,guard)?!=FALSE{return Err("overlapping or unallocated symbolic release");}
                c.release.insert(*object,m.or(previous,guard)?);
            }
            Inst::If{yes,no,..}|Inst::Join{yes,no,..}=>{
                let p=m.var(c.next)?;c.next+=1;
                let np=m.not(p)?;let y=m.and(guard,p)?;let n=m.and(guard,np)?;
                walk(yes,y,m,c,a)?;walk(no,n,m,c,a)?;
            }
            Inst::Loop{header,body,..}=>{scope(header,a)?;scope(body,a)?;}
            _=>{}
        }
    }
    Ok(())
}
fn scope(xs:&[Inst],a:&mut Audit)->Result<()>{
    let mut m=Bdd::new(500_000,2_000_000);
    let mut c=Coverage::default();
    walk(xs,TRUE,&mut m,&mut c,a)?;
    for (id,allocated) in &c.alloc{
        if c.release.get(id).copied().unwrap_or(FALSE)!=*allocated{return Err("symbolic allocation/release coverage mismatch");}
    }
    a.scopes+=1;a.variables+=c.next as usize;a.nodes+=m.nodes();a.allocation_sites+=c.alloc.len();Ok(())
}
pub fn audit(module:&cir::Module)->Result<Audit>{
    let mut a=Audit::default();
    for f in &module.functions{scope(&f.body,&mut a)?;}
    Ok(a)
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]fn contradictory_edges(){
        let mut m=Bdd::new(10_000,100_000);
        let p=m.var(0).unwrap();let n=m.not(p).unwrap();
        let g=Graph{universe:TRUE,allocated:vec![TRUE,TRUE],roots:vec![p,FALSE],edges:vec![Edge{from:0,to:1,when:n}]};
        let c=g.solve(&mut m).unwrap();assert_eq!(c.keep,vec![p,FALSE]);assert_eq!(c.drop[1],TRUE);
        assert!(g.verify(&mut m,&Certificate{keep:vec![FALSE,FALSE],drop:vec![TRUE,TRUE]}).is_err());
    }
    #[test]fn represents_128_variables_without_enumerating_worlds(){
        let mut m=Bdd::new(50_000,100_000);let mut p=TRUE;
        for i in (0..128).rev(){let v=m.var(i).unwrap();p=m.and(p,v).unwrap();}
        assert!(m.evaluate(p,&[true;128]).unwrap());
        let mut a=[true;128];a[95]=false;assert!(!m.evaluate(p,&a).unwrap());
        assert!(m.nodes()<512);
    }
    fn pred(m:&mut Bdd,mask:u64)->Id{
        let a=m.var(0).unwrap();let b=m.var(1).unwrap();let na=m.not(a).unwrap();let nb=m.not(b).unwrap();
        let mut p=FALSE;for w in 0..4{
            if mask&(1<<w)!=0{let x=m.and(if w&1!=0{a}else{na},if w&2!=0{b}else{nb}).unwrap();p=m.or(p,x).unwrap();}
        }p
    }
    #[test]fn compare_finite_world_oracle(){
        let mut seed=91u64;
        let mut random=||{seed^=seed<<13;seed^=seed>>7;seed^=seed<<17;seed&15};
        let mut m=Bdd::new(50_000,100_000);
        for _ in 0..2048{
            let roots:Vec<_>=(0..4).map(|_|random()).collect();
            let edges:Vec<_>=(0..4).flat_map(|from|(0..4).map(move|to|(from,to))).map(|(from,to)|crate::Edge{from,to,when:random()}).collect();
            let expected=crate::Graph{worlds:15,allocated:vec![15;4],roots:roots.clone(),edges:edges.clone()}.solve().unwrap();
            let g=Graph{universe:TRUE,allocated:vec![TRUE;4],roots:roots.iter().map(|r|pred(&mut m,*r)).collect(),
                edges:edges.iter().map(|e|Edge{from:e.from,to:e.to,when:pred(&mut m,e.when)}).collect()};
            let c=g.solve(&mut m).unwrap();
            for i in 0..4{for w in 0..4{
                assert_eq!(m.evaluate(c.keep[i],&[w&1!=0,w&2!=0]).unwrap(),expected.keep[i]&(1<<w)!=0);
            }}
        }
    }
    #[test]fn catches_missing_and_duplicate_release_guards(){
        use crate::cir::Scalar;use crate::hir::Kind;
        let p=Scalar{reg:0,kind:Kind::Bool};
        let release=Inst::Release{roots:vec![],drop:vec![1]};
        let mut a=Audit::default();
        assert!(scope(&[Inst::Alloc{object:1},Inst::If{cond:p,yes:vec![release.clone()],no:vec![release.clone()]}],&mut a).is_ok());
        assert!(scope(&[Inst::Alloc{object:1},Inst::If{cond:p,yes:vec![release.clone()],no:vec![]}],&mut a).is_err());
        assert!(scope(&[Inst::Alloc{object:1},release.clone(),release],&mut a).is_err());
    }
}
