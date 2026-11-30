import {createHash} from 'node:crypto';
import {emitReadOnlyGraph} from './readonly-graph.mjs';
import {verifyReadOnlyHIR,lexicographicComparator} from './readonly-graph-hir.mjs';

const ident=s=>typeof s==='string'&&/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(s);
const san=s=>'v_'+String(s).replace(/[^A-Za-z0-9_]/g,'_');
export function emitOwnedCallChild(unit){
 if(!unit?.callGraph||!Number.isSafeInteger(unit.id)||unit.id<1||!Array.isArray(unit.exports)||!unit.exports.length)throw Error('AXS call child unit');
 const proof=verifyReadOnlyHIR(unit.result?.hir);
 if(unit.result.hir.kind!=='owned-call-graph-inout')throw Error('AXS call child kind');
 const digest=createHash('sha256').update(JSON.stringify(unit.result.hir)).digest('hex');
 if(digest!==unit.hirDigest)throw Error('AXS call child HIR changed');
 const emitted=emitReadOnlyGraph(unit.result.hir);
 if(emitted.hasHost)throw Error('AXS parent call child cannot import host callbacks');
 const actual=emitted.exports.map(e=>({name:e.name,arity:e.arity,min:e.minArity,inout:!!e.inout,...(lexicographicComparator(unit.result.hir,e.name)?{orderFields:lexicographicComparator(unit.result.hir,e.name)}:{})}));
 if(JSON.stringify(actual)!==JSON.stringify(unit.exports))throw Error('AXS call child export order or signature mismatch');
 const prefix='axs_child_call_'+unit.id+'_';
 // Resident C units share the parent's WASI libc; only standalone
 // freestanding modules emit their own memcpy/memset.
 const c=['#define AXS_RESIDENT_LINK 1','#define axs_region_eval '+prefix+'eval',emitted.c,'#undef axs_region_eval',
  'size_t '+prefix+'region_bytes(void){return REGION_BYTES;}',
  'size_t '+prefix+'result_bytes(void){return RESULT_BYTES;}'].join('\n');
 const cpp=['extern "C" int '+prefix+'eval(const unsigned char*,size_t,uint32_t,unsigned char*,unsigned char*,uint32_t*);',
  'extern "C" size_t '+prefix+'region_bytes(void);','extern "C" size_t '+prefix+'result_bytes(void);',
  'namespace axs_unit_'+unit.id+' {'];
 for(const e of unit.exports){
  if(!ident(e.name)||e.arity>16)throw Error('AXS call child export');
  const ps=Array.from({length:e.arity},(_,i)=>',V a'+i).join('');
  const args=Array.from({length:e.arity},(_,i)=>e.arity===1?'a0':'a'+i).join(',');
  cpp.push('static V m_'+san(e.name)+'(Owned*self,napi_env'+ps+'){std::vector<V> a={'+args+'};return axs_call_region_child(self,'+prefix+'eval,'+prefix+'region_bytes(),'+prefix+'result_bytes(),'+unit.exports.indexOf(e)+',a);}');
 }
 cpp.push('}');
 return {c:c+'\n',cpp:cpp.join('\n')+'\n',proof};
}
