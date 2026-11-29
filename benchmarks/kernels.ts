interface Link { x:number; next:Link|null }
export function numeric(n:number):number {
  let s=0;
  for(let i=0;i<n;i++){s=s+(i*0.25+1)/(i+2);}
  return s;
}
export function graph(n:number):number {
  let s=0;
  for(let i=0;i<n;i++){
    const a:Link={x:i,next:null};
    const b={x:i+1,next:a};
    a.next=b;
    s=s+a.next.x+b.next.x;
  }
  return s;
}
