//! Bounded joint reclamation scheduling and representation search.
//! Only reorder/split release events within a straight-line block. Every
//! candidate is replayed by the independent temporal and storage checkers.
use crate::{cir::{self,Inst},cir_verify,memory::{self,Mode,ModulePlan},llvm::Target,symbolic};
use serde::Serialize;
use std::collections::BTreeSet;
type Res<T>=Result<T,String>;
#[derive(Debug,Clone,Copy,PartialEq,Eq,PartialOrd,Ord,Serialize)]
pub struct Score{pub heap_sites:usize,pub frame_bytes:usize,pub retained_site_steps:u128,pub release_ops:usize}
fn area(xs:&[Inst],live:&mut BTreeSet<usize>,steps:&mut u128,releases:&mut usize){
    for x in xs{
        match x{
            Inst::Alloc{object}|Inst::OwnedAlloc{object,..}=>{live.insert(*object);}
            Inst::Release{drop,..}=>{for id in drop{live.remove(id);}*releases+=1;}
            Inst::If{yes,no,..}|Inst::Join{yes,no,..}=>{area(yes,&mut live.clone(),steps,releases);area(no,&mut live.clone(),steps,releases);}
            Inst::Loop{header,body,..}=>{area(header,&mut live.clone(),steps,releases);area(body,&mut live.clone(),steps,releases);}
            _=>{}
        }
        *steps+=live.len() as u128;
    }
}
fn score(c:&cir::Module,p:&ModulePlan)->Score{
    let mut steps=0;let mut release_ops=0;
    for f in &c.functions{area(&f.body,&mut BTreeSet::new(),&mut steps,&mut release_ops);}
    Score{heap_sites:p.functions.iter().map(|f|f.heap_sites).sum(),frame_bytes:p.functions.iter().map(|f|f.frame_bytes).sum(),retained_site_steps:steps,release_ops}
}
#[derive(Debug,Clone,Serialize)]
pub struct Report{pub baseline:Score,pub selected:Score,pub candidates:usize,pub rejected:usize,pub accepted:usize}
#[derive(Clone)]
struct Edit{function:usize,path:Vec<(usize,u8)>,at:usize,to:usize,split:Option<usize>}
fn barrier(x:&Inst)->bool{matches!(x,Inst::If{..}|Inst::Join{..}|Inst::Loop{..}|Inst::Continue|Inst::Break|Inst::Return{..})}
fn accesses(x:&Inst,id:usize)->bool{
    match x{
        Inst::OwnedAlloc{object,..}|Inst::OwnedLength{object,..}|Inst::OwnedLoad{object,..}|Inst::OwnedStore{object,..}|Inst::Alloc{object}|Inst::Load{object,..}|Inst::ReadRef{object,..}|Inst::IndexLoad{object,..}|Inst::IndexStore{object,..}=>*object==id,
        Inst::Store{object,value,..}=>*object==id||matches!(value,cir::Value::Ref{object} if *object==id),
        Inst::Release{roots,drop}=>roots.contains(&id)||drop.contains(&id),
        _=>false,
    }
}
fn edits(xs:&[Inst],f:usize,path:&mut Vec<(usize,u8)>,out:&mut Vec<Edit>,limit:usize){
    for (at,x) in xs.iter().enumerate(){
        if out.len()>=limit{return;}
        match x{
            Inst::Release{drop,..}=>{
                let sets=std::iter::once((None,drop.clone())).chain(drop.iter().filter(|_|drop.len()>1).map(|id|(Some(*id),vec![*id])));
                for (split,ids) in sets{
                    let mut to=at;
                    while to>0&&!barrier(&xs[to-1])&&!ids.iter().any(|id|accesses(&xs[to-1],*id)){
                        to-=1;
                    }
                    // Try earliest positions, but keep a bounded set of
                    // candidates since closure/roots can invalidate a move.
                    for pos in to..at{
                        if out.len()>=limit{return;}
                        out.push(Edit{function:f,path:path.clone(),at,to:pos,split});
                    }
                }
            }
            Inst::If{yes,no,..}|Inst::Join{yes,no,..}=>{
                path.push((at,0));edits(yes,f,path,out,limit);path.pop();
                path.push((at,1));edits(no,f,path,out,limit);path.pop();
            }
            Inst::Loop{header,body,..}=>{
                path.push((at,0));edits(header,f,path,out,limit);path.pop();
                path.push((at,1));edits(body,f,path,out,limit);path.pop();
            }
            _=>{}
        }
    }
}
fn block_mut<'a>(xs:&'a mut Vec<Inst>,path:&[(usize,u8)])->Option<&'a mut Vec<Inst>>{
    if let Some((&(at,arm),rest))=path.split_first(){
        let sub=match xs.get_mut(at)?{
            Inst::If{yes,no,..}|Inst::Join{yes,no,..}=>if arm==0{yes}else{no},
            Inst::Loop{header,body,..}=>if arm==0{header}else{body},
            _=>return None,
        };
        block_mut(sub,rest)
    }else{Some(xs)}
}
fn apply(m:&cir::Module,e:&Edit)->Option<cir::Module>{
    let mut c=m.clone();let xs=block_mut(&mut c.functions.get_mut(e.function)?.body,&e.path)?;
    let Inst::Release{roots,drop}=xs.get(e.at)?.clone() else{return None;};
    if let Some(id)=e.split{
        let remaining:Vec<_>=drop.into_iter().filter(|i|*i!=id).collect();
        if remaining.is_empty(){return None;}
        xs[e.at]=Inst::Release{roots:roots.clone(),drop:remaining};
        // Root facts are conservative hints; remove only roots already freed
        // by this event (the checker independently replays graph closure).
        xs.insert(e.to,Inst::Release{roots,drop:vec![id]});
    }else{
        let r=xs.remove(e.at);xs.insert(e.to,r);
    }
    Some(c)
}
pub fn optimize(m:cir::Module,target:Target,mode:Mode,budget:usize,limit:usize)->Res<(cir::Module,ModulePlan,Report)>{
    let v=cir_verify::verify(&m)?;let p=memory::synthesize(&v,target,mode,budget)?;
    let baseline=score(&m,&p);
    let mut report=Report{baseline,selected:baseline,candidates:0,rejected:0,accepted:0};
    let (mut best,mut plan)=(m,p);
    let cap=limit.min(256);
    while report.candidates<cap{
        let mut proposals=Vec::new();
        for (i,f) in best.functions.iter().enumerate(){edits(&f.body,i,&mut Vec::new(),&mut proposals,cap-report.candidates);}
        if proposals.is_empty(){break;}
        let mut improvement=None;
        let mut next_score=report.selected;
        for e in proposals{
            report.candidates+=1;
            let Some(c)=apply(&best,&e) else{report.rejected+=1;continue;};
            let candidate=(||->Res<ModulePlan>{
                let v=cir_verify::verify(&c)?;
                symbolic::audit(&c).map_err(str::to_owned)?;
                memory::synthesize(&v,target,mode,budget)
            })();
            match candidate{
                Ok(p)=>{let s=score(&c,&p);if s<next_score{next_score=s;improvement=Some((c,p));}}
                Err(_)=>report.rejected+=1,
            }
        }
        if let Some((c,p))=improvement{best=c;plan=p;report.selected=next_score;report.accepted+=1;}else{break;}
    }
    Ok((best,plan,report))
}
#[cfg(test)]
mod tests{
    use super::*;use crate::{cir::{Function,Scalar,Value},hir::Kind};
    #[test]fn split_cut_and_reuse_physical_region(){
        let x=Scalar{reg:0,kind:Kind::Num};let y=Scalar{reg:1,kind:Kind::Num};
        let m=cir::Module{version:1,functions:vec![Function{name:"f".into(),exported:true,params:vec![x],ret:Kind::Num,body:vec![
            Inst::Alloc{object:0},Inst::Store{object:0,field:"x".into(),value:Value::from_scalar(x)},Inst::Load{object:0,field:"x".into(),dst:y},
            Inst::Alloc{object:1},Inst::Store{object:1,field:"x".into(),value:Value::from_scalar(y)},
            Inst::Release{roots:vec![],drop:vec![0,1]},Inst::Return{value:y},
        ]}]};
        let (_,p,r)=optimize(m,Target::Native,Mode::Stack,64,64).unwrap();
        assert_eq!(r.baseline.frame_bytes,16);assert_eq!(r.selected.frame_bytes,8);assert_eq!(p.functions[0].regions.len(),1);assert!(r.accepted>0);
    }
}
