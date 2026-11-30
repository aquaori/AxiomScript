//! Direct textual LLVM lowering of independently checked CIR, for 64-bit
//! native hosts and wasm32. No C bridge is used for function bodies.
use crate::{cir::{Inst,Scalar,Function},cir_verify::Verified,hir::Kind,memory::{self,Place,ModulePlan,FunctionPlan,Mode}};
use std::{collections::{BTreeMap,BTreeSet},fmt::Write};
#[derive(Debug,Clone,Copy,PartialEq,Eq)]
pub enum Target{Native,Wasm}
fn ty(k:Kind)->&'static str{match k{Kind::Num=>"double",Kind::Bool=>"i1",Kind::Buffer|Kind::ByteBuffer=>"{ ptr, i32 }"}}
fn abi(k:Kind)->&'static str{match k{Kind::Num=>"double",Kind::Bool=>"i32",Kind::Buffer|Kind::ByteBuffer=>unreachable!("buffer ABI is flattened")}}
fn alignment(k:Kind)->usize{match k{Kind::Num=>8,Kind::Bool=>1,Kind::Buffer|Kind::ByteBuffer=>8}}
fn scan(xs:&[Inst],fields:&mut BTreeSet<(String,Kind)>,objects:&mut BTreeSet<usize>,slots:&mut BTreeMap<usize,Kind>){
    for x in xs{match x{
        Inst::Alloc{object}=>{objects.insert(*object);}
        Inst::Store{field,value,..}=>if let Some(v)=value.scalar(){fields.insert((field.clone(),v.kind));},
        Inst::Load{field,dst,..}=>{fields.insert((field.clone(),dst.kind));}
        Inst::SlotInit{slot,value}=>{slots.insert(*slot,value.kind);}
        Inst::If{yes,no,..}|Inst::Join{yes,no,..}=>{scan(yes,fields,objects,slots);scan(no,fields,objects,slots);}
        Inst::Loop{header,body,..}=>{scan(header,fields,objects,slots);scan(body,fields,objects,slots);}
        _=>{}
    }}
}
struct Emitter<'a>{out:String,target:Target,plan:Option<&'a FunctionPlan>,seq:usize,checked:bool,fallible:BTreeSet<String>,induction:crate::induction::Proofs,use_induction:bool,zero_elision:bool,rem_specialization:bool,rem_proven_only:bool,rem_constants:BTreeSet<(u32,bool,bool)>}
impl<'a> Emitter<'a>{
    fn fresh(&mut self)->usize{let x=self.seq;self.seq+=1;x}
    fn line(&mut self,s:impl AsRef<str>){self.out.push_str("  ");self.out.push_str(s.as_ref());self.out.push('\n');}
    fn label(&mut self,n:&str){let _=writeln!(self.out,"{n}:");}
    fn ptr(&mut self,object:usize,field:&str,k:Kind)->String{
        let o=&self.plan.unwrap().objects[&object];
        let (field_id,f)=o.fields.iter().enumerate().find(|(_,f)|f.name==field&&f.kind==k).expect("verified field layout");
        let offset=f.offset;
        let base=match o.place{
            Place::Scalar=>return format!("%o{object}f{field_id}"),
            Place::Stack{region}=>format!("%region{region}"),
            Place::Heap=>format!("%o{object}"),Place::Elided=>unreachable!(),
        };
        let t=self.fresh();
        let index=if self.target==Target::Wasm{"i32"}else{"i64"};
        self.line(format!("%t{t} = getelementptr i8, ptr {base}, {index} {offset}"));format!("%t{t}")
    }
    fn safe_index(&mut self,index:Scalar,len:usize)->(usize,usize){
        let i=index.reg;let lo=self.fresh();let hi=self.fresh();let range=self.fresh();let safe=self.fresh();
        let int=self.fresh();let back=self.fresh();let exact=self.fresh();let valid=self.fresh();
        self.line(format!("%t{lo} = fcmp oge double %r{i}, 0.000000e+00"));
        self.line(format!("%t{hi} = fcmp olt double %r{i}, 0x{:016X}",(len as f64).to_bits()));
        self.line(format!("%t{range} = and i1 %t{lo}, %t{hi}"));
        self.line(format!("%t{safe} = select i1 %t{range}, double %r{i}, double 0.000000e+00"));
        self.line(format!("%t{int} = fptoui double %t{safe} to i32"));
        if self.induction.integral.contains(&i){return (int,range);}
        self.line(format!("%t{back} = uitofp i32 %t{int} to double"));
        self.line(format!("%t{exact} = fcmp oeq double %t{back}, %r{i}"));
        self.line(format!("%t{valid} = and i1 %t{range}, %t{exact}"));
        (int,valid)
    }
    fn index_ptr(&mut self,object:usize,i:usize)->String{
        let base=match self.plan.unwrap().objects[&object].place{
            Place::Stack{region}=>format!("%region{region}"),Place::Heap=>format!("%o{object}"),_=>unreachable!()
        };
        let t=self.fresh();
        self.line(format!("%t{t} = getelementptr double, ptr {base}, i32 %t{i}"));format!("%t{t}")
    }
    fn buffer_parts(&mut self,b:Scalar)->(usize,usize){
        let p=self.fresh();let n=self.fresh();
        self.line(format!("%t{p} = extractvalue {{ ptr, i32 }} %r{}, 0",b.reg));
        self.line(format!("%t{n} = extractvalue {{ ptr, i32 }} %r{}, 1",b.reg));(p,n)
    }
    fn buffer_index(&mut self,index:Scalar,n:usize)->(usize,usize){
        if self.induction.word_exact.contains(&index.reg){
            let cap=self.fresh();let len=self.fresh();let range=self.fresh();let ok=self.fresh();let i=self.fresh();
            self.line(format!("%t{cap} = icmp ule i32 %t{n}, 10000000"));
            self.line(format!("%t{len} = zext i32 %t{n} to i64"));
            // Negative exact Number values compare above every u32 length.
            self.line(format!("%t{range} = icmp ult i64 %w{}, %t{len}",index.reg));
            self.line(format!("%t{ok} = and i1 %t{range}, %t{cap}"));
            self.line(format!("%t{i} = trunc i64 %w{} to i32",index.reg));
            return (i,ok);
        }
        let cap=self.fresh();let len=self.fresh();let lo=self.fresh();let hi=self.fresh();let range=self.fresh();let ok=self.fresh();let safe=self.fresh();let i=self.fresh();let back=self.fresh();let exact=self.fresh();let valid=self.fresh();
        self.line(format!("%t{cap} = icmp ule i32 %t{n}, 10000000"));
        self.line(format!("%t{len} = uitofp i32 %t{n} to double"));
        self.line(format!("%t{lo} = fcmp oge double %r{}, 0.000000e+00",index.reg));
        self.line(format!("%t{hi} = fcmp olt double %r{}, %t{len}",index.reg));
        self.line(format!("%t{range} = and i1 %t{lo}, %t{hi}"));
        self.line(format!("%t{ok} = and i1 %t{range}, %t{cap}"));
        self.line(format!("%t{safe} = select i1 %t{ok}, double %r{}, double 0.000000e+00",index.reg));
        self.line(format!("%t{i} = fptoui double %t{safe} to i32"));
        if self.induction.integral.contains(&index.reg){return (i,ok);}
        self.line(format!("%t{back} = uitofp i32 %t{i} to double"));
        self.line(format!("%t{exact} = fcmp oeq double %t{back}, %r{}",index.reg));
        self.line(format!("%t{valid} = and i1 %t{ok}, %t{exact}"));(i,valid)
    }
    fn owned_parts(&mut self,object:usize)->(usize,usize){
        let p=self.fresh();let n=self.fresh();
        self.line(format!("%t{p} = load ptr, ptr %owned_p{object}, align 8"));
        self.line(format!("%t{n} = load i32, ptr %owned_n{object}, align 4"));(p,n)
    }
    fn to_abi(&mut self,v:Scalar)->String{
        if matches!(v.kind,Kind::Buffer|Kind::ByteBuffer){let (p,n)=self.buffer_parts(v);return format!("ptr %t{p}, i32 %t{n}");}
        if v.kind==Kind::Num{format!("double %r{}",v.reg)}else{
            let t=self.fresh();self.line(format!("%t{t} = zext i1 %r{} to i32",v.reg));format!("i32 %t{t}")
        }
    }
    // Checked native ABI: a failure unwinds statically enumerated allocation
    // sites in each frame. Only error paths visit all slots; no tracing GC.
    fn failure(&mut self,code:u32){
        if self.checked{
            self.line(format!("store i32 {code}, ptr %error, align 4"));
            self.line("br label %axs_error");
        }else{self.line("call void @llvm.trap()");self.line("unreachable");}
    }
    fn checked_alloc(&mut self,name:&str,size:&str,slot:&str)->String{
        let id=self.fresh();let bad=self.fresh();
        self.line(format!("{name} = call ptr @malloc(i64 {size})"));
        self.line(format!("%t{bad} = icmp eq ptr {name}, null"));
        self.line(format!("br i1 %t{bad}, label %oom{id}, label %alloc_ok{id}"));
        self.label(&format!("oom{id}"));self.failure(2);
        let label=format!("alloc_ok{id}");self.label(&label);
        self.line(format!("store ptr {name}, ptr {slot}, align 8"));label
    }
    fn to_word32(&mut self,reg:usize)->usize{
        let out=self.fresh();
        if self.induction.word_exact.contains(&reg){
            self.line(format!("%t{out} = trunc i64 %w{reg} to i32"));
        }else if self.induction.word32.contains(&reg){
            let wide=self.fresh();
            self.line(format!("%t{wide} = fptosi double %r{reg} to i64"));
            self.line(format!("%t{out} = trunc i64 %t{wide} to i32"));
        }else{self.line(format!("%t{out} = call i32 @axs_to_uint32(double %r{reg})"));}
        out
    }
    // Keep the lossless Number projection for ordinary uses, but let integer
    // consumers and loop-carried slots use the exact integer SSA value.
    fn word_from_int(&mut self,reg:usize,width:usize,value:&str,signed:bool){
        if self.induction.word_exact.contains(&reg){
            self.line(format!("%w{reg} = {} i{width} {value} to i64",if signed{"sext"}else{"zext"}));
        }
    }
    fn word_from_number(&mut self,reg:usize){
        if self.induction.word_exact.contains(&reg){
            self.line(format!("%w{reg} = fptosi double %r{reg} to i64"));
        }
    }
    fn block(&mut self,xs:&[Inst],back:Option<(&str,&str)>){
        // Within this structured block, checked SSA buffer/index pairs dominate later accesses.
        // A buffer descriptor is immutable and host storage cannot detach during native execution.
        let mut record_bases:BTreeMap<(usize,usize,usize),(usize,usize)>=BTreeMap::new();
        let mut numbers:BTreeMap<usize,u64>=BTreeMap::new();
        for x in xs{match x{
            Inst::Number{dst,bits}=>{numbers.insert(*dst,*bits);self.line(format!("%r{dst} = select i1 true, double 0x{bits:016X}, double 0x{bits:016X}"));self.word_from_number(*dst);}
            Inst::Boolean{dst,value}=>self.line(format!("%r{dst} = icmp eq i1 0, {}",if *value{0}else{1})),
            Inst::Unary{dst,operator,value}=>{
                if operator=="-"{self.line(format!("%r{} = fneg double %r{}",dst.reg,value.reg));}
                else if operator=="~"{let x=self.to_word32(value.reg);let b=self.fresh();self.line(format!("%t{b} = xor i32 %t{x}, -1"));self.line(format!("%r{} = sitofp i32 %t{b} to double",dst.reg));self.word_from_int(dst.reg,32,&format!("%t{b}"),true);}
                else if matches!(operator.as_str(),"abs"|"sqrt"|"floor"|"ceil"|"trunc"){
                    let op=if operator=="abs"{"fabs"}else{operator.as_str()};
                    self.line(format!("%r{} = call double @llvm.{op}.f64(double %r{})",dst.reg,value.reg));
                }
                else if operator=="round"{
                    // JS ties toward +infinity, including -0.5 -> -0.
                    // Avoid x+0.5 rounding across a half-integer boundary.
                    let x=value.reg;let f=self.fresh();let d=self.fresh();let c=self.fresh();let up=self.fresh();let v=self.fresh();
                    self.line(format!("%t{f} = call double @llvm.floor.f64(double %r{x})"));
                    self.line(format!("%t{d} = fsub double %r{x}, %t{f}"));
                    self.line(format!("%t{c} = fcmp oge double %t{d}, 5.000000e-01"));
                    self.line(format!("%t{up} = fadd double %t{f}, 1.000000e+00"));
                    self.line(format!("%t{v} = select i1 %t{c}, double %t{up}, double %t{f}"));
                    self.line(format!("%r{} = call double @llvm.copysign.f64(double %t{v}, double %r{x})",dst.reg));
                }
                else if operator=="to_f32"{let t=self.fresh();self.line(format!("%t{t} = fptrunc double %r{} to float",value.reg));self.line(format!("%r{} = fpext float %t{t} to double",dst.reg));}
                else if operator.starts_with("to_"){
                    // JS ToUintN/ToIntN: remainder modulo 2^N and truncate
                    // towards zero. NaN/Inf -> 0. Convert only a bounded,
                    // ordered operand; truncation to iN implements modulo.
                    let (width,signed)=match operator.as_str(){"to_u8"=>(8,false),"to_u16"=>(16,false),"to_u32"=>(32,false),"to_i8"=>(8,true),"to_i16"=>(16,true),"to_i32"=>(32,true),_=>unreachable!()};
                    let modulus=(1u64<<width) as f64;
                    let rem=self.fresh();let ok=self.fresh();let safe=self.fresh();let wide=self.fresh();let low=self.fresh();
                    self.line(format!("%t{rem} = call double @axs_number_rem(double %r{}, double 0x{:016X})",value.reg,modulus.to_bits()));
                    self.line(format!("%t{ok} = fcmp ord double %t{rem}, %t{rem}"));
                    self.line(format!("%t{safe} = select i1 %t{ok}, double %t{rem}, double 0.000000e+00"));
                    self.line(format!("%t{wide} = fptosi double %t{safe} to i64"));
                    self.line(format!("%t{low} = trunc i64 %t{wide} to i{width}"));
                    self.line(format!("%r{} = {} i{width} %t{low} to double",dst.reg,if signed{"sitofp"}else{"uitofp"}));self.word_from_int(dst.reg,width,&format!("%t{low}"),signed);
                }
                else{self.line(format!("%r{} = xor i1 %r{}, true",dst.reg,value.reg));}
            }
            Inst::Binary{dst,operator,left,right}=>{
                if let Some(&idx)=self.induction.word_steps.get(&dst.reg){
                    if self.induction.word_exact.contains(&dst.reg){
                        self.line(format!("%w{} = add i64 %w{idx}, 1",dst.reg));
                        self.line(format!("%r{} = sitofp i64 %w{} to double",dst.reg,dst.reg));continue;
                    }
                }
                if let Some(&(index,reverse))=self.induction.steps.get(&dst.reg){
                    self.line(format!("%i{} = {} i32 %i{index}, 1",dst.reg,if reverse{"sub"}else{"add"}));
                    self.line(format!("%r{} = sitofp i32 %i{} to double",dst.reg,dst.reg));continue;
                }
                if let Some(&(index,len))=self.induction.compares.get(&dst.reg){
                    let (op,bound)=if let Some(r)=len{("slt",format!("%i{r}"))}else{("sge","0".into())};
                    self.line(format!("%r{} = icmp {op} i32 %i{index}, {bound}",dst.reg));continue;
                }
                if self.induction.word_exact.contains(&left.reg)&&self.induction.word_exact.contains(&right.reg)&&matches!(operator.as_str(),"<"|">"|"<="|">="|"==="|"!=="){
                    let op=match operator.as_str(){"<"=>"slt",">"=>"sgt","<="=>"sle",">="=>"sge","==="=>"eq","!=="=>"ne",_=>unreachable!()};
                    self.line(format!("%r{} = icmp {op} i64 %w{}, %w{}",dst.reg,left.reg,right.reg));continue;
                }
                if matches!(operator.as_str(),"&"|"|"|"^"|"<<"|">>"|">>>"|"imul"){
                    let a=self.to_word32(left.reg);let b=self.to_word32(right.reg);let res=self.fresh();
                    let op=match operator.as_str(){"&"=>"and","|"=>"or","^"=>"xor","<<"=>"shl",">>"=>"ashr",">>>"=>"lshr","imul"=>"mul",_=>unreachable!()};
                    let rhs=if matches!(operator.as_str(),"<<"|">>"|">>>"){let t=self.fresh();self.line(format!("%t{t} = and i32 %t{b}, 31"));t}else{b};
                    self.line(format!("%t{res} = {op} i32 %t{a}, %t{rhs}"));
                    self.line(format!("%r{} = {} i32 %t{res} to double",dst.reg,if operator==">>>"{"uitofp"}else{"sitofp"}));self.word_from_int(dst.reg,32,&format!("%t{res}"),operator!=">>>");continue;
                }
                if matches!(operator.as_str(),"min"|"max"){
                    // JS Math.min/max propagate NaN and distinguish signed zero.
                    // For equal numeric operands, OR selects -0 for min and AND +0 for max.
                    let a=left.reg;let b=right.reg;
                    let unordered=self.fresh();let equal=self.fresh();let cmp=self.fresh();
                    let ai=self.fresh();let bi=self.fresh();let tie=self.fresh();let tied=self.fresh();
                    let ordered=self.fresh();let merged=self.fresh();
                    self.line(format!("%t{unordered} = fcmp uno double %r{a}, %r{b}"));
                    self.line(format!("%t{equal} = fcmp oeq double %r{a}, %r{b}"));
                    self.line(format!("%t{cmp} = fcmp {} double %r{a}, %r{b}",if operator=="min"{"olt"}else{"ogt"}));
                    self.line(format!("%t{ai} = bitcast double %r{a} to i64"));
                    self.line(format!("%t{bi} = bitcast double %r{b} to i64"));
                    self.line(format!("%t{tie} = {} i64 %t{ai}, %t{bi}",if operator=="min"{"or"}else{"and"}));
                    self.line(format!("%t{tied} = bitcast i64 %t{tie} to double"));
                    self.line(format!("%t{ordered} = select i1 %t{cmp}, double %r{a}, double %r{b}"));
                    self.line(format!("%t{merged} = select i1 %t{equal}, double %t{tied}, double %t{ordered}"));
                    self.line(format!("%r{} = select i1 %t{unordered}, double 0x7FF8000000000000, double %t{merged}",dst.reg));
                    continue;
                }
                if operator=="**"{
                    self.line(format!("%r{} = call double @axs_number_pow(double %r{}, double %r{})",dst.reg,left.reg,right.reg));continue;
                }
                if operator=="%"{
                    // Same-block dominating literal divisor only. Specialize
                    // the exact int32 subset; dynamic, fractional, large and
                    // nonfinite values retain the full IEEE remainder path.
                    let divisor=numbers.get(&right.reg).map(|b|f64::from_bits(*b).abs()).filter(|d|*d>=1.0&&*d<=i32::MAX as f64&&d.fract()==0.0);
                    if self.rem_specialization {
                        if let Some(d)=divisor.filter(|_|!self.rem_proven_only||(self.induction.nonnegative.contains(&left.reg)&&(self.induction.integral.contains(&left.reg)||self.induction.magnitude.get(&left.reg).is_some_and(|b|*b<2.0*divisor.unwrap())))){
                            let n=d as u32;
                            if self.induction.magnitude.get(&left.reg).is_some_and(|b|*b<2.0*d){
                                let x=left.reg;
                                if self.induction.nonnegative.contains(&x){
                                    let cmp=self.fresh();let sub=self.fresh();
                                    self.line(format!("%t{cmp} = fcmp oge double %r{x}, 0x{:016X}",d.to_bits()));
                                    self.line(format!("%t{sub} = fsub double %r{x}, 0x{:016X}",d.to_bits()));
                                    self.line(format!("%r{} = select i1 %t{cmp}, double %t{sub}, double %r{x} ; axs bounded remainder nonnegative",dst.reg));continue;
                                }
                                // On [-2d,2d], one exact subtraction/addition
                                // suffices. Sterbenz exactness; NaN selects x.
                                // No infinity is admitted by the bound proof.
                                let pos=self.fresh();let neg=self.fresh();let sub=self.fresh();let add=self.fresh();let lo=self.fresh();let v=self.fresh();
                                let xb=self.fresh();let vb=self.fresh();let sign=self.fresh();let signed=self.fresh();
                                self.line(format!("%t{pos} = fcmp oge double %r{x}, 0x{:016X}",d.to_bits()));
                                self.line(format!("%t{neg} = fcmp ole double %r{x}, 0x{:016X}",(-d).to_bits()));
                                self.line(format!("%t{sub} = fsub double %r{x}, 0x{:016X}",d.to_bits()));
                                self.line(format!("%t{add} = fadd double %r{x}, 0x{:016X}",d.to_bits()));
                                self.line(format!("%t{lo} = select i1 %t{neg}, double %t{add}, double %r{x}"));
                                self.line(format!("%t{v} = select i1 %t{pos}, double %t{sub}, double %t{lo}"));
                                self.line(format!("%t{xb} = bitcast double %r{x} to i64"));
                                self.line(format!("%t{vb} = bitcast double %t{v} to i64"));
                                self.line(format!("%t{sign} = and i64 %t{xb}, -9223372036854775808"));
                                self.line(format!("%t{signed} = or i64 %t{vb}, %t{sign}"));
                                self.line(format!("%r{} = bitcast i64 %t{signed} to double ; axs bounded remainder",dst.reg));continue;
                            }
                            let integral=self.induction.integral.contains(&left.reg);
                            let nonnegative=integral&&self.induction.nonnegative.contains(&left.reg);
                            self.rem_constants.insert((n,integral,nonnegative));
                            let suffix=if nonnegative{"_unsigned"}else if integral{"_integral"}else{""};
                            self.line(format!("%r{} = call double @axs_rem_i32_{n}{suffix}(double %r{})",dst.reg,left.reg));continue;
                        }
                    }
                    self.line(format!("%r{} = call double @axs_number_rem(double %r{}, double %r{})",dst.reg,left.reg,right.reg));continue;
                }
                let op=match (operator.as_str(),left.kind){
                    ("+",_)=>"fadd",("-",_)=>"fsub",("*",_)=>"fmul",("/",_)=>"fdiv",
                    ("<",_)=>"fcmp olt",(">",_)=>"fcmp ogt",("<=",_)=>"fcmp ole",(">=",_)=>"fcmp oge",
                    ("===",Kind::Num)=>"fcmp oeq",("!==",Kind::Num)=>"fcmp une",
                    ("&&",Kind::Bool)=>"and",("||",Kind::Bool)=>"or",("===",Kind::Bool)=>"icmp eq",("!==",Kind::Bool)=>"icmp ne",_=>unreachable!(),
                };
                self.line(format!("%r{} = {op} {} %r{}, %r{}",dst.reg,ty(left.kind),left.reg,right.reg));
            }
            Inst::Select{dst,cond,yes,no}=>{self.line(format!("%r{} = select i1 %r{}, {} %r{}, {} %r{}",dst.reg,cond.reg,ty(dst.kind),yes.reg,ty(dst.kind),no.reg));if self.induction.word_exact.contains(&dst.reg){self.line(format!("%w{} = select i1 %r{}, i64 %w{}, i64 %w{}",dst.reg,cond.reg,yes.reg,no.reg));}},
            Inst::OwnedAlloc{object,length}=>{
                let r=length.reg;let id=self.fresh();let nan=self.fresh();let lo=self.fresh();let hi=self.fresh();let range=self.fresh();let valid=self.fresh();
                self.line(format!("%t{nan} = fcmp uno double %r{r}, %r{r}"));
                self.line(format!("%t{lo} = fcmp ogt double %r{r}, -1.000000e+00"));
                self.line(format!("%t{hi} = fcmp olt double %r{r}, 0x{:016X}",((crate::cir::OWNED_CAP+1) as f64).to_bits()));
                self.line(format!("%t{range} = and i1 %t{lo}, %t{hi}"));
                self.line(format!("%t{valid} = or i1 %t{nan}, %t{range}"));
                self.line(format!("br i1 %t{valid}, label %owned_ok{id}, label %owned_bad{id}"));
                self.label(&format!("owned_bad{id}"));self.failure(1);
                self.label(&format!("owned_ok{id}"));
                let mut init_pred=format!("owned_ok{id}");
                let pos=self.fresh();let safe=self.fresh();let n=self.fresh();
                self.line(format!("%t{pos} = fcmp ogt double %r{r}, 0.000000e+00"));
                self.line(format!("%t{safe} = select i1 %t{pos}, double %r{r}, double 0.000000e+00"));
                self.line(format!("%t{n} = fptoui double %t{safe} to i32"));
                self.line(format!("store i32 %t{n}, ptr %owned_n{object}, align 4"));
                let ptr=if !self.plan.unwrap().owned_stack.contains_key(object){
                    let wide=self.fresh();let bytes=self.fresh();let size=self.fresh();let empty=self.fresh();let p=self.fresh();
                    self.line(format!("%t{wide} = zext i32 %t{n} to i64"));self.line(format!("%t{bytes} = mul i64 %t{wide}, 8"));
                    self.line(format!("%t{empty} = icmp eq i64 %t{bytes}, 0"));self.line(format!("%t{size} = select i1 %t{empty}, i64 8, i64 %t{bytes}"));
                    let name=format!("%t{p}");
                    init_pred=self.checked_alloc(&name,&format!("%t{size}"),&format!("%owned_p{object}"));name
                }else{let group=self.plan.unwrap().owned_regions.iter().position(|g|g.members.contains(object)).expect("verified owned region");format!("%owned_region{group}")};
                self.line(format!("store ptr {ptr}, ptr %owned_p{object}, align 8"));
                if self.induction.zero_elided.contains(object){continue;}
                self.line(format!("br label %owned_zero{id}"));self.label(&format!("owned_zero{id}"));
                let i=self.fresh();let next=self.fresh();let more=self.fresh();let p=self.fresh();
                self.line(format!("%t{i} = phi i32 [ 0, %{init_pred} ], [ %t{next}, %owned_body{id} ]"));
                self.line(format!("%t{more} = icmp ult i32 %t{i}, %t{n}"));self.line(format!("br i1 %t{more}, label %owned_body{id}, label %owned_end{id}"));
                self.label(&format!("owned_body{id}"));self.line(format!("%t{p} = getelementptr double, ptr {ptr}, i32 %t{i}"));
                self.line(format!("store volatile double 0.000000e+00, ptr %t{p}, align 8"));
                self.line(format!("%t{next} = add i32 %t{i}, 1"));self.line(format!("br label %owned_zero{id}"));self.label(&format!("owned_end{id}"));
            }
            Inst::OwnedLength{object,dst}=>{
                let (_,n)=self.owned_parts(*object);self.line(format!("%i{} = add i32 %t{n}, 0",dst.reg));self.line(format!("%r{} = uitofp i32 %i{} to double",dst.reg,dst.reg));
                self.word_from_int(dst.reg,32,&format!("%i{}",dst.reg),false);
            }
            Inst::OwnedLoad{object,index,fallback,dst}=>{
                if self.induction.safe.contains(&(*object,index.reg)){
                    let (p,_)=self.owned_parts(*object);let t=self.fresh();
                    self.line(format!("%t{t} = getelementptr double, ptr %t{p}, i32 %i{}",index.reg));
                    self.line(format!("%r{} = load double, ptr %t{t}, align 8",dst.reg));continue;
                }
                let (p,n)=self.owned_parts(*object);let (i,valid)=self.buffer_index(*index,n);let id=self.fresh();let ptr=self.fresh();let val=self.fresh();
                self.line(format!("br i1 %t{valid}, label %own_load{id}, label %own_default{id}"));self.label(&format!("own_load{id}"));
                self.line(format!("%t{ptr} = getelementptr double, ptr %t{p}, i32 %t{i}"));self.line(format!("%t{val} = load double, ptr %t{ptr}, align 8"));self.line(format!("br label %own_end{id}"));
                self.label(&format!("own_default{id}"));self.line(format!("br label %own_end{id}"));self.label(&format!("own_end{id}"));
                self.line(format!("%r{} = phi double [ %t{val}, %own_load{id} ], [ %r{}, %own_default{id} ]",dst.reg,fallback.reg));
            }
            Inst::OwnedStore{object,index,value}=>{
                if self.induction.safe.contains(&(*object,index.reg)){
                    let (p,_)=self.owned_parts(*object);let t=self.fresh();
                    self.line(format!("%t{t} = getelementptr double, ptr %t{p}, i32 %i{}",index.reg));
                    self.line(format!("store double %r{}, ptr %t{t}, align 8",value.reg));continue;
                }
                let (p,n)=self.owned_parts(*object);let (i,valid)=self.buffer_index(*index,n);let id=self.fresh();let ptr=self.fresh();
                self.line(format!("br i1 %t{valid}, label %own_store{id}, label %own_end{id}"));self.label(&format!("own_store{id}"));
                self.line(format!("%t{ptr} = getelementptr double, ptr %t{p}, i32 %t{i}"));self.line(format!("store double %r{}, ptr %t{ptr}, align 8",value.reg));self.line(format!("br label %own_end{id}"));self.label(&format!("own_end{id}"));
            }
            Inst::Alloc{object}=>{
                let o=&self.plan.unwrap().objects[object];
                if o.place==Place::Heap{let size=o.bytes.to_string();self.checked_alloc(&format!("%o{object}"),&size,&format!("%live_p{object}"));}
            },
            Inst::Store{object,field,value}=>if let Some(v)=value.scalar(){
                let p=self.ptr(*object,field,v.kind);self.line(format!("store {} %r{}, ptr {p}, align {}",ty(v.kind),v.reg,alignment(v.kind)));
            },
            Inst::Load{object,field,dst}=>{
                let p=self.ptr(*object,field,dst.kind);self.line(format!("%r{} = load {}, ptr {p}, align {}",dst.reg,ty(dst.kind),alignment(dst.kind)));
            }
            Inst::IndexLoad{object,len,index,fallback,dst}=>{
                let r=dst.reg;let default=fallback.reg;
                if *len==0{self.line(format!("%r{r} = select i1 true, double %r{default}, double %r{default}"));continue;}
                if self.plan.unwrap().objects[object].place==Place::Scalar{
                    let mut previous=format!("%r{default}");
                    for i in 0..*len{
                        let p=self.ptr(*object,&format!("$axs${i}"),Kind::Num);let val=self.fresh();let cond=self.fresh();let sel=self.fresh();
                        self.line(format!("%t{val} = load double, ptr {p}, align 8"));
                        self.line(format!("%t{cond} = fcmp oeq double %r{}, 0x{:016X}",index.reg,(i as f64).to_bits()));
                        let name=if i+1==*len{format!("%r{r}")}else{format!("%t{sel}")};
                        self.line(format!("{name} = select i1 %t{cond}, double %t{val}, double {previous}"));previous=name;
                    }
                }else{
                    let (i,valid)=self.safe_index(*index,*len);let p=self.index_ptr(*object,i);let val=self.fresh();
                    self.line(format!("%t{val} = load double, ptr {p}, align 8"));
                    self.line(format!("%r{r} = select i1 %t{valid}, double %t{val}, double %r{default}"));
                }
            }
            Inst::IndexStore{object,len,index,value}=>{
                if *len==0{continue;}
                if self.plan.unwrap().objects[object].place==Place::Scalar{
                    for i in 0..*len{
                        let p=self.ptr(*object,&format!("$axs${i}"),Kind::Num);let old=self.fresh();let cond=self.fresh();let sel=self.fresh();
                        self.line(format!("%t{old} = load double, ptr {p}, align 8"));
                        self.line(format!("%t{cond} = fcmp oeq double %r{}, 0x{:016X}",index.reg,(i as f64).to_bits()));
                        self.line(format!("%t{sel} = select i1 %t{cond}, double %r{}, double %t{old}",value.reg));
                        self.line(format!("store double %t{sel}, ptr {p}, align 8"));
                    }
                }else{
                    let (i,valid)=self.safe_index(*index,*len);let p=self.index_ptr(*object,i);let id=self.fresh();
                    self.line(format!("br i1 %t{valid}, label %idx_store{id}, label %idx_end{id}"));self.label(&format!("idx_store{id}"));
                    self.line(format!("store double %r{}, ptr {p}, align 8",value.reg));
                    self.line(format!("br label %idx_end{id}"));self.label(&format!("idx_end{id}"));
                }
            }
            Inst::RecordLoad{buffer,index,stride,field,dst}=>{
                let key=(buffer.reg,index.reg,*stride);
                let (p,base)=if let Some(pair)=record_bases.get(&key){*pair}else{
                    let (p,n)=self.buffer_parts(*buffer);let count=self.fresh();let rem=self.fresh();let aligned=self.fresh();let cap=self.fresh();
                    self.line(format!("%t{count} = udiv i32 %t{n}, {stride}"));
                    self.line(format!("%t{rem} = urem i32 %t{n}, {stride}"));
                    self.line(format!("%t{aligned} = icmp eq i32 %t{rem}, 0"));
                    self.line(format!("%t{cap} = icmp ule i32 %t{n}, 10000000"));
                    let (i,valid)=self.buffer_index(*index,count);let shape=self.fresh();let ok=self.fresh();let id=self.fresh();
                    self.line(format!("%t{shape} = and i1 %t{aligned}, %t{cap}"));
                    self.line(format!("%t{ok} = and i1 %t{shape}, %t{valid}"));
                    self.line(format!("br i1 %t{ok}, label %record_ok{id}, label %record_bad{id}"));
                    self.label(&format!("record_bad{id}"));self.failure(3);
                    self.label(&format!("record_ok{id}"));
                    let base=self.fresh();self.line(format!("%t{base} = mul i32 %t{i}, {stride}"));
                    record_bases.insert(key,(p,base));(p,base)
                };
                let offset=self.fresh();let ptr=self.fresh();
                self.line(format!("%t{offset} = add i32 %t{base}, {field}"));
                if buffer.kind==Kind::ByteBuffer{
                    let byte=self.fresh();
                    self.line(format!("%t{ptr} = getelementptr i8, ptr %t{p}, i32 %t{offset}"));
                    self.line(format!("%t{byte} = load i8, ptr %t{ptr}, align 1"));
                    self.line(format!("%r{} = uitofp i8 %t{byte} to double",dst.reg));self.word_from_int(dst.reg,8,&format!("%t{byte}"),false);
                }else{
                    self.line(format!("%t{ptr} = getelementptr double, ptr %t{p}, i32 %t{offset}"));
                    self.line(format!("%r{} = load double, ptr %t{ptr}, align 8",dst.reg));
                }
            }
            Inst::BufferLength{buffer,dst}=>{
                let (_,n)=self.buffer_parts(*buffer);self.line(format!("%r{} = uitofp i32 %t{n} to double",dst.reg));self.word_from_int(dst.reg,32,&format!("%t{n}"),false);
            }
            Inst::BufferLoad{buffer,index,fallback,dst}=>{
                let (p,n)=self.buffer_parts(*buffer);let (i,valid)=self.buffer_index(*index,n);let id=self.fresh();let ptr=self.fresh();let val=self.fresh();
                self.line(format!("br i1 %t{valid}, label %buf_load{id}, label %buf_default{id}"));
                self.label(&format!("buf_load{id}"));self.line(format!("%t{ptr} = getelementptr double, ptr %t{p}, i32 %t{i}"));
                self.line(format!("%t{val} = load double, ptr %t{ptr}, align 8"));self.line(format!("br label %buf_end{id}"));
                self.label(&format!("buf_default{id}"));self.line(format!("br label %buf_end{id}"));
                self.label(&format!("buf_end{id}"));self.line(format!("%r{} = phi double [ %t{val}, %buf_load{id} ], [ %r{}, %buf_default{id} ]",dst.reg,fallback.reg));
            }
            Inst::BufferStore{buffer,index,value}=>{
                let (p,n)=self.buffer_parts(*buffer);let (i,valid)=self.buffer_index(*index,n);let id=self.fresh();let ptr=self.fresh();
                self.line(format!("br i1 %t{valid}, label %buf_store{id}, label %buf_end{id}"));
                self.label(&format!("buf_store{id}"));self.line(format!("%t{ptr} = getelementptr double, ptr %t{p}, i32 %t{i}"));
                self.line(format!("store double %r{}, ptr %t{ptr}, align 8",value.reg));self.line(format!("br label %buf_end{id}"));self.label(&format!("buf_end{id}"));
            }
            Inst::ReadRef{..}=>{}, // reference identity and topology are static
            Inst::Release{drop,..}=>for id in drop{
                if self.plan.unwrap().owned_sites.contains(id)&&!self.plan.unwrap().owned_stack.contains_key(id){
                    let (p,_)=self.owned_parts(*id);self.line(format!("call void @free(ptr %t{p})"));
                    self.line(format!("store ptr null, ptr %owned_p{id}, align 8"));
                }else if self.plan.unwrap().objects[id].place==Place::Heap{
                    self.line(format!("call void @free(ptr %o{id})"));self.line(format!("store ptr null, ptr %live_p{id}, align 8"));
                }
            },
            Inst::Call{dst,function,args}=>{
                let mut args=args.iter().map(|v|self.to_abi(*v)).collect::<Vec<_>>();
                if self.checked{args.insert(0,"ptr %error".into());}
                let args=args.join(", ");let symbol=if self.checked{"axs_checked"}else{"axs_fn"};
                if dst.kind==Kind::Num{self.line(format!("%r{} = call double @{symbol}_{function}({args})",dst.reg));}
                else{let t=self.fresh();self.line(format!("%t{t} = call i32 @{symbol}_{function}({args})"));self.line(format!("%r{} = icmp ne i32 %t{t}, 0",dst.reg));}
                if self.checked&&self.fallible.contains(function){
                    let st=self.fresh();let bad=self.fresh();let id=self.fresh();
                    self.line(format!("%t{st} = load i32, ptr %error, align 4"));
                    self.line(format!("%t{bad} = icmp ne i32 %t{st}, 0"));
                    self.line(format!("br i1 %t{bad}, label %axs_error, label %call_ok{id}"));self.label(&format!("call_ok{id}"));
                }
            }
            Inst::SlotInit{slot,value}|Inst::SlotStore{slot,value}=>{
                if self.induction.slots.contains(slot){
                    let val=if self.induction.steps.contains_key(&value.reg){format!("%i{}",value.reg)}else{
                        let t=self.fresh();self.line(format!("%t{t} = fptosi double %r{} to i32",value.reg));format!("%t{t}")
                    };
                    self.line(format!("store i32 {val}, ptr %s{slot}, align 4"));
                }else if self.induction.word_slots.contains(slot){self.line(format!("store i64 %w{}, ptr %s{slot}, align 8",value.reg));}else{self.line(format!("store {} %r{}, ptr %s{slot}, align {}",ty(value.kind),value.reg,alignment(value.kind)));}
            }
            Inst::SlotLoad{slot,dst}=>{
                if self.induction.slots.contains(slot){
                    self.line(format!("%i{} = load i32, ptr %s{slot}, align 4",dst.reg));
                    self.line(format!("%r{} = sitofp i32 %i{} to double",dst.reg,dst.reg));self.word_from_int(dst.reg,32,&format!("%i{}",dst.reg),true);
                }else if self.induction.word_slots.contains(slot){
                    self.line(format!("%w{} = load i64, ptr %s{slot}, align 8",dst.reg));
                    self.line(format!("%r{} = sitofp i64 %w{} to double",dst.reg,dst.reg));
                    // An independent owned-length alias proof bounds this
                    // word to the array capacity. Preserve its i32 projection.
                    if self.induction.bound_loads.contains(&dst.reg){self.line(format!("%i{} = trunc i64 %w{} to i32",dst.reg,dst.reg));}
                }else{self.line(format!("%r{} = load {}, ptr %s{slot}, align {}",dst.reg,ty(dst.kind),alignment(dst.kind)));
                    if self.induction.bound_loads.contains(&dst.reg){self.line(format!("%i{} = fptosi double %r{} to i32",dst.reg,dst.reg));}
                }
            }
            Inst::If{cond,yes,no}=>{
                let id=self.fresh();let a=format!("yes{id}");let b=format!("no{id}");
                self.line(format!("br i1 %r{}, label %{a}, label %{b}",cond.reg));
                self.label(&a);self.block(yes,back);
                self.label(&b);self.block(no,back);
            }
            Inst::Join{cond,yes,no}=>{
                let id=self.fresh();let a=format!("join_yes{id}");let b=format!("join_no{id}");let j=format!("join_end{id}");
                self.line(format!("br i1 %r{}, label %{a}, label %{b}",cond.reg));
                self.label(&a);self.block(yes,back);self.line(format!("br label %{j}"));
                self.label(&b);self.block(no,back);self.line(format!("br label %{j}"));
                self.label(&j);
            }
            Inst::Loop{header,cond,body}=>{
                let id=self.fresh();let h=format!("header{id}");let b=format!("body{id}");let e=format!("exit{id}");
                self.line(format!("br label %{h}"));self.label(&h);self.block(header,None);
                self.line(format!("br i1 %r{}, label %{b}, label %{e}",cond.reg));
                self.label(&b);self.block(body,Some((&h,&e)));self.label(&e);
            }
            Inst::Continue=>self.line(format!("br label %{}",back.expect("verified backedge").0)),
            Inst::Break=>self.line(format!("br label %{}",back.expect("verified loop exit").1)),
            Inst::Return{value}=>{let v=self.to_abi(*value);self.line(format!("ret {v}"));}
        }}
    }
    fn function(&mut self,f:&Function,p:&'a FunctionPlan,attr:Option<usize>){
        self.plan=Some(p);self.induction=if self.use_induction||self.zero_elision{crate::induction::derive(f)}else{crate::induction::Proofs::default()};
        if !self.use_induction{self.induction.word32.clear();self.induction.word_exact.clear();self.induction.word_slots.clear();self.induction.word_steps.clear();self.induction.integral.clear();self.induction.magnitude.clear();self.induction.nonnegative.clear();self.induction.slots.clear();self.induction.safe.clear();self.induction.steps.clear();self.induction.compares.clear();self.induction.bound_loads.clear();}
        if !self.zero_elision{self.induction.zero_elided.clear();}
        let params=f.params.iter().map(|v|if matches!(v.kind,Kind::Buffer|Kind::ByteBuffer){format!("ptr %p{}, i32 %n{}",v.reg,v.reg)}else{format!("{} %{}{}",abi(v.kind),if v.kind==Kind::Num{"r"}else{"a"},v.reg)}).collect::<Vec<_>>().join(", ");
        let linkage=if f.exported{""}else{"internal "};
        let attr=attr.map_or(String::new(),|a|format!(" #{a}"));
        let symbol=if self.checked{"axs_checked"}else{"axs_fn"};
        let signature=if self.checked{if params.is_empty(){"ptr %error".into()}else{format!("ptr %error, {params}")}}else{params.clone()};
        let _=writeln!(self.out,"define {linkage}{} @{symbol}_{}({signature}){attr} {{",abi(f.ret),f.name);
        self.label("entry");
        for p in &f.params{
            if p.kind==Kind::Bool{self.line(format!("%r{} = icmp ne i32 %a{}, 0",p.reg,p.reg));}
            if matches!(p.kind,Kind::Buffer|Kind::ByteBuffer){
                let t=self.fresh();self.line(format!("%t{t} = insertvalue {{ ptr, i32 }} poison, ptr %p{}, 0",p.reg));
                self.line(format!("%r{} = insertvalue {{ ptr, i32 }} %t{t}, i32 %n{}, 1",p.reg,p.reg));
            }
        }
        let mut fields=BTreeSet::new();let mut objects=BTreeSet::new();let mut slots=BTreeMap::new();
        scan(&f.body,&mut fields,&mut objects,&mut slots);
        for id in &p.owned_sites{
            self.line(format!("%owned_p{id} = alloca ptr, align 8"));self.line(format!("%owned_n{id} = alloca i32, align 4"));
            if self.checked{self.line(format!("store ptr null, ptr %owned_p{id}, align 8"));}

        }
        if self.checked{
            for (&id,o) in &p.objects{if o.place==Place::Heap{
                self.line(format!("%live_p{id} = alloca ptr, align 8"));
                self.line(format!("store ptr null, ptr %live_p{id}, align 8"));
            }}
        }
        for (i,g) in p.owned_regions.iter().enumerate(){self.line(format!("%owned_region{i} = alloca [{} x double], align 8",g.bytes/8));}
        for (slot,k) in slots{if self.induction.slots.contains(&slot){self.line(format!("%s{slot} = alloca i32, align 4"));}else if self.induction.word_slots.contains(&slot){self.line(format!("%s{slot} = alloca i64, align 8"));}else{self.line(format!("%s{slot} = alloca {}, align {}",ty(k),alignment(k)));}}
        for (region,r) in p.regions.iter().enumerate(){self.line(format!("%region{region} = alloca [{} x i8], align 8",r.bytes));}
        for (&id,o) in &p.objects{if o.place==Place::Scalar{for (i,f) in o.fields.iter().enumerate(){self.line(format!("%o{id}f{i} = alloca {}, align {}",ty(f.kind),alignment(f.kind)));}}}
        self.block(&f.body,None);
        if self.checked{
            self.label("axs_error");
            for id in &p.owned_sites{
                if p.owned_stack.contains_key(id){continue;}
                let t=self.fresh();self.line(format!("%t{t} = load ptr, ptr %owned_p{id}, align 8"));self.line(format!("call void @free(ptr %t{t})"));
            }
            for (&id,o) in &p.objects{if o.place==Place::Heap{
                let t=self.fresh();self.line(format!("%t{t} = load ptr, ptr %live_p{id}, align 8"));self.line(format!("call void @free(ptr %t{t})"));
            }}
            self.line(if f.ret==Kind::Num{"ret double 0.000000e+00"}else{"ret i32 0"});
        }
        self.out.push_str("}\n\n");
        if self.checked&&f.exported{
            // Preserve the raw ABI for existing callers. Only the checked
            // entry can report a failure without trapping.
            let _=writeln!(self.out,"define {} @axs_fn_{}({params}) {{",abi(f.ret),f.name);
            self.label("entry");self.line("%status = alloca i32, align 4");self.line("store i32 0, ptr %status, align 4");
            let mut args=vec!["ptr %status".to_owned()];
            for v in &f.params{
                if matches!(v.kind,Kind::Buffer|Kind::ByteBuffer){args.push(format!("ptr %p{}, i32 %n{}",v.reg,v.reg));}
                else{args.push(format!("{} %{}{}",abi(v.kind),if v.kind==Kind::Num{"r"}else{"a"},v.reg));}
            }
            self.line(format!("%result = call {} @axs_checked_{}({})",abi(f.ret),f.name,args.join(", ")));
            self.line("%code = load i32, ptr %status, align 4");self.line("%failed = icmp ne i32 %code, 0");
            self.line("br i1 %failed, label %bad, label %ok");
            self.label("bad");self.line("call void @llvm.trap()");self.line("unreachable");
            self.label("ok");self.line(format!("ret {} %result",abi(f.ret)));self.out.push_str("}\n\n");
        }
    }
}
fn has_checked_read(xs:&[Inst])->bool{xs.iter().any(|x|match x{
    Inst::RecordLoad{..}=>true,
    Inst::If{yes,no,..}|Inst::Join{yes,no,..}=>has_checked_read(yes)||has_checked_read(no),
    Inst::Loop{header,body,..}=>has_checked_read(header)||has_checked_read(body),
    _=>false,
})}
fn collect_calls(xs:&[Inst],out:&mut BTreeSet<String>){for x in xs{match x{
    Inst::Call{function,..}=>{out.insert(function.clone());},
    Inst::If{yes,no,..}|Inst::Join{yes,no,..}=>{collect_calls(yes,out);collect_calls(no,out);},
    Inst::Loop{header,body,..}=>{collect_calls(header,out);collect_calls(body,out);},
    _=>{}
}}}
fn failure_closure(m:&crate::cir::Module,p:&ModulePlan)->BTreeSet<String>{
    let mut set=BTreeSet::new();let mut calls=BTreeMap::new();
    for(f,plan)in m.functions.iter().zip(&p.functions){
        if plan.heap_sites>0||!plan.owned_sites.is_empty()||has_checked_read(&f.body){set.insert(f.name.clone());}
        let mut edges=BTreeSet::new();collect_calls(&f.body,&mut edges);calls.insert(f.name.clone(),edges);
    }
    loop{
        let before=set.len();
        for(name,edges)in &calls{if edges.iter().any(|x|set.contains(x)){set.insert(name.clone());}}
        if before==set.len(){return set;}
    }
}
pub fn checked_native(target:Target,p:&ModulePlan,m:&crate::cir::Module)->bool{target==Target::Native&&(p.functions.iter().any(|f|f.heap_sites>0||!f.owned_sites.is_empty())||m.functions.iter().any(|f|has_checked_read(&f.body)))}
pub fn emit(m:Verified<'_>,target:Target,mode:Mode,budget:usize,p:&ModulePlan)->Result<String,String>{
    emit_config(m,target,mode,budget,p,true,true)
}
pub fn emit_config(m:Verified<'_>,target:Target,mode:Mode,budget:usize,p:&ModulePlan,use_induction:bool,zero_elision:bool)->Result<String,String>{
    emit_config_with_rem(m,target,mode,budget,p,use_induction,zero_elision,true,true)
}
pub fn emit_config_with_rem(m:Verified<'_>,target:Target,mode:Mode,budget:usize,p:&ModulePlan,use_induction:bool,zero_elision:bool,rem_specialization:bool,rem_proven_only:bool)->Result<String,String>{
    memory::verify(&m,target,mode,budget,p)?;
    let m=m.module();
    let checked=checked_native(target,p,m);
    let mut e=Emitter{out:String::new(),target,plan:None,seq:0,checked,fallible:failure_closure(m,p),induction:crate::induction::Proofs::default(),use_induction,zero_elision,rem_specialization,rem_proven_only,rem_constants:BTreeSet::new()};
    if checked||p.functions.iter().any(|f|!f.owned_sites.is_empty())||m.functions.iter().any(|f|has_checked_read(&f.body)){e.out.push_str("declare void @llvm.trap()\n");}
    if checked{e.out.push_str("declare ptr @malloc(i64)\ndeclare void @free(ptr)\n\n");}
    let mut attrs=Vec::new();
    for (f,plan) in m.functions.iter().zip(&p.functions){
        let attr=if target==Target::Wasm&&f.exported{let id=attrs.len();attrs.push((id,f.name.clone()));Some(id)}else{None};
        e.function(f,plan,attr);
    }
    for (id,name) in attrs{let _=writeln!(e.out,"attributes #{id} = {{ \"wasm-export-name\"=\"{name}\" }}");}
    for (d,integral,nonnegative) in &e.rem_constants{
        // fptosi executes only after ordered int32 range check. Round-trip
        // ensures the dividend is integral before srem. Positive divisor
        // excludes both zero and INT_MIN/-1 overflow. ORing the original
        // sign bit preserves the JS sign of zero. Slow path is identical
        // IEEE remainder with the magnitude of the constant divisor.
        let bits=(*d as f64).to_bits();
        let suffix=if *nonnegative{"_unsigned"}else if *integral{"_integral"}else{""};
        if *nonnegative{
            let _=writeln!(e.out,r#"
define internal double @axs_rem_i32_{d}{suffix}(double %x) alwaysinline {{
entry:
  %ok = fcmp olt double %x, 0x41F0000000000000
  br i1 %ok, label %fast, label %slow
fast:
  %i = fptoui double %x to i32
  %r = urem i32 %i, {d}
  %v = uitofp i32 %r to double
  ret double %v
slow:
  %other = call double @axs_number_rem(double %x, double 0x{bits:016X})
  ret double %other
}}
"#);
            continue;
        }
        let exact=if *integral{"  br label %fast"}else{"  %back = sitofp i32 %i to double\n  %exact = fcmp oeq double %x, %back\n  br i1 %exact, label %fast, label %slow"};
        let _=writeln!(e.out,r#"
define internal double @axs_rem_i32_{d}{suffix}(double %x) alwaysinline {{
entry:
  %lo = fcmp oge double %x, 0xC1E0000000000000
  %hi = fcmp olt double %x, 0x41E0000000000000
  %ok = and i1 %lo, %hi
  br i1 %ok, label %candidate, label %slow
candidate:
  %i = fptosi double %x to i32
{exact}
fast:
  %r = srem i32 %i, {d}
  %v = sitofp i32 %r to double
  %xb = bitcast double %x to i64
  %vb = bitcast double %v to i64
  %sign = and i64 %xb, -9223372036854775808
  %signed = or i64 %vb, %sign
  %result = bitcast i64 %signed to double
  ret double %result
slow:
  %other = call double @axs_number_rem(double %x, double 0x{bits:016X})
  ret double %other
}}
"#);
    }
    if e.out.contains("call double @axs_number_pow("){e.out.push_str(include_str!("number_pow.ll"));}
    for op in ["fabs","sqrt","floor","ceil","trunc"]{
        if e.out.contains(&format!("@llvm.{op}.f64(")){let _=writeln!(e.out,"declare double @llvm.{op}.f64(double)");}
    }
    if e.out.contains("@llvm.copysign.f64("){e.out.push_str("declare double @llvm.copysign.f64(double, double)\n");}
    if e.out.contains("call i32 @axs_to_uint32("){e.out.push_str(include_str!("number_u32.ll"));}
    if e.out.contains("call double @axs_number_rem("){e.out.push_str(include_str!("number_rem.ll"));}
    Ok(e.out)
}
