// Seeded program generator, fixed before executing the G4 baseline.
// Families intentionally include currently unsupported semantics.
export function generate(spec){
 let seed=spec.seed>>>0;
 const rnd=n=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)%n;};
 const wrap=(s,pre='')=>pre+'export function run(n:number):number{'+s+'}';
 const cases=[];
 for(const family of spec.families)for(let j=0;j<spec.perFamily;j++){
  const a=2+rnd(23),b=2+rnd(17),c=2+rnd(11),d=1+rnd(7),v=rnd(3);let body,pre='';
  const expression=(depth)=>depth===0?['i','x',String(a),String(b)][rnd(4)]:
   '('+expression(depth-1)+['+','-','*'][rnd(3)]+expression(depth-1)+')';
  switch(family){
   case 'numeric':body='let s=0;let x='+a+';for(let i=0;i<n;i++){x=(x+'+b+')%'+(c*19)+';if(i%'+c+'===0){s+='+expression(2)+';}else{s-=x/'+d+';}}return s;';break;
   case 'bitwise':body='let s=0;let x='+a+';for(let i=0;i<n;i++){x=((x^i)>>>1)+'+b+';s+=(x&'+(c*17)+')'+['+','-','^'][v]+'(i>>> '+d+');}return s;';break;
   case 'record':body='let s=0;for(let i=0;i<n;i++){const p={x:i+'+a+',y:i-'+b+',z:'+c+'};p.x+=p.y;'+(v===0?'s+=p.x+p.z;':v===1?'s+=p.x*p.y-p.z;':'if(p.x>p.y){s+=p.z;}else{s+=p.y;}')+'}return s;';break;
   case 'alias':body='let s=0;for(let i=0;i<n;i++){const p={x:i+'+a+'};const q={x:i+'+b+'};let r=p;if(i%'+c+'===0){r=q;}r.x+='+d+';if(r===q){s+=q.x;}else{s+=p.x;}'+(v===1?'s+=p.x-q.x;':'')+'}return s;';break;
   case 'owned-array':body='let s=0;for(let i=0;i<n;i++){let len='+a+';if(i%'+c+'===0){len='+b+';}const q=new Float64Array(len);for(let k=0;k<len;k++){q[k]=i+k*'+d+';}for(let k=len-1;k>=0;k--){s+=q[k]??0;}}return s;';break;
   case 'closure':body='let s=0;let x='+a+';const f=(y:number)=>x+y*'+d+';for(let i=0;i<n;i++){x=(x+i)%'+(c*23)+';s+=f(i);'+(v===1?'x+=1;s+=f(2);':'')+'}return s;';break;
   case 'cross-generation':pre='interface R{x:number;next:R|null} ';body='let h:R|null=null;let s=0;for(let i=0;i<n;i++){const p:R={x:i+'+a+',next:'+(v===0?'h':'null')+'};const q:R={x:i+'+b+',next:p};'+(v===0?'h=q;':'p.next=q;if(h!==null&&h.next!==null){s+=h.next.x;}h=p;')+'s+=q.x;}'+(v===0?'while(h!==null){s+=h.x;h=h.next;}':'')+'return s;';break;
   case 'collection':body='const m=new Map<number,number>();let s=0;for(let i=0;i<n;i++){const k=i%'+a+';m.set(k,i+'+b+');s+=m.get(k)??0;'+(v===1?'if(i%'+c+'===0){m.delete(k);}':'')+'}return s+m.size;';break;
   case 'exception':body='let s=0;for(let i=0;i<n;i++){try{if(i%'+c+'===0){throw new Error("test");}s+=i+'+a+';}catch{s+='+b+';}}return s;';break;
   case 'control':body='let s=0;for(let i=0;i<n;i++){if(i%'+c+'===0){continue;}for(let k=0;k<'+b+';k++){if(k>i%'+a+'){break;}s+=i+k;}'+(v===1?'if(s>1e12){return s;}':'')+'}return s;';break;
   default:throw Error('unknown family '+family);
  }
  cases.push({id:'generated-'+family+'-'+j,group:'generated',family,source:wrap(body,pre)});
 }
 return cases;
}
