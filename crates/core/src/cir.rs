//! Certified IR. References are symbolic identity tokens in this restricted
//! path-specialized subset; scalar object fields have physical memory layout.
use crate::hir::Kind;
use serde::{Serialize,Deserialize};
pub type Reg=usize;
pub type Obj=usize;
pub type Slot=usize;
pub const OWNED_CAP:usize=4096;
#[derive(Debug,Clone,Copy,PartialEq,Eq,Serialize,Deserialize)]
pub struct Scalar {pub reg:Reg,pub kind:Kind}
#[derive(Debug,Clone,Copy,PartialEq,Eq,Serialize,Deserialize)]
#[serde(tag="kind",rename_all="snake_case")]
pub enum Value { Num{reg:Reg}, Bool{reg:Reg,constant:Option<bool>}, Buffer{reg:Reg}, ByteBuffer{reg:Reg}, Ref{object:Obj}, Null, #[serde(skip)] Choice{reg:Reg,set:usize} }
impl Value {
    pub fn scalar(self)->Option<Scalar>{
        match self {Self::Num{reg}=>Some(Scalar{reg,kind:Kind::Num}),Self::Bool{reg,..}=>Some(Scalar{reg,kind:Kind::Bool}),Self::Buffer{reg}=>Some(Scalar{reg,kind:Kind::Buffer}),Self::ByteBuffer{reg}=>Some(Scalar{reg,kind:Kind::ByteBuffer}),_=>None}
    }
    pub fn from_scalar(s:Scalar)->Self{match s.kind{Kind::Num=>Self::Num{reg:s.reg},Kind::Bool=>Self::Bool{reg:s.reg,constant:None},Kind::Buffer=>Self::Buffer{reg:s.reg},Kind::ByteBuffer=>Self::ByteBuffer{reg:s.reg}}}
}
#[derive(Debug,Clone,Serialize,Deserialize)]
#[serde(tag="op",rename_all="snake_case")]
pub enum Inst {
    Number{dst:Reg,#[serde(with="hex_bits")] bits:u64}, Boolean{dst:Reg,value:bool},
    Unary{dst:Scalar,operator:String,value:Scalar},
    Binary{dst:Scalar,operator:String,left:Scalar,right:Scalar},
    Select{dst:Scalar,cond:Scalar,yes:Scalar,no:Scalar},
    OwnedAlloc{object:Obj,length:Scalar}, OwnedLength{object:Obj,dst:Scalar},
    OwnedLoad{object:Obj,index:Scalar,fallback:Scalar,dst:Scalar}, OwnedStore{object:Obj,index:Scalar,value:Scalar},
    Alloc{object:Obj}, Store{object:Obj,field:String,value:Value},
    Load{object:Obj,field:String,dst:Scalar},
    ReadRef{object:Obj,field:String,value:Value},
    IndexLoad{object:Obj,len:usize,index:Scalar,fallback:Scalar,dst:Scalar},
    IndexStore{object:Obj,len:usize,index:Scalar,value:Scalar},
    RecordLoad{buffer:Scalar,index:Scalar,stride:usize,field:usize,dst:Scalar},
    BufferLength{buffer:Scalar,dst:Scalar}, BufferLoad{buffer:Scalar,index:Scalar,fallback:Scalar,dst:Scalar}, BufferStore{buffer:Scalar,index:Scalar,value:Scalar},
    Release{roots:Vec<Obj>,drop:Vec<Obj>},
    Call{dst:Scalar,function:String,args:Vec<Scalar>},
    If{cond:Scalar,yes:Vec<Inst>,no:Vec<Inst>},
    Join{cond:Scalar,yes:Vec<Inst>,no:Vec<Inst>},
    SlotInit{slot:Slot,value:Scalar}, SlotLoad{slot:Slot,dst:Scalar}, SlotStore{slot:Slot,value:Scalar},
    Loop{header:Vec<Inst>,cond:Scalar,body:Vec<Inst>}, Continue, Break,
    Return{value:Scalar},
}
#[derive(Debug,Clone,Serialize,Deserialize)]
pub struct Function {pub name:String,pub exported:bool,pub params:Vec<Scalar>,pub ret:Kind,pub body:Vec<Inst>}
#[derive(Debug,Clone,Serialize,Deserialize)]
pub struct Module {pub version:u32,pub functions:Vec<Function>}

 // JSON numbers cannot round-trip every u64 in JavaScript. Use exact hex.
mod hex_bits {
    use serde::{Deserialize,Serializer,Deserializer};
    pub fn serialize<S:Serializer>(bits:&u64,s:S)->Result<S::Ok,S::Error>{s.serialize_str(&format!("{bits:016x}"))}
    pub fn deserialize<'de,D:Deserializer<'de>>(d:D)->Result<u64,D::Error>{
        let s=String::deserialize(d)?;
        if s.len()!=16{return Err(serde::de::Error::custom("expected 16 hex digits"));}
        u64::from_str_radix(&s,16).map_err(serde::de::Error::custom)
    }
}

pub type Heap=std::collections::BTreeMap<Obj,std::collections::BTreeMap<String,Value>>;
// Scalar register identities are not heap topology. Field kinds and reference
// identities must be identical on every incoming edge.
pub fn same_shape(a:&Heap,b:&Heap)->bool{
    a.len()==b.len()&&a.iter().all(|(id,fs)|b.get(id).is_some_and(|gs|
        fs.len()==gs.len()&&fs.iter().all(|(k,v)|gs.get(k).is_some_and(|w|
            match (v.scalar(),w.scalar()){
                (Some(x),Some(y))=>x.kind==y.kind,
                (None,None)=>v==w,
                _=>false,
            }
        ))
    ))
}
