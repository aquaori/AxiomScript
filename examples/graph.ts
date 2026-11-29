interface Link { x: number; next: Link | null }

export function cycle(x: number): number {
  const a: Link = { x, next: null };
  const b: Link = { x: 2, next: a };
  a.next = b;
  const alias = a;
  alias.x = x + 3;
  if (b.next === null) { return 0; }
  const result = b.next.x + a.next.x;
  return result;
}
export function frontier(flag: boolean, x: number): number {
  let a: Link | null = { x, next: null };
  const b: Link = { x: 7, next: null };
  if (!flag) { a.next = b; a = null; }
  if (a === null) { return 0; }
  return a.x;
}
export function identity(x: number): boolean { const a = { x }; const b = a; const c = { x }; return a === b; }
export function numeric(x: number, y: number): number { const p = { x, y }; return p.x * p.x + p.y * p.y; }
export function detached(flag: boolean, x: number): number {
  const a: Link = { x, next: null }; const b: Link = { x: x + 1, next: null };
  a.next = b; b.next = a;
  if (flag) { a.next = null; return a.x; }
  const r = b.x; return r;
}
export function distinct(x: number): boolean { const a = { x }; const b = { x }; return a !== b; }
export function reassigned(x: number): number { let a = { x }; const b = a; a = { x: x + 1 }; b.x = x + 2; return a.x + b.x; }
export function divide(x: number, y: number): number { return x / y; }
