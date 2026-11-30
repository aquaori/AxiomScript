//! A deliberately narrow induction certificate recognizer for verified CIR.
//! Proofs are derived from the actual IR, never supplied by an Agent.
//! No guessed range, profile assumption or unchecked floating conversion.
use crate::{cir::{self,Inst},hir::Kind};
use std::collections::{BTreeMap,BTreeSet};
#[derive(Default)]
pub struct Proofs{
    pub slots:BTreeSet<usize>,
    pub word32:BTreeSet<usize>, // finite exact integer in signed/unsigned 32-bit union
    pub word_exact:BTreeSet<usize>, // lossless i64 representation, excludes -0
    pub word_steps:BTreeMap<usize,usize>, // checked unit increment -> header index
    pub word_slots:BTreeSet<usize>, // all reaching writes satisfy word_exact
    pub integral:BTreeSet<usize>, // every finite reaching value is an integer
    pub magnitude:BTreeMap<usize,f64>, // finite bounded or NaN, never infinity
    pub nonnegative:BTreeSet<usize>, // nonnegative or NaN; excludes negative zero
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
// Must-equality of SSA values and slots to one allocation length. Copies
// introduced by Join/Loop lowering preserve the token only on every path.
#[derive(Clone,Default,PartialEq,Eq)]
struct LengthFlow{regs:BTreeSet<usize>,slots:BTreeSet<usize>}
impl LengthFlow{
    fn intersect(&self,b:&Self)->Self{
        Self{regs:self.regs.intersection(&b.regs).copied().collect(),slots:self.slots.intersection(&b.slots).copied().collect()}
    }
    fn reg(&mut self,r:usize,known:bool){if known{self.regs.insert(r);}else{self.regs.remove(&r);}}
    fn slot(&mut self,s:usize,known:bool){if known{self.slots.insert(s);}else{self.slots.remove(&s);}}
}
fn length_flow(xs:&[Inst],object:usize,state:&mut LengthFlow,fuel:&mut usize)->Option<()>{
    for x in xs{
        if *fuel==0{return None;}*fuel-=1;
        match x{
            Inst::SlotInit{slot,value}|Inst::SlotStore{slot,value}=>{state.slot(*slot,state.regs.contains(&value.reg));}
            Inst::SlotLoad{slot,dst}=>{state.reg(dst.reg,state.slots.contains(slot));}
            Inst::OwnedLength{object:id,dst}=>state.reg(dst.reg,*id==object),
            Inst::Select{dst,yes,no,..}=>state.reg(dst.reg,state.regs.contains(&yes.reg)&&state.regs.contains(&no.reg)),
            Inst::Number{dst,..}|Inst::Boolean{dst,..}=>state.reg(*dst,false),
            Inst::Unary{dst,..}|Inst::Binary{dst,..}|Inst::OwnedLoad{dst,..}|Inst::Load{dst,..}
            |Inst::IndexLoad{dst,..}|Inst::RecordLoad{dst,..}|Inst::BufferLength{dst,..}|Inst::BufferLoad{dst,..}
            |Inst::Call{dst,..}=>state.reg(dst.reg,false),
            Inst::If{yes,no,..}|Inst::Join{yes,no,..}=>{
                let mut a=state.clone();let mut b=state.clone();
                length_flow(yes,object,&mut a,fuel)?;length_flow(no,object,&mut b,fuel)?;
                *state=a.intersect(&b);
            }
            Inst::Loop{header,body,..}=>{*state=length_loop(header,body,object,state,fuel)?;}
            Inst::OwnedAlloc{object:id,..}|Inst::Alloc{object:id} if *id==object=>return None,
            Inst::Release{drop,..} if drop.contains(&object)=>return None,
            Inst::Continue|Inst::Break|Inst::Return{..}=>return None,
            _=>{}
        }
    }
    Some(())
}
fn length_loop(header:&[Inst],body:&[Inst],object:usize,before:&LengthFlow,fuel:&mut usize)->Option<LengthFlow>{
    if !matches!(body.last(),Some(Inst::Continue)){return None;}
    let mut entry=before.clone();
    // Descending must-analysis. Each iteration removes facts only. The
    // result is the common zero-or-more-iteration loop-header invariant.
    loop{
        if *fuel==0{return None;}*fuel-=1;
        let mut at_test=entry.clone();
        length_flow(header,object,&mut at_test,fuel)?;
        let mut back=at_test.clone();
        length_flow(&body[..body.len()-1],object,&mut back,fuel)?;
        let next=entry.intersect(&back);
        if next==entry{return Some(at_test);}
        entry=next;
    }
}
fn length_alias(prefix:&[Inst],bound:usize,bound_pos:Option<usize>,header:&[Inst],body:&[Inst],defs:&LengthDefs)->Option<usize>{
    for (at,x) in prefix.iter().enumerate().rev(){
        let Inst::OwnedAlloc{object,length}=x else{continue;};
        if let Some(pos)=bound_pos{if at>=pos{continue;}}
        // A capacity upper bound alone does not prove the JS length equals
        // its source. Require exact integral input and the same live instance.
        if !defs.exact(length.reg,&mut BTreeSet::new(),&mut 4096)||touches(&prefix[at+1..],*object)||touches(body,*object){continue;}
        let mut state=LengthFlow::default();state.regs.insert(length.reg);
        let mut fuel=16384;
        if length_flow(&prefix[at+1..],*object,&mut state,&mut fuel).is_none(){continue;}
        let known=if bound_pos.is_some(){state.regs.contains(&bound)}
            else{length_loop(header,body,*object,&state,&mut fuel).is_some_and(|a|a.regs.contains(&bound))};
        if known{return Some(*object);}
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
            if !header.iter().any(|x|matches!(x,Inst::SlotLoad{dst,..} if dst.reg==bound&&dst.kind==Kind::Num)){return;}
            let Some(id)=length_alias(prefix,bound,None,header,body,defs)else{return;};
            bound_load=Some(bound);id
        }
    }else if reverse{
        let Some((len,one))=prefix[..pos].iter().find_map(|x|match x{Inst::Binary{dst,operator,left,right} if dst.reg==init&&operator=="-"=>Some((left.reg,right.reg)),_=>None})else{return;};
        if !number(&prefix[..pos],one,1.0){return;}
        if let Some((at,id))=prefix[..pos].iter().enumerate().find_map(|(i,x)|match x{Inst::OwnedLength{object,dst} if dst.reg==len=>Some((i,*object)),_=>None}){
            if touches(&prefix[at+1..],id){return;}id
        }else{
            // The reverse bound may be an SSA value copied out of a prior
            // loop header. The must-flow check validates that value directly.
            let Some(id)=length_alias(prefix,len,Some(pos),header,body,defs)else{return;};id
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
// A forward index bounded by a physical u32 length, possibly divided
// by a constant stride >=1. The bound need not be integral or invariant:
// each taken iteration alone implies i < u32::MAX. All native record
// alignment, extent and index checks remain in place.
fn buffer_upper(header:&[Inst],r:usize)->bool{
    if header.iter().any(|x|matches!(x,Inst::BufferLength{dst,..} if dst.reg==r)){return true;}
    if let Some((a,b))=header.iter().find_map(|x|match x{
        Inst::Binary{dst,operator,left,right} if dst.reg==r&&operator=="/"=>Some((left.reg,right.reg)),_=>None
    }){
        return header.iter().any(|x|matches!(x,Inst::BufferLength{dst,..} if dst.reg==a))
            &&header.iter().any(|x|matches!(x,Inst::Number{dst,bits} if *dst==b&&f64::from_bits(*bits).is_finite()&&f64::from_bits(*bits)>=1.0));
    }
    false
}
// Find the single store on a structured branch path. No nested loops:
// a store there could execute twice without rechecking the outer bound.
// Verified SSA definitions and slot dominance make the ancestor prefix
// sufficient to check the actual increment, without trusting source ASTs.
fn word_step(xs:&[Inst],prefix:&[&Inst],dominating:&[&Inst],slot:usize,idx:usize)->Option<(usize,usize)>{
    let mut path=prefix.to_vec();
    for x in xs{
        match x{
            Inst::SlotStore{slot:s,value} if *s==slot=>{
                let (left,right)=path.iter().find_map(|x|match x{
                    Inst::Binary{dst,operator,left,right} if dst.reg==value.reg&&operator=="+"=>Some((left.reg,right.reg)),_=>None
                })?;
                if left!=idx&&!path.iter().any(|x|matches!(x,Inst::SlotLoad{slot:s,dst} if *s==slot&&dst.reg==left)){return None;}
                if !path.iter().chain(dominating).any(|x|matches!(x,Inst::Number{dst,bits} if *dst==right&&*bits==1.0f64.to_bits())){return None;}
                return Some((value.reg,left));
            }
            Inst::If{yes,no,..}|Inst::Join{yes,no,..}=>{
                if let Some(step)=word_step(yes,&path,dominating,slot,idx).or_else(||word_step(no,&path,dominating,slot,idx)){return Some(step);}
            }
            _=>{}
        }
        path.push(x);
    }
    None
}
fn inspect_buffer(prefix:&[Inst],header:&[Inst],cond:usize,body:&[Inst],all:&[Inst],p:&mut Proofs){
    if !header.iter().all(|x|matches!(x,Inst::Number{..}|Inst::SlotLoad{..}|Inst::BufferLength{..}|Inst::Binary{..})){return;}
    let Some((idx,len))=header.iter().find_map(|x|match x{
        Inst::Binary{dst,operator,left,right} if dst.reg==cond&&operator=="<"=>Some((left.reg,right.reg)),_=>None
    })else{return;};
    if !buffer_upper(header,len){return;}
    let Some(slot)=header.iter().find_map(|x|match x{Inst::SlotLoad{slot,dst} if dst.reg==idx&&dst.kind==Kind::Num=>Some(*slot),_=>None})else{return;};
    if p.slots.contains(&slot)||stores(all,slot)!=1{return;}
    let Some((pos,init))=prefix.iter().enumerate().find_map(|(i,x)|match x{Inst::SlotInit{slot:s,value} if *s==slot=>Some((i,value.reg)),_=>None})else{return;};
    if !prefix[..pos].iter().any(|x|matches!(x,Inst::Number{dst,bits} if *dst==init&&{
        let v=f64::from_bits(*bits);v>=0.0&&v<=u32::MAX as f64&&v.fract()==0.0&&*bits!=(-0.0f64).to_bits()
    })){return;}
    let defs:Vec<_>=prefix.iter().chain(header).collect();
    let Some((step,left))=word_step(body,&[],&defs,slot,idx)else{return;};
    if p.steps.contains_key(&step){return;}
    p.word_steps.insert(step,left);
}
fn walk(xs:&[Inst],all:&[Inst],defs:&LengthDefs,p:&mut Proofs){for(i,x)in xs.iter().enumerate(){match x{
    Inst::Loop{header,cond,body}=>{inspect(&xs[..i],header,cond.reg,body,all,defs,p);inspect_buffer(&xs[..i],header,cond.reg,body,all,p);walk(header,all,defs,p);walk(body,all,defs,p);}
    Inst::If{yes,no,..}|Inst::Join{yes,no,..}=>{walk(yes,all,defs,p);walk(no,all,defs,p);}
    _=>{}
}}}
// Finite-value integrality is closed under binary64 +,-,* and unary
// negation for integer operands; rounded finite results remain integers.
// Nonfinite values are allowed in this abstract domain and are rejected by
// the existing ordered range guard before conversion. No range assumption
// about input numbers is made. Slots are a greatest fixed point over all
// reaching stores; verified definite initialization supplies the base.
fn integral_regs(f:&cir::Function)->BTreeSet<usize>{
    #[derive(Clone,Copy,Ord,PartialOrd,Eq,PartialEq)]
    enum Fact{Reg(usize),Slot(usize)}
    use Fact::{Reg,Slot};
    type Rules=BTreeMap<Fact,Vec<Option<Vec<Fact>>>>;
    fn add(r:&mut Rules,k:Fact,d:Option<Vec<Fact>>){r.entry(k).or_default().push(d);}
    fn scan(xs:&[Inst],r:&mut Rules,init:&mut BTreeSet<usize>){
        for x in xs{match x{
            Inst::Number{dst,bits}=>{let n=f64::from_bits(*bits);add(r,Reg(*dst),if !n.is_finite()||n.fract()==0.0{Some(vec![])}else{None});}
            Inst::SlotInit{slot,value}=>{init.insert(*slot);add(r,Slot(*slot),if value.kind==Kind::Num{Some(vec![Reg(value.reg)])}else{None});}
            Inst::SlotStore{slot,value}=>add(r,Slot(*slot),if value.kind==Kind::Num{Some(vec![Reg(value.reg)])}else{None}),
            Inst::SlotLoad{slot,dst}=>add(r,Reg(dst.reg),if dst.kind==Kind::Num{Some(vec![Slot(*slot)])}else{None}),
            Inst::Binary{dst,operator,left,right}=>add(r,Reg(dst.reg),if dst.kind==Kind::Num&&matches!(operator.as_str(),"&"|"|"|"^"|"<<"|">>"|">>>"|"imul"){Some(vec![])}else if dst.kind==Kind::Num&&matches!(operator.as_str(),"+"|"-"|"*"|"%"){Some(vec![Reg(left.reg),Reg(right.reg)])}else{None}),
            Inst::Unary{dst,operator,value}=>add(r,Reg(dst.reg),if dst.kind==Kind::Num&&operator=="~"{Some(vec![])}else if dst.kind==Kind::Num&&operator=="-"{Some(vec![Reg(value.reg)])}else{None}),
            Inst::Select{dst,yes,no,..}=>add(r,Reg(dst.reg),if dst.kind==Kind::Num{Some(vec![Reg(yes.reg),Reg(no.reg)])}else{None}),
            Inst::OwnedLength{dst,..}|Inst::BufferLength{dst,..}=>add(r,Reg(dst.reg),Some(vec![])),
            Inst::Boolean{dst,..}=>add(r,Reg(*dst),None),
            Inst::OwnedLoad{dst,..}|Inst::Load{dst,..}|Inst::IndexLoad{dst,..}|Inst::RecordLoad{dst,..}|Inst::BufferLoad{dst,..}|Inst::Call{dst,..}=>add(r,Reg(dst.reg),None),
            Inst::If{yes,no,..}|Inst::Join{yes,no,..}=>{scan(yes,r,init);scan(no,r,init);}
            Inst::Loop{header,body,..}=>{scan(header,r,init);scan(body,r,init);}
            _=>{}
        }}
    }
    let mut rules=Rules::new();let mut init=BTreeSet::new();scan(&f.body,&mut rules,&mut init);
    for p in &f.params{add(&mut rules,Reg(p.reg),None);}
    let mut valid: BTreeSet<_>=rules.iter().filter_map(|(k,rs)|{
        if rs.iter().all(Option::is_some)&&match k{Reg(_)=>true,Slot(s)=>init.contains(s)}{Some(*k)}else{None}
    }).collect();
    loop{
        let next:BTreeSet<_>=valid.iter().filter(|k|rules[*k].iter().all(|r|r.as_ref().is_some_and(|deps|deps.iter().all(|d|valid.contains(d))))).copied().collect();
        if next==valid{break;}valid=next;
    }
    valid.into_iter().filter_map(|k|match k{Reg(r)=>Some(r),_=>None}).collect()
}
// Conservative absolute magnitude analysis. Bounds describe finite values or
// NaN; infinity is never admitted. A constant nonzero remainder divisor
// provides a bound independently of the dividend, breaking loop cycles.
// No branch/profile assumption; all slot writes must be bounded.
fn magnitude_regs(f:&cir::Function)->BTreeMap<usize,f64>{
    #[derive(Clone,Copy,Ord,PartialOrd,Eq,PartialEq)]
    enum Key{Reg(usize),Slot(usize)}
    use Key::{Reg,Slot};
    #[derive(Clone)]
    enum Rule{Literal(f64),Read(Key),Max(Vec<Key>),Arith(Key,Key,bool),Rem(usize)}
    let mut nums=BTreeMap::new();let mut rules=BTreeMap::new();let mut writes:BTreeMap<usize,Vec<Key>>=BTreeMap::new();
    fn scan(xs:&[Inst],nums:&mut BTreeMap<usize,f64>,rules:&mut BTreeMap<Key,Rule>,writes:&mut BTreeMap<usize,Vec<Key>>){
        for x in xs{match x{
            Inst::Number{dst,bits}=>{let v=f64::from_bits(*bits);nums.insert(*dst,v);if v.is_finite(){rules.insert(Reg(*dst),Rule::Literal(v.abs()));}else if v.is_nan(){rules.insert(Reg(*dst),Rule::Literal(0.0));}},
            Inst::SlotInit{slot,value}|Inst::SlotStore{slot,value} if value.kind==Kind::Num=>{writes.entry(*slot).or_default().push(Reg(value.reg));},
            Inst::SlotLoad{slot,dst} if dst.kind==Kind::Num=>{rules.insert(Reg(dst.reg),Rule::Read(Slot(*slot)));},
            Inst::Binary{dst,operator,left,right} if dst.kind==Kind::Num=>{
                let a=Reg(left.reg);let b=Reg(right.reg);
                let rule=match operator.as_str(){"+"|"-"=>Some(Rule::Arith(a,b,false)),"*"=>Some(Rule::Arith(a,b,true)),"%"=>Some(Rule::Rem(right.reg)),">>>"=>Some(Rule::Literal(u32::MAX as f64)),"&"|"|"|"^"|"<<"|">>"|"imul"=>Some(Rule::Literal(2147483648.0)),_=>None};
                if let Some(r)=rule{rules.insert(Reg(dst.reg),r);}
            }
            Inst::Unary{dst,operator,..} if operator=="~"=>{rules.insert(Reg(dst.reg),Rule::Literal(2147483648.0));},
            Inst::Unary{dst,operator,value} if operator=="-"=>{rules.insert(Reg(dst.reg),Rule::Read(Reg(value.reg)));},
            Inst::Select{dst,yes,no,..} if dst.kind==Kind::Num=>{rules.insert(Reg(dst.reg),Rule::Max(vec![Reg(yes.reg),Reg(no.reg)]));},
            Inst::OwnedLength{dst,..}=>{rules.insert(Reg(dst.reg),Rule::Literal(cir::OWNED_CAP as f64));},
            Inst::If{yes,no,..}|Inst::Join{yes,no,..}=>{scan(yes,nums,rules,writes);scan(no,nums,rules,writes);},
            Inst::Loop{header,body,..}=>{scan(header,nums,rules,writes);scan(body,nums,rules,writes);},
            _=>{}
        }}
    }
    scan(&f.body,&mut nums,&mut rules,&mut writes);
    for (s,defs) in writes{rules.insert(Slot(s),Rule::Max(defs));}
    let mut known:BTreeMap<Key,f64>=BTreeMap::new();
    // Starting from unknown, each inserted finite bound is a sound upper
    // bound. A bounded number of rounds only loses optimization, not safety.
    for _ in 0..128{
        let mut changed=false;
        for (&k,r) in &rules{
            let b=match r{
                Rule::Literal(x)=>Some(*x),Rule::Read(x)=>known.get(x).copied(),
                Rule::Max(xs)=>xs.iter().try_fold(0.0_f64,|a,x|known.get(x).map(|b|a.max(*b))),
                Rule::Arith(a,b,mul)=>known.get(a).zip(known.get(b)).map(|(a,b)|if *mul{a*b}else{a+b}),
                Rule::Rem(x)=>nums.get(x).filter(|v|v.is_finite()&&**v!=0.0).map(|v|v.abs()),
            };
            if let Some(b)=b.filter(|b|b.is_finite()){if known.get(&k).is_none_or(|old|b<*old){known.insert(k,b);changed=true;}}
        }
        if !changed{break;}
    }
    known.into_iter().filter_map(|(k,b)|match k{Reg(r)=>Some((r,b)),_=>None}).collect()
}
// Greatest fixed point of sign facts over all verified slot definitions.
// Positive zero is included, negative zero is excluded. NaN is allowed.
// No assumptions on function arguments or loop trip counts.
fn nonnegative_regs(f:&cir::Function)->BTreeSet<usize>{
    #[derive(Clone,Copy,Ord,PartialOrd,Eq,PartialEq)]
    enum Key{Reg(usize),Slot(usize)}
    use Key::{Reg,Slot};
    type Rules=BTreeMap<Key,Vec<Option<Vec<Key>>>>;
    fn add(r:&mut Rules,k:Key,d:Option<Vec<Key>>){r.entry(k).or_default().push(d);}
    fn scan(xs:&[Inst],r:&mut Rules,init:&mut BTreeSet<usize>){
        for x in xs{match x{
            Inst::Number{dst,bits}=>{let v=f64::from_bits(*bits);add(r,Reg(*dst),if v.is_nan()||!v.is_sign_negative(){Some(vec![])}else{None});},
            Inst::SlotInit{slot,value}=>{init.insert(*slot);add(r,Slot(*slot),if value.kind==Kind::Num{Some(vec![Reg(value.reg)])}else{None});},
            Inst::SlotStore{slot,value}=>add(r,Slot(*slot),if value.kind==Kind::Num{Some(vec![Reg(value.reg)])}else{None}),
            Inst::SlotLoad{slot,dst}=>add(r,Reg(dst.reg),if dst.kind==Kind::Num{Some(vec![Slot(*slot)])}else{None}),
            Inst::Binary{dst,operator,left,right}=>add(r,Reg(dst.reg),if dst.kind==Kind::Num{match operator.as_str(){
                "+"|"*"|"min"|"max"=>Some(vec![Reg(left.reg),Reg(right.reg)]),
                "%"=>Some(vec![Reg(left.reg)]),">>>"=>Some(vec![]),_=>None
            }}else{None}),
            Inst::Select{dst,yes,no,..}=>add(r,Reg(dst.reg),if dst.kind==Kind::Num{Some(vec![Reg(yes.reg),Reg(no.reg)])}else{None}),
            Inst::OwnedLength{dst,..}|Inst::BufferLength{dst,..}=>add(r,Reg(dst.reg),Some(vec![])),
            Inst::If{yes,no,..}|Inst::Join{yes,no,..}=>{scan(yes,r,init);scan(no,r,init);},
            Inst::Loop{header,body,..}=>{scan(header,r,init);scan(body,r,init);},
            _=>{}
        }}
    }
    let mut rules=Rules::new();let mut init=BTreeSet::new();scan(&f.body,&mut rules,&mut init);
    for p in &f.params{add(&mut rules,Reg(p.reg),None);}
    let mut valid:BTreeSet<_>=rules.iter().filter_map(|(k,rs)|if rs.iter().all(Option::is_some)&&match k{Reg(_)=>true,Slot(s)=>init.contains(s)}{Some(*k)}else{None}).collect();
    loop{let next:BTreeSet<_>=valid.iter().filter(|k|rules[*k].iter().all(|r|r.as_ref().is_some_and(|deps|deps.iter().all(|d|valid.contains(d))))).copied().collect();if next==valid{break;}valid=next;}
    valid.into_iter().filter_map(|k|match k{Reg(r)=>Some(r),_=>None}).collect()
}
// Finite word-domain closure over all reaching definitions, including loop
// carried slots. Unlike integral/magnitude, this excludes NaN and infinity.
// Only operations with unconditional finite integer results are seeds.
fn word32_regs(f:&cir::Function,exact:bool,steps:&BTreeMap<usize,usize>)->(BTreeSet<usize>,BTreeSet<usize>){
    #[derive(Clone,Copy,Ord,PartialOrd,Eq,PartialEq)]
    enum Key{Reg(usize),Slot(usize)}
    use Key::{Reg,Slot};
    type Rules=BTreeMap<Key,Vec<Vec<Key>>>;
    fn scan(xs:&[Inst],r:&mut Rules,init:&mut BTreeSet<usize>,exact:bool){
        for x in xs{match x{
            Inst::Number{dst,bits}=>{
                let v=f64::from_bits(*bits);
                if v.is_finite()&&v.fract()==0.0&&v>=i32::MIN as f64&&v<=u32::MAX as f64&&(!exact||*bits!=(-0.0f64).to_bits()){r.insert(Reg(*dst),vec![vec![]]);}
            }
            Inst::SlotInit{slot,value}|Inst::SlotStore{slot,value} if value.kind==Kind::Num=>{
                if matches!(x,Inst::SlotInit{..}){init.insert(*slot);}
                r.entry(Slot(*slot)).or_default().push(vec![Reg(value.reg)]);
            }
            Inst::SlotLoad{slot,dst} if dst.kind==Kind::Num=>{r.insert(Reg(dst.reg),vec![vec![Slot(*slot)]]);}
            Inst::Binary{dst,operator,..} if dst.kind==Kind::Num&&matches!(operator.as_str(),"&"|"|"|"^"|"<<"|">>"|">>>"|"imul")=>{r.insert(Reg(dst.reg),vec![vec![]]);}
            Inst::Unary{dst,operator,..} if dst.kind==Kind::Num&&matches!(operator.as_str(),"~"|"to_u8"|"to_i8"|"to_u16"|"to_i16"|"to_u32"|"to_i32")=>{r.insert(Reg(dst.reg),vec![vec![]]);}
            Inst::Select{dst,yes,no,..} if dst.kind==Kind::Num=>{r.insert(Reg(dst.reg),vec![vec![Reg(yes.reg),Reg(no.reg)]]);}
            Inst::OwnedLength{dst,..}|Inst::BufferLength{dst,..}=>{r.insert(Reg(dst.reg),vec![vec![]]);}
            Inst::RecordLoad{buffer,dst,..} if buffer.kind==Kind::ByteBuffer=>{r.insert(Reg(dst.reg),vec![vec![]]);}
            Inst::If{yes,no,..}|Inst::Join{yes,no,..}=>{scan(yes,r,init,exact);scan(no,r,init,exact);}
            Inst::Loop{header,body,..}=>{scan(header,r,init,exact);scan(body,r,init,exact);}
            _=>{}
        }}
    }
    let mut r=Rules::new();let mut init=BTreeSet::new();scan(&f.body,&mut r,&mut init,exact);
    for (&step,&idx) in steps{r.insert(Reg(step),vec![vec![Reg(idx)]]);}
    let mut valid:BTreeSet<_>=r.keys().filter(|k|match k{Reg(_)=>true,Slot(s)=>init.contains(s)}).copied().collect();
    loop{let next:BTreeSet<_>=valid.iter().filter(|k|r[*k].iter().flatten().all(|d|valid.contains(d))).copied().collect();if next==valid{break;}valid=next;}
    (valid.iter().filter_map(|k|match k{Reg(r)=>Some(*r),_=>None}).collect(),valid.iter().filter_map(|k|match k{Slot(s)=>Some(*s),_=>None}).collect())
}
pub fn derive(f:&cir::Function)->Proofs{let mut p=Proofs::default();let mut defs=LengthDefs::default();defs.scan(&f.body);walk(&f.body,&f.body,&defs,&mut p);p.word32=word32_regs(f,false,&p.word_steps).0;(p.word_exact,p.word_slots)=word32_regs(f,true,&p.word_steps);p.integral=integral_regs(f);p.magnitude=magnitude_regs(f);p.nonnegative=nonnegative_regs(f);p}
