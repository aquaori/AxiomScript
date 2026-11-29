fn jsmin(a:f64,b:f64)->f64{if a.is_nan()||b.is_nan(){return f64::NAN;}if a==b{return f64::from_bits(a.to_bits()|b.to_bits());}if a<b{a}else{b}}
fn jsmax(a:f64,b:f64)->f64{if a.is_nan()||b.is_nan(){return f64::NAN;}if a==b{return f64::from_bits(a.to_bits()&b.to_bits());}if a>b{a}else{b}}
#[no_mangle]
pub extern "C" fn axs_fn_distanceToSegmentSquared(px:f64,py:f64,ax:f64,ay:f64,bx:f64,by:f64)->f64{
 let dx=bx-ax;let dy=by-ay;
 if dx==0.0&&dy==0.0{return (px-ax)*(px-ax)+(py-ay)*(py-ay);}
 let t=jsmax(0.0,jsmin(1.0,((px-ax)*dx+(py-ay)*dy)/(dx*dx+dy*dy)));
 let x=ax+t*dx;let y=ay+t*dy;(px-x)*(px-x)+(py-y)*(py-y)
}
#[no_mangle]
pub unsafe extern "C" fn axs_batch_distanceToSegmentSquared(a:*const f64,out:*mut f64,n:u32)->i32{
 if n>10_000_000{return 1;}
 for i in 0..n as usize{let p=a.add(i*6);*out.add(i)=axs_fn_distanceToSegmentSquared(*p,*p.add(1),*p.add(2),*p.add(3),*p.add(4),*p.add(5));}0
}
