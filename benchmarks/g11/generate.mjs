export function generate(m){
 const heavy='function kernel(n:number):number{let s=0;for(let i=0;i<n;i++){s+=(i%17)*(i%13);}return s;}';
 const graph='interface R{x:number;next:R|null} function kernel(n:number):number{let h:R|null=null;let s=0;for(let i=0;i<n;i++){const p:R={x:i,next:null};p.next=p;if(i%7===0)h=p;if(h!==null)s+=h.x;}return s;}';
 const tiny='function kernel(x:number):number{return x*x+1;}';
 const bit='function kernel(n:number):number{let x=3;let s=0;for(let i=0;i<n;i++){x=((x^i)>>>1)+7;s+=(x&31);}return s;}';
 const defs={
 'heavy-scalar':heavy+' export function run(n:number):number{let s=0;for(let i=0;i<30;i++)s+=kernel(10000+n+i);return s;}',
 'tiny-scalar':tiny+' export function run(n:number):number{let s=0;for(let i=0;i<20000;i++)s+=kernel(i+n);return s;}',
 'batch-array':tiny+' function map(input:Float64Array):Float64Array{const out=new Float64Array(input.length);for(let i=0;i<input.length;i++){out[i]=kernel(input[i]);}return out;} export function run(n:number):number{const a=Float64Array.from({length:20000},(_,i)=>i%101+n),b=map(a);let s=0;for(const x of b)s+=x;return s;}',
 'mixed-dynamic':bit+' export function run(n:number):number{const f=new Function("x","return x+1");let x=n;eval("x+=1");const m=new Map();let s=0;for(let i=0;i<25;i++){m.set(i,f(x));try{if(i%7===0)throw 2;s+=kernel(8000+i)+m.get(i);}catch(e){s+=Number(e);}}return s;}',
 'graph':graph+' export function run(n:number):number{let s=0;for(let i=0;i<10;i++)s+=kernel(10000+n+i);return s;}',
 'polymorphic':heavy+' export function run(n:number):number{let s=0;for(let i=0;i<30;i++){const x=n<0&&i%2===0?String(2000+i):2000+n+i;s+=kernel(x as number);}return s;}'
 };
 return m.families.map(id=>({id,source:defs[id]}));
}
