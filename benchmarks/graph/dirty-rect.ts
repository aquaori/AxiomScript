// Linked-region adaptation of Aevia dirtyRenderQueue.enqueue (pinned source
// in upstream/). No candidate IDs: this workload tests rectangle merging and
// full-redraw threshold, not the UI scheduler or rendering.
interface Rect {minX:number;minY:number;maxX:number;maxY:number;next:Rect|null}
export function run(n:number):number{
 let total=0;let dense=false;
 for(let frame=0;frame<n;frame++){
  let head:Rect|null=null;let count=0;let full=false;
  dense=!dense;let x=0;let y=0;
  for(let i=0;i<24;i++){
   x+=3;if(x>20){x=0;y+=3;}if(y>12){y=0;}
   let minX=x;let minY=y;let maxX=x+2;let maxY=y+2;
   if(dense){maxX+=8;maxY+=8;}else if(i>12){maxX+=3;maxY+=3;}
   let prev:Rect|null=null;let cur:Rect|null=head;
   while(cur!==null){
    const next:Rect|null=cur.next;
    if(maxX<cur.minX||minX>cur.maxX||maxY<cur.minY||minY>cur.maxY){prev=cur;cur=next;continue;}
    minX=Math.min(cur.minX,minX);minY=Math.min(cur.minY,minY);
    maxX=Math.max(cur.maxX,maxX);maxY=Math.max(cur.maxY,maxY);
    if(prev===null){head=next;}else{prev.next=next;}
    count-=1;cur=next;
   }
   const rect:Rect={minX,minY,maxX,maxY,next:head};head=rect;count+=1;
   if(count>8){full=true;}
  }
  if(full){total+=1000000;}else{let c:Rect|null=head;while(c!==null){total+=c.minX+c.minY+c.maxX+c.maxY+(c.maxX-c.minX)+(c.maxY-c.minY);c=c.next;}}
 }
 return total;
}
