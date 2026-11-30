// Frozen G10 program families; training and held-out inputs are external.
export function generate(m){
 let seed=m.seed>>>0;const rnd=n=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return(seed>>>0)%n;};
 const out=[];
 for(const family of m.families)for(let j=0;j<m.perFamily;j++){
  const a=3+rnd(17),b=2+rnd(11),c=5+rnd(13);
  let pre='',body='';
  switch(family){
   case 'range':body='let s=0;for(let i=0;i<n;i++){s+=(k*'+a+'+i%'+b+')%'+c+';}return s;';break;
   case 'bitwise':body='let s=0;let x=k;for(let i=0;i<n;i++){x=((x^i)>>>1)+'+a+';s+=(x&'+(c*7)+')+(k>>>2);}return s;';break;
   case 'closure':body='let x=k;let s=0;const f=(v:number)=>v*'+a+'+x;for(let i=0;i<n;i++){x=(k+i)%'+c+';s+=f(i);}return s;';break;
   case 'control':body='let s=0;for(let i=0;i<n;i++){if(i%'+b+'===0){continue;}for(let j=0;j<'+a+';j++){if(j>i%'+c+'){break;}s+=j+k;}}return s;';break;
   case 'layout':body='let s=0;for(let i=0;i<n;i++){const p={a:i+k,b:i+'+a+',c:i+'+b+',d:i+'+c+',e:i-1,f:i+1};s+=p.a;if(k<0){s+=p.b+p.c+p.d+p.e+p.f;}else{for(let j=0;j<4;j++){s+=p.a;}}}return s;';break;
   case 'allocation':pre='interface R{x:number;next:R|null} ';body='let head:R|null=null;for(let i=0;i<n;i++){head={x:i+k,next:head};}let s=0;while(head!==null){s+=head.x;head=head.next;}return s;';break;
   default:throw Error('unknown family');
  }
  out.push({id:'g10-'+family+'-'+j,family,source:pre+'export function run(n:number,k:number):number{'+body+'}'});
 }
 return out;
}
