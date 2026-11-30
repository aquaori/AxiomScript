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
    pub bound_loads:BTreeSet<usize>, // exact length loaded from an unchanged scalar slot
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
// Exact integral lengths, not the planner's truncated capacity bound.
// Every reaching definition must denote an integer in [0, OWNED_CAP].
#[derive(Default)]
struct LengthDefs {
    numbers:BTreeMap<usize,u64>, loads:BTreeMap<usize,usize>,
    selects:BTreeMap<usize,(usize,usize)>, stores:BTreeMap<usize,Vec<usize>>,
}
impl LengthDefs {
    fn scan(&mut self,xs:&[Inst]){
        for x in xs {match x {
            Inst::Number{dst,bits}=>{self.numbers.insert(*dst,*bits);}
            Inst::SlotLoad{slot,dst}=>{self.loads.insert(dst.reg,*slot);}
            Inst::Select{dst,yes,no,..}=>{self.selects.insert(dst.reg,(yes.reg,no.reg));}
            Inst::SlotInit{slot,value}|Inst::SlotStore{slot,value}=>{self.stores.entry(*slot).or_default().push(value.reg);}
            Inst::If{yes,no,..}|Inst::Join{yes,no,..}=>{self.scan(yes);self.scan(no);}
            Inst::Loop{header,body,..}=>{self.scan(header);self.scan(body);}
            _=>{}
        }}
    }
    fn exact(&self,r:usize,active:&mut BTreeSet<usize>,fuel:&mut usize)->bool{
        if *fuel==0||!active.insert(r){return false;}*fuel-=1;
        let valid=if let Some(bits)=self.numbers.get(&r){
            let v=f64::from_bits(*bits);v>=0.0&&v<=cir::OWNED_CAP as f64&&v.fract()==0.0
        }else if let Some((a,b))=self.selects.get(&r){
            self.exact(*a,active,fuel)&&self.exact(*b,active,fuel)
        }else if let Some(values)=self.loads.get(&r).and_then(|s|self.stores.get(s)){
            !values.is_empty()&&values.iter().all(|&v|self.exact(v,active,fuel))
        }else{false};
        active.remove(&r);valid
    }
}
fn slot_written(xs:&[Inst],slot:usize)->bool{xs.iter().any(|x|match x{
    Inst::SlotInit{slot:s,..}|Inst::SlotStore{slot:s,..}=>*s==slot,
    Inst::If{yes,no,..}|Inst::Join{yes,no,..}=>slot_written(yes,slot)||slot_written(no,slot),
    Inst::Loop{header,body,..}=>slot_written(header,slot)||slot_written(body,slot),
    _=>false
})}
fn length_alias(prefix:&[Inst],slot:usize,bound:usize,bound_pos:Option<usize>,header:&[Inst],body:&[Inst],defs:&LengthDefs)->Option<usize>{
    if !defs.exact(bound,&mut BTreeSet::new(),&mut 4096)||slot_written(header,slot)||slot_written(body,slot){return None;}
    for (at,x) in prefix.iter().enumerate().rev(){
        let Inst::OwnedAlloc{object,length}=x else{continue;};
        if let Some(pos)=bound_pos{if at>=pos{continue;}}
        let Some(start)=prefix[..at].iter().rposition(|x|matches!(x,Inst::SlotLoad{slot:s,dst} if *s==slot&&dst.reg==length.reg))else{continue;};
        // Length is captured at the load, not at the allocation. Its source
        // slot must remain unchanged across both, all intervening code and
        // the candidate loop. The allocation instance must also remain live.
        if slot_written(&prefix[start+1..],slot)||touches(&prefix[at+1..],*object)||touches(body,*object){continue;}
        return Some(*object);
    }
    None
}
fn inspect(prefix:&[Inst],header:&[Inst],cond:usize,body:&[Inst],all:&[Inst],defs:&LengthDefs,p:&mut Proofs){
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
    let mut bound_load=None;
    let object=if op=="<"&&number(&prefix[..pos],init,0.0){
        if let Some(id)=length(header,bound){id}else{
            let Some(s)=header.iter().find_map(|x|match x{Inst::SlotLoad{slot,dst} if dst.reg==bound&&dst.kind==Kind::Num=>Some(*slot),_=>None})else{return;};
            let Some(id)=length_alias(prefix,s,bound,None,header,body,defs)else{return;};
            bound_load=Some(bound);id
        }
    }else if reverse{
        let Some((len,one))=prefix[..pos].iter().find_map(|x|match x{Inst::Binary{dst,operator,left,right} if dst.reg==init&&operator=="-"=>Some((left.reg,right.reg)),_=>None})else{return;};
        if !number(&prefix[..pos],one,1.0){return;}
        if let Some((at,id))=prefix[..pos].iter().enumerate().find_map(|(i,x)|match x{Inst::OwnedLength{object,dst} if dst.reg==len=>Some((i,*object)),_=>None}){
            if touches(&prefix[at+1..],id){return;}id
        }else{
            let Some((at,s))=prefix[..pos].iter().enumerate().find_map(|(i,x)|match x{Inst::SlotLoad{slot,dst} if dst.reg==len&&dst.kind==Kind::Num=>Some((i,*slot)),_=>None})else{return;};
            let Some(id)=length_alias(prefix,s,len,Some(at),header,body,defs)else{return;};id
        }
    }else{return;};
    if touches(body,object){return;}
    let Some((at,step))=body.iter().enumerate().find_map(|(i,x)|match x{Inst::SlotStore{slot:s,value} if *s==slot=>Some((i,value.reg)),_=>None})else{return;};
    let Some((left,right,operator))=body[..at].iter().find_map(|x|match x{Inst::Binary{dst,operator,left,right} if dst.reg==step=>Some((left.reg,right.reg,operator.as_str())),_=>None})else{return;};
    if left!=idx||operator!=if reverse{"-"}else{"+"}||!(number(&body[..at],right,1.0)||number(header,right,1.0)||number(prefix,right,1.0)){return;}
    // Every taken iteration starts with an integer in [0,L); next header
    // is in [0,L] or [-1,L-1]. L is an unchanged owned length <=4096.
    // All arithmetic is exact in binary64 and signed i32, including L=0.
    p.slots.insert(slot);p.safe.insert((object,idx));p.steps.insert(step,(idx,reverse));
    if let Some(r)=bound_load{p.bound_loads.insert(r);}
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
fn walk(xs:&[Inst],all:&[Inst],defs:&LengthDefs,p:&mut Proofs){for(i,x)in xs.iter().enumerate(){match x{
    Inst::Loop{header,cond,body}=>{inspect(&xs[..i],header,cond.reg,body,all,defs,p);walk(header,all,defs,p);walk(body,all,defs,p);}
    Inst::If{yes,no,..}|Inst::Join{yes,no,..}=>{walk(yes,all,defs,p);walk(no,all,defs,p);}
    _=>{}
}}}
pub fn derive(f:&cir::Function)->Proofs{let mut p=Proofs::default();let mut defs=LengthDefs::default();defs.scan(&f.body);walk(&f.body,&f.body,&defs,&mut p);p}
