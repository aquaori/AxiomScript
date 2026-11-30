// Pure layout derivation from checked logical ABI and flattened exports.
// Fixed aggregate results only. No JS object access in the native batch.
export function aggregateBatchSpecs(exports,valueABI=[]){
 const specs=[];
 for(const e of valueABI){
  const o=e.output;if(!o||e.identityPairs?.length||!['tuple','record'].includes(o.kind))continue;
  const f=exports.find(f=>f.name===e.name);if(!f)throw Error('missing aggregate export');
  if(!e.params.every(p=>['num','bool','tuple','record'].includes(p.kind)))continue;
  const lanes=e.params.flatMap(p=>p.fields?p.fields.map(f=>f.kind):[p.kind]);
  if(!lanes.length||lanes.length>64||lanes.some(k=>!['num','bool'].includes(k))||f.params.length!==lanes.length+1||lanes.some((k,i)=>f.params[i]!==k)||f.params.at(-1)!=='buffer')throw Error('aggregate batch ABI mismatch');
  const width=o.fields.length;if(!Number.isSafeInteger(width)||width<1||width>32||!['bool','num'].includes(f.ret))throw Error('invalid aggregate width');
  specs.push({name:e.name,arity:lanes.length,width,lanes,ret:f.ret,maxRows:Math.floor(10000000/Math.max(lanes.length,width)),status:o.aliases?.length?'0=null;1=fresh;2+logical arg index=alias':'0=null;1=fresh'});
 }
 return specs;
}
// C row loop. Output/tag regions and input must be disjoint, caller
// checks capacities. Unwritten rows for null/alias are zero-filled for
// deterministic output. Tags are numeric to keep a homogeneous ABI.
export function aggregateBatchBody(spec,symbol,checked){
 const args=spec.lanes.map((k,i)=>(k==='bool'?'(int32_t)':'')+'input[(size_t)row*'+spec.arity+'u+'+i+'u]');
 return ['for(uint32_t row=0;row<rows;row++){',
 ...(spec.lanes.some(k=>k==='bool')?spec.lanes.flatMap((k,i)=>k==='bool'?['if(input[(size_t)row*'+spec.arity+'u+'+i+'u]!=0.0&&input[(size_t)row*'+spec.arity+'u+'+i+'u]!=1.0)return 10;']:[]):[]),
 '}','for(uint32_t row=0;row<rows;row++){double *dst=output+(size_t)row*'+spec.width+'u;',
 'for(uint32_t j=0;j<'+spec.width+'u;j++)dst[j]=0.0;',
 ...(checked?['int32_t status=0;']:[]),
 'double tag=(double)'+symbol+spec.name+'('+[...(checked?['&status']:[]),...args,'dst',spec.width+'u'].join(',')+');',
 ...(checked?['if(status)return 11;']:[]),
 'tags[row]=tag;}return 0;'].join('\n');
}
