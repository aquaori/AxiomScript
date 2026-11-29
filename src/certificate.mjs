// Independent graph certificate checker. The graph extractor is still trusted.
export function verifyCertificate(c) {
  const live = new Set(c.allocated), roots = new Set(c.roots), keep = new Set(c.keep), drop = new Set(c.drop);
  if (live.size !== c.allocated.length || drop.size !== c.drop.length || keep.size !== c.keep.length) throw Error('duplicate object');
  for (const x of roots) if (!live.has(x) || !keep.has(x)) throw Error('root not retained');
  for (const x of keep) if (!live.has(x) || drop.has(x)) throw Error('invalid retained object');
  for (const x of drop) if (!live.has(x)) throw Error('invalid release');
  if (keep.size + drop.size !== live.size) throw Error('incomplete partition');
  for (const [u,v] of c.edges) {
    if (!live.has(u) || !live.has(v)) throw Error('edge references non-live object');
    if (keep.has(u) && (!live.has(v) || !keep.has(v))) throw Error('retained edge crosses reclamation cut');
  }
  return true;
}
export function synthesizeCertificate(heap, roots, location) {
  const edges = [];
  for (const [id, fields] of heap) for (const v of fields.values()) if (v.kind === 'ref') edges.push([id,v.id]);
  const keep = new Set(roots), todo = [...roots];
  while(todo.length) { const u = todo.pop(); for(const [a,b] of edges) if(a===u && !keep.has(b)){keep.add(b);todo.push(b);} }
  const c = {location, allocated:[...heap.keys()], roots:[...roots], edges, keep:[...keep], drop:[...heap.keys()].filter(x=>!keep.has(x))};
  verifyCertificate(c); return c;
}
