//! Independent structural, type and temporal-safety verification of CIR.
//! Verifies every represented execution path, not HIR/CIR equivalence.
use crate::{cir::{self,Inst,Scalar,Value},hir::Kind,Graph,Edge,Certificate};
use std::collections::{BTreeMap,BTreeSet};
type Res<T>=Result<T,String>;
fn fail<T>(s:&str)->Res<T>{Err(s.to_owned())}
#[derive(Clone,Default)]
struct State{
    regs:BTreeMap<usize,Kind>,slots:BTreeMap<usize,Kind>,
    heap:BTreeMap<usize,BTreeMap<String,Value>>,
}
#[derive(Default)]
struct Definitions{regs:BTreeSet<usize>,slots:BTreeSet<usize>,objects:BTreeSet<usize>}
type Signatures=BTreeMap<String,(Vec<Kind>,Kind)>;
#[derive(Clone,Copy)]
enum End<'a>{Return(Kind),Continue(&'a cir::Heap),Fallthrough}
pub struct Verified<'a>{module:&'a cir::Module}
impl<'a> Verified<'a>{pub fn module(&self)->&'a cir::Module{self.module}}
fn define(s:&mut State,d:&mut Definitions,v:Scalar)->Res<()>{
    if !d.regs.insert(v.reg)||s.regs.insert(v.reg,v.kind).is_some(){return fail("duplicate register definition");}
    Ok(())
}
fn scalar(s:&State,v:Scalar)->Res<()>{
    if s.regs.get(&v.reg)!=Some(&v.kind){return fail("undefined or mistyped scalar register");}
    Ok(())
}
fn value(s:&State,v:Value)->Res<()>{
    if matches!(v,Value::Choice{..}|Value::Buffer{..}|Value::ByteBuffer{..}){return fail("internal guarded alias escaped lowering");}
    if let Some(x)=v.scalar(){return scalar(s,x);}
    if let Value::Ref{object}=v{if !s.heap.contains_key(&object){return fail("dangling object reference");}}
    Ok(())
}
fn owned(s:&State,object:usize)->Res<()>{
    if s.heap.get(&object).is_some_and(|h|h.len()==1&&h.get("$axs$owned64")==Some(&Value::Null)){Ok(())}else{fail("not a live owned numeric array")}
}
fn indexed(s:&State,object:usize,len:usize,typed:bool)->Res<()>{
    let f=s.heap.get(&object).ok_or("indexed access to dead array")?;
    if len>4096||f.get("$axs$array")!=Some(&Value::Null)||typed&&f.get("$axs$typed64")!=Some(&Value::Null){return fail("invalid indexed array marker or length");}
    let n=f.keys().filter(|k|k.starts_with("$axs$")&&k[5..].parse::<usize>().is_ok()).count();
    if n!=len||(0..len).any(|i|f.get(&format!("$axs${i}")).and_then(|v|v.scalar()).map(|x|x.kind)!=Some(Kind::Num)){return fail("indexed array shape mismatch");}
    Ok(())
}
fn release(s:&mut State,roots:&[usize],drop:&[usize])->Res<()>{
    let ids:Vec<_>=s.heap.keys().copied().collect();
    let ix:BTreeMap<_,_>=ids.iter().enumerate().map(|(i,&id)|(id,i)).collect();
    let mut r=vec![0;ids.len()];let mut d=vec![0;ids.len()];
    if drop.is_empty(){return fail("empty release");}
    for id in roots{let i=*ix.get(id).ok_or("invalid root")?;if r[i]!=0{return fail("duplicate root");}r[i]=1;}
    for id in drop{let i=*ix.get(id).ok_or("double or invalid release")?;if d[i]!=0{return fail("duplicate release");}d[i]=1;}
    let mut edges=Vec::new();
    for (id,fs) in &s.heap{for v in fs.values(){if let Value::Ref{object}=v{
        edges.push(Edge{from:ix[id],to:*ix.get(object).ok_or("dangling heap edge")?,when:1});
    }}}
    let g=Graph{worlds:1,allocated:vec![1;ids.len()],roots:r,edges};
    let c=Certificate{keep:d.iter().map(|x|1-x).collect(),drop:d};
    crate::verify(&g,&c).map_err(str::to_owned)?;
    for id in drop{s.heap.remove(id);}
    Ok(())
}
fn block(xs:&[Inst],s:&mut State,d:&mut Definitions,sigs:&Signatures,end:End<'_>)->Res<()>{
    for (i,x) in xs.iter().enumerate(){
        let tail=i+1==xs.len();
        match x{
            Inst::Number{dst,..}=>define(s,d,Scalar{reg:*dst,kind:Kind::Num})?,
            Inst::Boolean{dst,..}=>define(s,d,Scalar{reg:*dst,kind:Kind::Bool})?,
            Inst::Unary{dst,operator,value:v}=>{
                scalar(s,*v)?;
                if dst.kind!=v.kind||!matches!((operator.as_str(),v.kind),("-"|"~"|"to_u8"|"to_u16"|"to_u32"|"to_i8"|"to_i16"|"to_i32"|"to_f32"|"abs"|"sqrt"|"floor"|"ceil"|"trunc"|"round",Kind::Num)|("!",Kind::Bool)){return fail("invalid unary instruction");}
                define(s,d,*dst)?;
            }
            Inst::Binary{dst,operator,left,right}=>{
                scalar(s,*left)?;scalar(s,*right)?;
                if left.kind!=right.kind{return fail("binary operand mismatch");}
                let k=match (operator.as_str(),left.kind){
                    ("+"|"-"|"*"|"/"|"%"|"**"|"min"|"max"|"&"|"|"|"^"|"<<"|">>"|">>>"|"imul",Kind::Num)=>Kind::Num,
                    ("&&"|"||",Kind::Bool)=>Kind::Bool,
                    ("<"|">"|"<="|">=",Kind::Num)|("==="|"!==",Kind::Num|Kind::Bool)=>Kind::Bool,
                    _=>return fail("invalid binary instruction"),
                };
                if dst.kind!=k{return fail("binary result mismatch");}define(s,d,*dst)?;
            }
            Inst::Select{dst,cond,yes,no}=>{
                scalar(s,*cond)?;scalar(s,*yes)?;scalar(s,*no)?;
                if cond.kind!=Kind::Bool||matches!(yes.kind,Kind::Buffer|Kind::ByteBuffer)||yes.kind!=no.kind||dst.kind!=yes.kind{return fail("invalid select kinds");}
                define(s,d,*dst)?;
            }
            Inst::OwnedAlloc{object,length}=>{
                scalar(s,*length)?;if length.kind!=Kind::Num{return fail("invalid owned length");}
                if !d.objects.insert(*object)||s.heap.insert(*object,BTreeMap::from([("$axs$owned64".into(),Value::Null)])).is_some(){return fail("duplicate owned site");}
            }
            Inst::OwnedLength{object,dst}=>{
                owned(s,*object)?;if dst.kind!=Kind::Num{return fail("invalid owned length result");}define(s,d,*dst)?;
            }
            Inst::OwnedLoad{object,index,fallback,dst}=>{
                owned(s,*object)?;scalar(s,*index)?;scalar(s,*fallback)?;
                if [index.kind,fallback.kind,dst.kind]!=[Kind::Num;3]{return fail("invalid owned load");}define(s,d,*dst)?;
            }
            Inst::OwnedStore{object,index,value}=>{
                owned(s,*object)?;scalar(s,*index)?;scalar(s,*value)?;
                if index.kind!=Kind::Num||value.kind!=Kind::Num{return fail("invalid owned store");}
            }
            Inst::Alloc{object}=>{
                if !d.objects.insert(*object)||s.heap.insert(*object,BTreeMap::new()).is_some(){return fail("duplicate allocation site");}
            }
            Inst::Store{object,field,value:v}=>{
                if field=="$axs$owned64"||owned(s,*object).is_ok(){return fail("ordinary field store to owned buffer or forged marker");}
                value(s,*v)?;s.heap.get_mut(object).ok_or("store to dead object")?.insert(field.clone(),*v);
            }
            Inst::Load{object,field,dst}=>{
                let v=s.heap.get(object).and_then(|h|h.get(field)).ok_or("load of absent field or dead object")?;
                if v.scalar().map(|x|x.kind)!=Some(dst.kind){return fail("load type mismatch");}
                define(s,d,*dst)?;
            }
            Inst::ReadRef{object,field,value:v}=>{
                value(s,*v)?;
                if owned(s,*object).is_ok(){return fail("ordinary reference read from owned buffer");}
                if v.scalar().is_some()||s.heap.get(object).and_then(|h|h.get(field))!=Some(v){return fail("incorrect reference read");}
            }
            Inst::IndexLoad{object,len,index,fallback,dst}=>{
                indexed(s,*object,*len,false)?;scalar(s,*index)?;scalar(s,*fallback)?;
                if [index.kind,fallback.kind,dst.kind]!=[Kind::Num;3]{return fail("invalid index load kinds");}
                define(s,d,*dst)?;
            }
            Inst::IndexStore{object,len,index,value}=>{
                indexed(s,*object,*len,true)?;scalar(s,*index)?;scalar(s,*value)?;
                if index.kind!=Kind::Num||value.kind!=Kind::Num{return fail("invalid index store kinds");}
            }
            Inst::RecordLoad{buffer,index,stride,field,dst}=>{
                scalar(s,*buffer)?;scalar(s,*index)?;
                if !matches!(buffer.kind,Kind::Buffer|Kind::ByteBuffer)||buffer.kind==Kind::ByteBuffer&&(*stride!=1||*field!=0)||index.kind!=Kind::Num||dst.kind!=Kind::Num||!(1..=32).contains(stride)||field>=stride{return fail("invalid checked record load");}
                define(s,d,*dst)?;
            }
            Inst::BufferLength{buffer,dst}=>{
                scalar(s,*buffer)?;
                if !matches!(buffer.kind,Kind::Buffer|Kind::ByteBuffer)||dst.kind!=Kind::Num{return fail("invalid buffer length kinds");}define(s,d,*dst)?;
            }
            Inst::BufferLoad{buffer,index,fallback,dst}=>{
                scalar(s,*buffer)?;scalar(s,*index)?;scalar(s,*fallback)?;
                if buffer.kind!=Kind::Buffer||[index.kind,fallback.kind,dst.kind]!=[Kind::Num;3]{return fail("invalid buffer load kinds");}define(s,d,*dst)?;
            }
            Inst::BufferStore{buffer,index,value}=>{
                scalar(s,*buffer)?;scalar(s,*index)?;scalar(s,*value)?;
                if buffer.kind!=Kind::Buffer||index.kind!=Kind::Num||value.kind!=Kind::Num{return fail("invalid buffer store kinds");}
            }
            Inst::Release{roots,drop}=>release(s,roots,drop)?,
            Inst::Call{dst,function,args}=>{
                let (ks,k)=sigs.get(function).ok_or("unknown call target")?;
                if args.len()!=ks.len()||dst.kind!=*k{return fail("call signature mismatch");}
                for (a,k) in args.iter().zip(ks){scalar(s,*a)?;if a.kind!=*k{return fail("call parameter mismatch");}}
                define(s,d,*dst)?;
            }
            Inst::SlotInit{slot,value:v}=>{
                scalar(s,*v)?;
                if !d.slots.insert(*slot)||s.slots.insert(*slot,v.kind).is_some(){return fail("duplicate slot");}
            }
            Inst::SlotLoad{slot,dst}=>{
                if s.slots.get(slot)!=Some(&dst.kind){return fail("invalid slot load");}
                define(s,d,*dst)?;
            }
            Inst::SlotStore{slot,value:v}=>{
                scalar(s,*v)?;if s.slots.get(slot)!=Some(&v.kind){return fail("invalid slot store");}
            }
            Inst::If{cond,yes,no}=>{
                scalar(s,*cond)?;
                if cond.kind!=Kind::Bool||!tail||matches!(end,End::Fallthrough){return fail("invalid branch terminator");}
                block(yes,&mut s.clone(),d,sigs,end)?;
                block(no,&mut s.clone(),d,sigs,end)?;
                return Ok(());
            }
            Inst::Join{cond,yes,no}=>{
                scalar(s,*cond)?;
                if cond.kind!=Kind::Bool{return fail("invalid join entry");}
                let mut a=s.clone();let mut b=s.clone();
                block(yes,&mut a,d,sigs,End::Fallthrough)?;
                block(no,&mut b,d,sigs,End::Fallthrough)?;
                if !cir::same_shape(&a.heap,&s.heap)||!cir::same_shape(&b.heap,&s.heap){return fail("heap shape changes at join");}
                // Only preexisting slots cross the join; no branch-local SSA registers.
            }
            Inst::Loop{header,cond,body}=>{
                let mut hs=s.clone();
                block(header,&mut hs,d,sigs,End::Fallthrough)?;
                scalar(&hs,*cond)?;
                if cond.kind!=Kind::Bool||!cir::same_shape(&hs.heap,&s.heap){return fail("invalid loop header shape");}
                block(body,&mut hs,d,sigs,End::Continue(&s.heap))?;
                // Body-local registers/objects cannot be used on loop exit.
            }
            Inst::Continue|Inst::Break=>{
                if !tail||!matches!(end,End::Continue(expected) if cir::same_shape(&s.heap,expected)){return fail("invalid loop backedge or leaked object");}
                return Ok(());
            }
            Inst::Return{value:v}=>{
                scalar(s,*v)?;
                if !tail||!matches!(end,End::Return(k) if k==v.kind)||!s.heap.is_empty(){return fail("invalid return or leaked object");}
                return Ok(());
            }
        }
    }
    if matches!(end,End::Fallthrough){Ok(())}else{fail("missing terminator")}
}
fn name_ok(n:&str)->bool{
    let mut c=n.bytes();c.next().is_some_and(|b|b.is_ascii_alphabetic()||b==b'_')
        &&c.all(|b|b.is_ascii_alphanumeric()||b==b'_')&&!n.starts_with("axs_")&&n!="main"&&n!="memory"
}
pub fn verify(m:&cir::Module)->Res<Verified<'_>>{
    if m.version!=1||m.functions.is_empty()||!m.functions.iter().any(|f|f.exported){return fail("invalid CIR module");}
    let mut sigs=Signatures::new();
    for f in &m.functions{
        if matches!(f.ret,Kind::Buffer|Kind::ByteBuffer){return fail("borrowed buffer return unsupported");}
        if !name_ok(&f.name)||sigs.insert(f.name.clone(),(f.params.iter().map(|p|p.kind).collect(),f.ret)).is_some(){return fail("invalid CIR function name");}
    }
    for f in &m.functions{
        let mut s=State::default();let mut d=Definitions::default();
        for p in &f.params{define(&mut s,&mut d,*p)?;}
        block(&f.body,&mut s,&mut d,&sigs,End::Return(f.ret)).map_err(|e|format!("{}: {}",f.name,e))?;
    }
    Ok(Verified{module:m})
}
#[cfg(test)]
mod tests{
    use super::*;
    fn module(body:Vec<Inst>)->cir::Module{cir::Module{version:1,functions:vec![cir::Function{name:"f".into(),exported:true,params:vec![Scalar{reg:0,kind:Kind::Num}],ret:Kind::Num,body}]}}
    #[test] fn rejects_leak_and_use_after_free(){
        let alloc=Inst::Alloc{object:0};let ret=Inst::Return{value:Scalar{reg:0,kind:Kind::Num}};
        let release=Inst::Release{roots:vec![],drop:vec![0]};
        assert!(verify(&module(vec![alloc.clone(),ret.clone()])).is_err());
        assert!(verify(&module(vec![alloc.clone(),release.clone(),Inst::Store{object:0,field:"x".into(),value:Value::Num{reg:0}},ret.clone()])).is_err());
        assert!(verify(&module(vec![alloc,release,ret])).is_ok());
    }
}
