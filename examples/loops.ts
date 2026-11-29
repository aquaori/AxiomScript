interface Link { x: number; next: Link | null }
function square(x:number):number { return x*x; }
export function sumSquares(n:number):number {
  let result=0;
  for(let i=0;i<n;i++){
    const p={x:i};
    result+=square(p.x);
  }
  return result;
}
export function cyclicLoop(n:number):number {
  let result=0;
  let i=0;
  while(i<n){
    const a:Link={x:i,next:null};
    const b:Link={x:2,next:a};
    a.next=b;
    result=result+a.next.x+b.next.x;
    i=i+1;
  }
  return result;
}
export function branchLoop(flag:boolean,n:number):number {
  let result=0;
  for(let i=0;i<n;i++){
    if(flag){ const a={x:i}; result+=a.x; }
    else { const b={x:i+1}; result+=b.x; }
  }
  return result;
}
export function nested(n:number):number {
  let result=0;
  for(let i=0;i<n;i++){
    for(let j=0;j<n;j++)result=result+i*j;
  }
  return result;
}
export function factorial(n:number):number {
  if(n<=1)return 1;
  return n*factorial(n-1);
}
export function invert(b:boolean):boolean{return !b;}
export function negativeZero():number{return -0;}
