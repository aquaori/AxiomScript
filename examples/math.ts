export function min(x:number,y:number):number{return Math.min(x,y);}
export function max(x:number,y:number):number{return Math.max(x,y);}
export function square(x:number):number{return x**2;}
export function both(x:number,y:number):boolean{return x===0 && y===0;}
export function either(x:number,y:number):boolean{return x===0 || y===0;}

export function remainder(a:number,b:number):number{return a%b;}
export function remainderAssign(a:number,b:number):number{a%=b;return a;}
