//! A deliberately narrow induction certificate recognizer for verified CIR.
//! Proofs are derived from the actual IR, never supplied by an Agent.
//! No guessed range, profile assumption or unchecked floating conversion.
use crate::{cir::{self,Inst},hir::Kind};
use std::collections::{BTreeMap,BTreeSet};
#[derive(Default)]
pub struct Proofs{
    pub slots:BTreeSet<usize>,
    pub safe:BTreeSet<(usize,usize)>, // (owned object, guarded header register)
    pub steps:BTreeMap<usize,(usize,bool)>, // result -> (header register, decrement)
    pub zero_elided:BTreeSet<usize>, // site with dominating full overwrite
    pub compares:BTreeMap<usize,(usize,Option<usize>)>, // result -> (index, length); None: >= 0
}
fn number(xs:&[Inst],r:usize,n:f64)->bool{xs.iter().any(|x|matches!(x,Inst::Number{dst,bits} if *dst==r&&*bits==n.to_bits()))}
fn length(xs:&[Inst],r:usize)->Option<usize>{xs.iter().find_map(|x|match x{Inst::OwnedLength{object,dst} if dst.reg==r=>Some(*object),_=>None})}
fn stores(xs:&[Inst],slot:usize)->usize{xs.iter().map(|x|match x{
    Inst::SlotStore{slot:s,..} if *s==slot=>1,
    Inst::If{yes,no,..}|Inst::Join{yes,no,..}=>stores(yes,slot)+stores(no,slot),
    Inst::Loop{header,body,..}=>stores(header,slot)+stores(body,slot),
    _=>0
}).sum()}
fn touches(xs:&[Inst],id:usize)->bool{xs.iter().any(|x|match x{
    Inst::OwnedAlloc{object,..}|Inst::Alloc{object}=>*object==id,
    Inst::Release{drop,..}=>drop.contains(&id),
    Inst::If{yes,no,..}|Inst::Join{yes,no,..}=>touches(yes,id)||touches(no,id),
    Inst::Loop{header,body,..}=>touches(header,id)||touches(body,id),
    _=>false,
})}
fn inspect(prefix:&[Inst],header:&[Inst],cond:usize,body:&[Inst],all:&[Inst],p:&mut Proofs){
    // No effectful header, no branch or nested loop in the candidate body.
    if !header.iter().all(|x|matches!(x,Inst::Number{..}|Inst::SlotLoad{..}|Inst::OwnedLength{..}|Inst::Binary{..}))
        ||!matches!(body.last(),Some(Inst::Continue))
        ||body.iter().any(|x|matches!(x,Inst::If{..}|Inst::Join{..}|Inst::Loop{..}|Inst::Break|Inst::Return{..})){return;}
    let Some((op,idx,bound))=header.iter().find_map(|x|match x{
        Inst::Binary{dst,operator,left,right} if dst.reg==cond=>Some((operator.as_str(),left.reg,right.reg)),_=>None
    })else{return;};
    let Some(slot)=header.iter().find_map(|x|match x{Inst::SlotLoad{slot,dst} if dst.reg==idx&&dst.kind==Kind::Num=>Some(*slot),_=>None})else{return;};
    if stores(all,slot)!=1{return;}
    let Some((pos,init))=prefix.iter().enumerate().find_map(|(i,x)|match x{Inst::SlotInit{slot:s,value} if *s==slot=>Some((i,value.reg)),_=>None})else{return;};
    let reverse=op==">="&&number(header,bound,0.0);
    let object=if op=="<"&&number(&prefix[..pos],init,0.0){
        let Some(id)=length(header,bound)else{return;};id
    }else if reverse{
        let Some((len,one))=prefix[..pos].iter().find_map(|x|match x{Inst::Binary{dst,operator,left,right} if dst.reg==init&&operator=="-"=>Some((left.reg,right.reg)),_=>None})else{return;};
        if !number(&prefix[..pos],one,1.0){return;}
        let Some((at,id))=prefix[..pos].iter().enumerate().find_map(|(i,x)|match x{Inst::OwnedLength{object,dst} if dst.reg==len=>Some((i,*object)),_=>None})else{return;};
        // The reverse initializer and loop condition refer to the same live
        // allocation instance, even when its site is reused in an outer loop.
        if touches(&prefix[at+1..],id){return;}id
    }else{return;};
    if touches(body,object){return;}
    let Some((at,step))=body.iter().enumerate().find_map(|(i,x)|match x{Inst::SlotStore{slot:s,value} if *s==slot=>Some((i,value.reg)),_=>None})else{return;};
    let Some((left,right,operator))=body[..at].iter().find_map(|x|match x{Inst::Binary{dst,operator,left,right} if dst.reg==step=>Some((left.reg,right.reg,operator.as_str())),_=>None})else{return;};
    if left!=idx||operator!=if reverse{"-"}else{"+"}||!(number(&body[..at],right,1.0)||number(header,right,1.0)||number(prefix,right,1.0)){return;}
    // Every taken iteration starts with an integer in [0,L); next header
    // is in [0,L] or [-1,L-1]. L is an unchanged owned length <=4096.
    // All arithmetic is exact in binary64 and signed i32, including L=0.
    p.slots.insert(slot);p.safe.insert((object,idx));p.steps.insert(step,(idx,reverse));
    p.compares.insert(cond,(idx,if reverse{None}else{Some(bound)}));
    if !reverse&&body.iter().any(|x|matches!(x,Inst::OwnedStore{object:id,index,..} if *id==object&&index.reg==idx))
        &&!body.iter().any(|x|matches!(x,Inst::OwnedLoad{object:id,..} if *id==object)){
        if let Some(at)=prefix.iter().rposition(|x|matches!(x,Inst::OwnedAlloc{object:id,..} if *id==object)){
            // Allocation and fill are in one linear block. No read, release,
            // hidden call, or branch can observe the uninitialized contents.
            if prefix[at+1..].iter().all(|x|matches!(x,
                Inst::Number{..}|Inst::Boolean{..}|Inst::SlotInit{..}|Inst::SlotLoad{..}|Inst::SlotStore{..}
                |Inst::OwnedLength{..}|Inst::Binary{..}|Inst::Unary{..}|Inst::Select{..})){
                p.zero_elided.insert(object);
            }
        }
    }
}
fn walk(xs:&[Inst],all:&[Inst],p:&mut Proofs){for(i,x)in xs.iter().enumerate(){match x{
    Inst::Loop{header,cond,body}=>{inspect(&xs[..i],header,cond.reg,body,all,p);walk(header,all,p);walk(body,all,p);}
    Inst::If{yes,no,..}|Inst::Join{yes,no,..}=>{walk(yes,all,p);walk(no,all,p);}
    _=>{}
}}}
pub fn derive(f:&cir::Function)->Proofs{let mut p=Proofs::default();walk(&f.body,&f.body,&mut p);p}
