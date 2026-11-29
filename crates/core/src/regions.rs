//! Bounded exact partition search over already-proved object lifetimes.
//! Objective is allocation overhead + weighted retained byte-time, not actual
//! runtime or peak RSS. All inputs are finite single-allocation instances.
use crate::Result;

#[derive(Debug,Clone,Copy)]
pub struct Lifetime { pub birth:u32, pub last_use:u32, pub bytes:u32 }
#[derive(Debug,Clone,PartialEq,Eq)]
pub struct Region { pub members:Vec<usize>, pub reset_at:u32 }
#[derive(Debug,Clone,PartialEq,Eq)]
pub struct Plan { pub regions:Vec<Region>, pub cost:u128 }

fn cost_for(xs:&[Lifetime], members:&[usize], overhead:u64, max_bytes:u64)->Result<(u32,u128)> {
    if members.is_empty() {return Err("empty region");}
    let mut reset=0;
    let mut bytes=0u64;
    for &i in members {
        let x=xs.get(i).ok_or("unknown object")?;
        if x.last_use < x.birth || x.bytes==0 {return Err("invalid lifetime");}
        reset=reset.max(x.last_use);
        bytes+=u64::from(x.bytes);
    }
    if bytes>max_bytes {return Err("region capacity exceeded");}
    let cost=u128::from(overhead)+members.iter().map(|&i| {
        let x=xs[i]; u128::from(x.bytes)*u128::from(reset-x.last_use)
    }).sum::<u128>();
    Ok((reset,cost))
}

pub fn verify_plan(xs:&[Lifetime],p:&Plan,overhead:u64,max_bytes:u64)->Result<()> {
    let mut seen=vec![false;xs.len()];
    let mut cost=0u128;
    for r in &p.regions {
        let (reset,c)=cost_for(xs,&r.members,overhead,max_bytes)?;
        if reset!=r.reset_at {return Err("invalid reset point");}
        for &i in &r.members {
            if std::mem::replace(&mut seen[i],true) {return Err("duplicate object");}
        }
        cost=cost.checked_add(c).ok_or("cost overflow")?;
    }
    if seen.contains(&false)||cost!=p.cost {return Err("invalid partition or objective");}
    Ok(())
}

pub fn optimize(xs:&[Lifetime],overhead:u64,max_bytes:u64)->Result<Plan> {
    // O(3^n) exact reference oracle; reject above budget, no claim of scalability.
    if xs.len()>14 {return Err("exact region search budget exceeded");}
    let limit=1usize<<xs.len();
    let mut group=vec![None;limit];
    for (mask,g) in group.iter_mut().enumerate().skip(1) {
        let m:Vec<_>=(0..xs.len()).filter(|i|mask&(1<<i)!=0).collect();
        *g=cost_for(xs,&m,overhead,max_bytes).ok();
    }
    let mut dp=vec![None::<u128>;limit];
    let mut choose=vec![0usize;limit];
    dp[0]=Some(0);
    for mask in 1..limit {
        let anchor=mask&mask.wrapping_neg();
        let mut sub=mask;
        while sub!=0 {
            if sub&anchor!=0 {
                if let (Some((_,c)),Some(rest))=(group[sub],dp[mask^sub]) {
                    let total=c+rest;
                    if dp[mask].map_or(true,|v|total<v) {dp[mask]=Some(total);choose[mask]=sub;}
                }
            }
            sub=(sub-1)&mask;
        }
    }
    let cost=dp[limit-1].ok_or("no feasible partition")?;
    let mut mask=limit-1;
    let mut regions=Vec::new();
    while mask!=0 {
        let sub=choose[mask];
        let members=(0..xs.len()).filter(|i|sub&(1<<i)!=0).collect();
        regions.push(Region{members,reset_at:group[sub].unwrap().0});
        mask^=sub;
    }
    let plan=Plan{regions,cost};
    verify_plan(xs,&plan,overhead,max_bytes)?;
    Ok(plan)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn merges_equal_lifetimes() {
        let xs=[Lifetime{birth:0,last_use:2,bytes:8};3];
        let p=optimize(&xs,20,64).unwrap();
        assert_eq!((p.regions.len(),p.cost),(1,20));
        assert!(verify_plan(&xs,&p,20,16).is_err());
    }
    #[test] fn separates_costly_retention() {
        let xs=[Lifetime{birth:0,last_use:1,bytes:100},Lifetime{birth:0,last_use:10,bytes:100}];
        let p=optimize(&xs,20,1000).unwrap();
        assert_eq!((p.regions.len(),p.cost),(2,40));
    }
    #[test] fn rejects_forged_plan() {
        let xs=[Lifetime{birth:0,last_use:3,bytes:8}];
        let mut p=optimize(&xs,20,64).unwrap();
        p.regions[0].reset_at=2;
        assert!(verify_plan(&xs,&p,20,64).is_err());
    }
}
