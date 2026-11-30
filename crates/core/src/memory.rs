//! JRRS storage planning for the verified finite-site CIR subset.
//! Fixed layouts, scalar replacement, noninterfering frame regions and heap
//! fallback are alternative representations of the same symbolic identities.
use crate::{cir::{self,Inst},cir_verify::Verified,hir::Kind,llvm::Target};
use serde::{Serialize,Deserialize};
use std::collections::{BTreeMap,BTreeSet};
type Res<T>=Result<T,String>;
#[derive(Debug,Clone,Copy,PartialEq,Eq,Serialize,Deserialize)]
#[serde(rename_all="snake_case")]
pub enum Mode{Auto,Stack,Scalar,Heap}
impl Mode{
    pub fn parse(s:&str)->Res<Self>{match s{"auto"=>Ok(Self::Auto),"stack"=>Ok(Self::Stack),"scalar"=>Ok(Self::Scalar),"heap"=>Ok(Self::Heap),_=>Err("invalid memory mode".into())}}
}
#[derive(Debug,Clone,Copy,PartialEq,Eq,Serialize,Deserialize)]
#[serde(tag="kind",rename_all="snake_case")]
pub enum Place{Elided,Scalar,Stack{region:usize},Heap}
#[derive(Debug,Clone,PartialEq,Eq,Serialize,Deserialize)]
pub struct Field{pub name:String,pub kind:Kind,pub offset:usize}
#[derive(Debug,Clone,PartialEq,Eq,Serialize,Deserialize)]
pub struct Object{pub fields:Vec<Field>,pub bytes:usize,pub place:Place}
#[derive(Debug,Clone,PartialEq,Eq,Serialize,Deserialize)]
pub struct Region{pub members:Vec<usize>,pub bytes:usize}
#[derive(Debug,Clone,PartialEq,Eq,Serialize,Deserialize)]
pub struct FunctionPlan{
    pub name:String,pub objects:BTreeMap<usize,Object>,pub regions:Vec<Region>,
    pub frame_bytes:usize,pub unshared_bytes:usize,pub heap_sites:usize,pub elided_sites:usize,
    pub strategy:String,
    #[serde(default)]pub owned_sites:Vec<usize>, #[serde(default)]pub owned_frame_bytes:usize,
    #[serde(default)]pub owned_stack:BTreeMap<usize,usize>,
    #[serde(default)]pub owned_regions:Vec<Region>,
}
#[derive(Debug,Clone,PartialEq,Eq,Serialize,Deserialize)]
pub struct ModulePlan{pub version:u32,pub mode:Mode,pub frame_budget:usize,pub functions:Vec<FunctionPlan>}
#[derive(Default)]
struct Facts{fields:BTreeMap<usize,BTreeSet<(String,Kind)>>,conflicts:BTreeSet<(usize,usize)>,indexed:BTreeMap<usize,usize>,owned:BTreeSet<usize>,hot:BTreeMap<usize,u64>}
fn pair(a:usize,b:usize)->(usize,usize){(a.min(b),a.max(b))}
fn scan(xs:&[Inst],live:&mut BTreeSet<usize>,f:&mut Facts,weight:u64){
    for x in xs{
        let access=match x{
            Inst::Alloc{object}|Inst::OwnedAlloc{object,..}=>Some((*object,32)),
            Inst::OwnedLoad{object,..}|Inst::OwnedStore{object,..}=>Some((*object,1)),
            Inst::Store{object,value,..} if value.scalar().is_some()=>Some((*object,1)),
            Inst::Load{object,..}|Inst::IndexLoad{object,..}|Inst::IndexStore{object,..}=>Some((*object,1)),
            _=>None,
        };
        if let Some((id,cost))=access{let h=f.hot.entry(id).or_default();*h=h.saturating_add(weight.saturating_mul(cost));}
        match x{
        Inst::OwnedAlloc{object,..}=>{f.owned.insert(*object);f.fields.entry(*object).or_default();for &id in live.iter(){f.conflicts.insert(pair(id,*object));}live.insert(*object);}
        Inst::Alloc{object}=>{
            f.fields.entry(*object).or_default();
            for &id in live.iter(){f.conflicts.insert(pair(id,*object));}
            live.insert(*object);
        }
        Inst::Store{object,field,value}=>if let Some(v)=value.scalar(){f.fields.entry(*object).or_default().insert((field.clone(),v.kind));},
        Inst::Load{object,field,dst}=>{f.fields.entry(*object).or_default().insert((field.clone(),dst.kind));}
        Inst::IndexLoad{object,len,..}|Inst::IndexStore{object,len,..}=>{let n=f.indexed.entry(*object).or_default();*n=(*n).max(*len);}
        Inst::Release{drop,..}=>for id in drop{live.remove(id);},
        Inst::If{yes,no,..}|Inst::Join{yes,no,..}=>{scan(yes,&mut live.clone(),f,weight);scan(no,&mut live.clone(),f,weight);}
        Inst::Loop{header,body,..}=>{let w=weight.saturating_mul(8).min(4096);scan(header,&mut live.clone(),f,w);scan(body,&mut live.clone(),f,w);}
        _=>{}
    }}
}
fn facts(f:&cir::Function)->Facts{let mut facts=Facts::default();scan(&f.body,&mut BTreeSet::new(),&mut facts,1);facts}
pub fn width(k:Kind)->usize{if k==Kind::Num{8}else{1}}
fn align(x:usize,a:usize)->usize{(x+a-1)/a*a}
fn layout(fields:&BTreeSet<(String,Kind)>)->Object{
    let mut sorted:Vec<_>=fields.iter().cloned().collect();
    // Dense numeric elements precede metadata and follow numeric index order.
    fn key(x:&(String,Kind))->(usize,usize,usize,&str,Kind){
        let index=x.0.strip_prefix("$axs$").and_then(|s|s.parse::<usize>().ok());
        (8-width(x.1),usize::from(index.is_none()),index.unwrap_or(0),&x.0,x.1)
    }
    sorted.sort_by(|a,b|key(a).cmp(&key(b)));
    let mut end=0;let mut fs=Vec::new();
    for (name,kind) in sorted{let offset=align(end,width(kind));fs.push(Field{name,kind,offset});end=offset+width(kind);}
    Object{fields:fs,bytes:align(end,8),place:Place::Elided}
}
fn exact_groups(ids:&[usize],objects:&BTreeMap<usize,Object>,f:&Facts)->Vec<Region>{
    let n=ids.len();let len=1usize<<n;
    let mut valid=vec![None;len];valid[0]=Some(0usize);
    for mask in 1..len{
        let i=mask.trailing_zeros() as usize;let rest=mask^(1<<i);
        if let Some(prev)=valid[rest]{
            if (0..n).all(|j|rest&(1<<j)==0||!f.conflicts.contains(&pair(ids[i],ids[j]))){valid[mask]=Some(prev.max(objects[&ids[i]].bytes));}
        }
    }
    let mut dp=vec![None::<(usize,usize)>;len];let mut choice=vec![0;len];dp[0]=Some((0,0));
    for mask in 1..len{
        let anchor=mask&mask.wrapping_neg();let mut sub=mask;
        while sub!=0{
            if sub&anchor!=0{
                if let (Some(cost),Some((bytes,count)))=(valid[sub],dp[mask^sub]){
                    let candidate=(bytes+cost,count+1);
                    if dp[mask].map_or(true,|old|candidate<old){dp[mask]=Some(candidate);choice[mask]=sub;}
                }
            }
            sub=(sub-1)&mask;
        }
    }
    let mut result=Vec::new();let mut mask=len-1;
    while mask!=0{let sub=choice[mask];let members=(0..n).filter(|i|sub&(1<<i)!=0).map(|i|ids[i]).collect();
        result.push(Region{members,bytes:valid[sub].unwrap()});mask^=sub;}
    result
}
fn greedy_groups(ids:&[usize],objects:&BTreeMap<usize,Object>,f:&Facts)->Vec<Region>{
    let mut ids=ids.to_vec();ids.sort_by_key(|id|(std::cmp::Reverse(objects[id].bytes),*id));
    let mut out=Vec::<Region>::new();
    for id in ids{
        let bytes=objects[&id].bytes;
        let best=out.iter().enumerate().filter(|(_,r)|r.members.iter().all(|&j|!f.conflicts.contains(&pair(id,j))))
            .min_by_key(|(i,r)|(bytes.saturating_sub(r.bytes),*i)).map(|(i,_)|i);
        if let Some(i)=best{out[i].members.push(id);out[i].bytes=out[i].bytes.max(bytes);}
        else{out.push(Region{members:vec![id],bytes});}
    }
    out
}
// Choose whole interference-color groups under a stack budget. Exact
// subset optimization for small problems; deterministic density heuristic
// for larger ones. Cost is a static proxy, not a hardware timing estimate.
fn select_groups(groups:&[Region],f:&Facts,budget:usize)->BTreeSet<usize>{
    let weights:Vec<u64>=groups.iter().map(|g|g.members.iter().map(|id|f.hot.get(id).copied().unwrap_or(1)).fold(0,u64::saturating_add)).collect();
    if groups.len()<=16{
        let mut best=(0u64,0usize,0usize);
        for mask in 0..(1usize<<groups.len()){
            let mut bytes=0usize;let mut value=0u64;
            for (i,g) in groups.iter().enumerate(){if mask&(1<<i)!=0{bytes=bytes.saturating_add(g.bytes);value=value.saturating_add(weights[i]);}}
            if bytes<=budget&&(value>best.0||value==best.0&&bytes<best.1){best=(value,bytes,mask);}
        }
        return (0..groups.len()).filter(|i|best.2&(1<<i)!=0).collect();
    }
    let mut ids:Vec<_>=(0..groups.len()).collect();
    ids.sort_by(|&a,&b|((weights[b] as u128)*(groups[a].bytes as u128)).cmp(&((weights[a] as u128)*(groups[b].bytes as u128))).then(a.cmp(&b)));
    let mut left=budget;let mut selected=BTreeSet::new();
    for i in ids{if groups[i].bytes<=left{left-=groups[i].bytes;selected.insert(i);}}
    selected
}
// Infer a finite upper bound from all definitions of a numeric slot.
// Cycles, parameters, arithmetic and unknown definitions deliberately fall back
// to the already checked runtime capacity. This does not prove length validity.
fn owned_caps(f:&cir::Function)->BTreeMap<usize,usize>{
    #[derive(Default)]
    struct Defs{numbers:BTreeMap<usize,u64>,loads:BTreeMap<usize,usize>,selects:BTreeMap<usize,(usize,usize)>,stores:BTreeMap<usize,Vec<usize>>,sites:BTreeMap<usize,usize>}
    fn scan(xs:&[Inst],d:&mut Defs){for x in xs{match x{
        Inst::Number{dst,bits}=>{d.numbers.insert(*dst,*bits);}
        Inst::SlotLoad{slot,dst}=>{d.loads.insert(dst.reg,*slot);}
        Inst::SlotInit{slot,value}|Inst::SlotStore{slot,value}=>{d.stores.entry(*slot).or_default().push(value.reg);}
        Inst::Select{dst,yes,no,..}=>{d.selects.insert(dst.reg,(yes.reg,no.reg));}
        Inst::OwnedAlloc{object,length}=>{d.sites.insert(*object,length.reg);}
        Inst::If{yes,no,..}|Inst::Join{yes,no,..}=>{scan(yes,d);scan(no,d);}
        Inst::Loop{header,body,..}=>{scan(header,d);scan(body,d);}
        _=>{}
    }}}
    fn bound(r:usize,d:&Defs,active:&mut BTreeSet<usize>,fuel:&mut usize)->Option<usize>{
        if *fuel==0||!active.insert(r){return None;}*fuel-=1;
        let result=(||{
            if let Some(bits)=d.numbers.get(&r){
                let n=f64::from_bits(*bits);
                if n.is_nan(){return Some(0);}
                if n> -1.0&&n<(cir::OWNED_CAP+1) as f64{return Some(n.max(0.0).trunc() as usize);}
                return None;
            }
            if let Some((a,b))=d.selects.get(&r){return Some(bound(*a,d,active,fuel)?.max(bound(*b,d,active,fuel)?));}
            let slot=d.loads.get(&r)?;
            let mut cap=0;
            for v in d.stores.get(slot)?{cap=cap.max(bound(*v,d,active,fuel)?);}
            Some(cap)
        })();
        active.remove(&r);result
    }
    let mut d=Defs::default();scan(&f.body,&mut d);
    d.sites.iter().map(|(&id,&r)|(id,bound(r,&d,&mut BTreeSet::new(),&mut 4096).unwrap_or(cir::OWNED_CAP).max(1))).collect()
}
fn owned_placement(f:&cir::Function,facts:&Facts,mode:Mode,target:Target,budget:usize)->Res<(BTreeMap<usize,usize>,Vec<Region>)>{
    let mut caps=owned_caps(f);
    if target==Target::Wasm{for cap in caps.values_mut(){*cap=cir::OWNED_CAP;}}
    if mode==Mode::Heap&&target==Target::Native{return Ok((BTreeMap::new(),Vec::new()));}
    let objects:BTreeMap<_,_>=caps.iter().map(|(&id,&cap)|(id,Object{fields:vec![],bytes:cap*8,place:Place::Elided})).collect();
    let ids:Vec<_>=caps.keys().copied().collect();
    let groups=if ids.len()<=14{exact_groups(&ids,&objects,facts)}else{greedy_groups(&ids,&objects,facts)};
    let selected=select_groups(&groups,facts,budget);
    if target==Target::Wasm&&selected.len()!=groups.len(){return Err("owned WASM arrays exceed frame budget".into());}
    let regions:Vec<_>=groups.into_iter().enumerate().filter_map(|(i,g)|selected.contains(&i).then_some(g)).collect();
    let stack=regions.iter().flat_map(|g|g.members.iter().map(|&id|(id,caps[&id]))).collect();
    Ok((stack,regions))
}
fn calculate(p:&mut FunctionPlan){
    p.unshared_bytes=p.objects.values().map(|o|o.bytes).sum();
    p.frame_bytes=p.owned_frame_bytes+p.regions.iter().map(|r|r.bytes).sum::<usize>()+p.objects.values().filter(|o|o.place==Place::Scalar).map(|o|o.fields.len()*8).sum::<usize>();
    p.heap_sites=p.objects.values().filter(|o|o.place==Place::Heap).count()+p.owned_sites.len()-p.owned_stack.len();
    p.elided_sites=p.objects.values().filter(|o|o.place==Place::Elided).count()-p.owned_sites.len();
}
fn plan_function(f:&cir::Function,mode:Mode,target:Target,budget:usize)->Res<FunctionPlan>{
    let fct=facts(f);
    let (owned_stack,owned_regions)=owned_placement(f,&fct,mode,target,budget)?;
    let owned_frame_bytes=owned_regions.iter().map(|r|r.bytes).sum::<usize>();
    let budget=budget.checked_sub(owned_frame_bytes).ok_or("owned WASM arrays exceed frame budget")?;
    let mut p=FunctionPlan{name:f.name.clone(),objects:fct.fields.iter().map(|(&id,fs)|(id,layout(fs))).collect(),
        regions:Vec::new(),frame_bytes:0,unshared_bytes:0,heap_sites:0,elided_sites:0,strategy:String::new(),owned_sites:fct.owned.iter().copied().collect(),owned_frame_bytes,owned_stack,owned_regions};
    let ids:Vec<_>=p.objects.iter().filter(|(_,o)|o.bytes>0).map(|(&id,_)|id).collect();
    let exact=ids.len()<=14;
    let mut groups=if exact{exact_groups(&ids,&p.objects,&fct)}else{greedy_groups(&ids,&p.objects,&fct)};
    let grouped:usize=groups.iter().map(|r|r.bytes).sum();
    let scalar:usize=ids.iter().map(|id|p.objects[id].fields.len()*8).sum();
    let mode=match mode{
        Mode::Auto if scalar<=budget&&scalar<=grouped.saturating_mul(2).max(128)&&ids.iter().all(|id|p.objects[id].fields.len()<=8)=>Mode::Scalar,
        Mode::Auto=>Mode::Stack,
        x=>x,
    };
    match mode{
        Mode::Scalar=>{
            if scalar>budget{return Err(format!("{}: scalar storage exceeds frame budget",f.name));}
            for id in ids{p.objects.get_mut(&id).unwrap().place=Place::Scalar;}
            p.strategy="scalar".into();
        }
        Mode::Heap=>{
            if target==Target::Wasm{return Err("heap representation is not available on wasm32".into());}
            for id in ids{p.objects.get_mut(&id).unwrap().place=Place::Heap;}
            p.strategy="heap".into();
        }
        Mode::Stack=>{
            groups.sort_by_key(|r|(r.bytes,r.members[0]));
            let selected=select_groups(&groups,&fct,budget);
            for (i,r) in groups.into_iter().enumerate(){
                if selected.contains(&i){
                    let region=p.regions.len();
                    for id in &r.members{p.objects.get_mut(id).unwrap().place=Place::Stack{region};}
                    p.regions.push(r);
                }else{
                    if target==Target::Wasm{return Err(format!("{}: wasm object frame exceeds budget",f.name));}
                    for id in r.members{p.objects.get_mut(&id).unwrap().place=Place::Heap;}
                }
            }
            p.strategy=if exact{"exact-coloring-hot-budget"}else{"greedy-coloring-hot-budget"}.into();
        }
        Mode::Auto=>unreachable!(),
    }
    calculate(&mut p);Ok(p)
}
pub fn synthesize(m:&Verified<'_>,target:Target,mode:Mode,budget:usize)->Res<ModulePlan>{
    if budget>64*1024*1024{return Err("object frame budget too large".into());}
    let p=ModulePlan{version:1,mode,frame_budget:budget,functions:m.module().functions.iter().map(|f|plan_function(f,mode,target,budget)).collect::<Res<_>>()?};
    verify(m,target,mode,budget,&p)?;Ok(p)
}
fn occupancy(xs:&[Inst],p:&FunctionPlan,active:&mut BTreeMap<usize,usize>,back:&BTreeMap<usize,usize>)->Res<()>{
    for x in xs{match x{
        Inst::Alloc{object}=>if let Place::Stack{region}=p.objects[object].place{
            if active.insert(region,*object).is_some(){return Err("overlapping live objects share a physical region".into());}
        },
        Inst::Release{drop,..}=>for object in drop{
            if let Place::Stack{region}=p.objects[object].place{
                if active.remove(&region)!=Some(*object){return Err("invalid region occupancy at release".into());}
            }
        },
        Inst::If{yes,no,..}|Inst::Join{yes,no,..}=>{occupancy(yes,p,&mut active.clone(),back)?;occupancy(no,p,&mut active.clone(),back)?;}
        Inst::Loop{header,body,..}=>{
            occupancy(header,p,&mut active.clone(),active)?;occupancy(body,p,&mut active.clone(),active)?;
        }
        Inst::Continue|Inst::Break=>if active!=back{return Err("region occupancy changes at loop backedge".into());},
        Inst::Return{..}=>if !active.is_empty(){return Err("region remains occupied at return".into());},
        _=>{}
    }}
    Ok(())
}
// Replay actual occupancy independently of interference coloring.
fn owned_occupancy(xs:&[Inst],membership:&BTreeMap<usize,usize>,active:&mut BTreeMap<usize,usize>,back:&BTreeMap<usize,usize>)->Res<()>{
    for x in xs{match x{
        Inst::OwnedAlloc{object,..}=>if let Some(&region)=membership.get(object){
            if active.insert(region,*object).is_some(){return Err("overlapping live owned arrays share a region".into());}
        },
        Inst::Release{drop,..}=>for id in drop{if let Some(region)=membership.get(id){
            if active.remove(region)!=Some(*id){return Err("invalid owned region release".into());}
        }},
        Inst::Join{yes,no,..}=>{
            for arm in [yes,no]{let mut a=active.clone();owned_occupancy(arm,membership,&mut a,back)?;
                if a!=*active{return Err("owned occupancy changes at join".into());}}
        },
        Inst::If{yes,no,..}=>{for arm in [yes,no]{owned_occupancy(arm,membership,&mut active.clone(),back)?;}},
        Inst::Loop{header,body,..}=>{
            let mut h=active.clone();owned_occupancy(header,membership,&mut h,active)?;
            if h!=*active{return Err("owned occupancy changes at header".into());}
            owned_occupancy(body,membership,&mut active.clone(),active)?;
        },
        Inst::Continue|Inst::Break=>if active!=back{return Err("owned occupancy changes at loop exit".into());},
        Inst::Return{..}=>if !active.is_empty(){return Err("owned region remains occupied at return".into());},
        _=>{}
    }}
    Ok(())
}
pub fn verify(m:&Verified<'_>,target:Target,mode:Mode,budget:usize,p:&ModulePlan)->Res<()>{
    if p.version!=1||p.mode!=mode||p.frame_budget!=budget||budget>64*1024*1024||p.functions.len()!=m.module().functions.len(){return Err("memory plan version, mode or function count mismatch".into());}
    for (f,plan) in m.module().functions.iter().zip(&p.functions){
        let fact=facts(f);
        let caps=owned_caps(f);
        let mut membership=BTreeMap::new();
        let mut owned_frame_bytes=0usize;
        for (i,g) in plan.owned_regions.iter().enumerate(){
            if g.members.is_empty(){return Err("empty owned stack region".into());}
            let mut bytes=0;
            for id in &g.members{
                let cap=*caps.get(id).ok_or("unknown owned stack site")?;
                let cap=if target==Target::Wasm{cir::OWNED_CAP}else{cap};
                if plan.owned_stack.get(id)!=Some(&cap)||membership.insert(*id,i).is_some(){return Err("invalid owned stack capacity or placement".into());}
                bytes=bytes.max(cap*8);
            }
            if g.bytes!=bytes{return Err("invalid owned stack region capacity".into());}
            owned_frame_bytes=owned_frame_bytes.checked_add(bytes).ok_or("owned frame overflow")?;
        }
        if membership.len()!=plan.owned_stack.len()||target==Target::Wasm&&membership.len()!=caps.len()||mode==Mode::Heap&&!membership.is_empty(){return Err("invalid owned stack partition".into());}
        owned_occupancy(&f.body,&membership,&mut BTreeMap::new(),&BTreeMap::new())?;
        if plan.owned_sites!=fact.owned.iter().copied().collect::<Vec<_>>()||plan.owned_frame_bytes!=owned_frame_bytes||owned_frame_bytes>budget{return Err("invalid owned array storage accounting".into());}
        if f.name!=plan.name||plan.objects.len()!=fact.fields.len(){return Err("memory plan object set mismatch".into());}
        for (&id,expected) in &fact.fields{
            let o=plan.objects.get(&id).ok_or("missing object layout")?;
            if o.bytes>64*1024*1024||o.bytes%8!=0{return Err("invalid object byte size".into());}
            let actual:BTreeSet<_>=o.fields.iter().map(|x|(x.name.clone(),x.kind)).collect();
            if actual!=*expected||actual.len()!=o.fields.len(){return Err("layout field mismatch".into());}
            let mut ranges=Vec::new();
            for field in &o.fields{
                let w=width(field.kind);
                let end=field.offset.checked_add(w).ok_or("field offset overflow")?;
                if field.offset%w!=0||end>o.bytes{return Err("invalid field offset or alignment".into());}
                ranges.push((field.offset,end));
            }
            ranges.sort();if ranges.windows(2).any(|w|w[0].1>w[1].0){return Err("overlapping layout fields".into());}
            if (o.place==Place::Elided)!=o.fields.is_empty()||o.fields.is_empty()&&o.bytes!=0{return Err("invalid elided object".into());}
            if let Some(&len)=fact.indexed.get(&id){
                if !matches!(o.place,Place::Scalar){
                    for i in 0..len{
                        if !o.fields.iter().any(|f|f.name==format!("$axs${i}")&&f.kind==Kind::Num&&f.offset==i*8){return Err("indexed elements must be contiguous".into());}
                    }
                }
            }
            if o.place==Place::Heap&&target==Target::Wasm{return Err("wasm cannot use heap plan".into());}
            if o.place!=Place::Elided&&match mode{Mode::Scalar=>o.place!=Place::Scalar,Mode::Heap=>o.place!=Place::Heap,Mode::Auto|Mode::Stack=>false}{return Err("placement violates memory mode".into());}
        }
        let mut members=BTreeSet::new();
        for (region,r) in plan.regions.iter().enumerate(){
            if r.members.is_empty()||r.bytes==0||r.bytes%8!=0||r.bytes>budget{return Err("invalid region".into());}
            let mut size=0;
            for id in &r.members{
                let o=plan.objects.get(id).ok_or("unknown region member")?;
                if o.place!=(Place::Stack{region})||!members.insert(*id){return Err("invalid or duplicate region member".into());}
                size=size.max(o.bytes);
            }
            if r.bytes!=size{return Err("region capacity mismatch".into());}
        }
        for (&id,o) in &plan.objects{if matches!(o.place,Place::Stack{..})&&!members.contains(&id){return Err("missing region member".into());}}
        let mut checked=plan.clone();calculate(&mut checked);
        if checked.frame_bytes!=plan.frame_bytes||checked.unshared_bytes!=plan.unshared_bytes||checked.heap_sites!=plan.heap_sites||checked.elided_sites!=plan.elided_sites||checked.frame_bytes>budget{return Err("invalid memory plan resource accounting".into());}
        occupancy(&f.body,plan,&mut BTreeMap::new(),&BTreeMap::new())?;
    }
    Ok(())
}
#[cfg(test)]
mod tests{
    use super::*;use crate::{cir::{Inst,Scalar,Value},cir_verify};
    fn module()->cir::Module{
        let v=Scalar{reg:0,kind:Kind::Num};let mut body=Vec::new();
        for id in 0..3{body.push(Inst::Alloc{object:id});body.push(Inst::Store{object:id,field:"x".into(),value:Value::Num{reg:0}});if id==1{body.push(Inst::Release{roots:vec![],drop:vec![0,1]});}}
        body.push(Inst::Release{roots:vec![],drop:vec![2]});body.push(Inst::Return{value:v});
        cir::Module{version:1,functions:vec![cir::Function{name:"f".into(),exported:true,params:vec![v],ret:Kind::Num,body}]}
    }
    #[test]fn exact_reuse_and_reject_overlap(){
        let m=module();let v=cir_verify::verify(&m).unwrap();
        let mut p=synthesize(&v,Target::Native,Mode::Stack,1024).unwrap();
        assert_eq!(p.functions[0].frame_bytes,16);assert_eq!(p.functions[0].unshared_bytes,24);
        let f=&mut p.functions[0];f.regions=vec![Region{members:vec![0,1,2],bytes:8}];
        for o in f.objects.values_mut(){o.place=Place::Stack{region:0};}calculate(f);
        assert!(verify(&v,Target::Native,Mode::Stack,1024,&p).is_err());
    }
    #[test]fn budget_keeps_hot_group_instead_of_small_cold_group(){
        let groups=vec![Region{members:vec![0],bytes:8},Region{members:vec![1],bytes:16},Region{members:vec![2],bytes:8}];
        let mut facts=Facts::default();facts.hot.extend([(0,3),(1,100),(2,4)]);
        assert_eq!(select_groups(&groups,&facts,16),BTreeSet::from([1]));
        assert_eq!(select_groups(&groups,&facts,24),BTreeSet::from([1,2]));
    }
    fn owned_module(overlap:bool)->cir::Module{
        let v=Scalar{reg:0,kind:Kind::Num};
        let mut body=vec![Inst::OwnedAlloc{object:0,length:v}];
        if !overlap{body.push(Inst::Release{roots:vec![],drop:vec![0]});}
        body.push(Inst::OwnedAlloc{object:1,length:v});
        body.push(Inst::Release{roots:vec![],drop:if overlap{vec![0,1]}else{vec![1]}});
        body.push(Inst::Return{value:v});
        cir::Module{version:1,functions:vec![cir::Function{name:"f".into(),exported:true,params:vec![v],ret:Kind::Num,body}]}
    }
    #[test]fn owned_region_reuse_and_overlap_rejection(){
        let m=owned_module(false);let v=cir_verify::verify(&m).unwrap();
        for target in [Target::Native,Target::Wasm]{
            let p=synthesize(&v,target,Mode::Auto,cir::OWNED_CAP*8).unwrap();
            let f=&p.functions[0];assert_eq!(f.owned_regions.len(),1);
            assert_eq!(f.owned_regions[0].members.len(),2);
            assert_eq!(f.frame_bytes,cir::OWNED_CAP*8);assert_eq!(f.heap_sites,0);
        }
        let m=owned_module(true);let v=cir_verify::verify(&m).unwrap();
        let mut p=synthesize(&v,Target::Native,Mode::Auto,cir::OWNED_CAP*16).unwrap();
        assert_eq!(p.functions[0].owned_regions.len(),2);
        let f=&mut p.functions[0];
        f.owned_regions=vec![Region{members:vec![0,1],bytes:cir::OWNED_CAP*8}];
        f.owned_frame_bytes=cir::OWNED_CAP*8;calculate(f);
        assert!(verify(&v,Target::Native,Mode::Auto,cir::OWNED_CAP*16,&p).unwrap_err().contains("overlapping live owned arrays"));
        let p=synthesize(&v,Target::Native,Mode::Auto,cir::OWNED_CAP*8).unwrap();
        assert_eq!(p.functions[0].heap_sites,1);
        assert!(synthesize(&v,Target::Wasm,Mode::Auto,cir::OWNED_CAP*8).is_err());
    }
    #[test]fn frame_budget_fallback(){
        let m=module();let v=cir_verify::verify(&m).unwrap();
        let p=synthesize(&v,Target::Native,Mode::Auto,0).unwrap();assert_eq!(p.functions[0].heap_sites,3);
        assert!(synthesize(&v,Target::Wasm,Mode::Auto,0).is_err());
    }
}
