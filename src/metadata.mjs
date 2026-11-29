import fs from 'node:fs';
import {createHash} from 'node:crypto';
const type=k=>k==='num'?'number':k==='bool'?'boolean':'Float64Array';
export function writeMetadata(result,out,target){
  const hash=s=>createHash('sha256').update(s).digest('hex');
  const meta={version:1,target,exports:result.exports,batchExports:result.batch_exports||[],dependencies:result.hir?.dependencies||null,effects:result.effects||null,llvmSha256:hash(result.llvm),binarySha256:hash(fs.readFileSync(out))};
  fs.writeFileSync(out+'.manifest.json',JSON.stringify(meta,null,2)+'\n');
  if(target==='addon'){
    const declarations=result.exports.map(f=>'export function '+f.name+'('+f.params.map((k,i)=>'arg'+i+': '+type(k)).join(', ')+'): '+type(f.ret)+';');
    for(const f of result.batch_exports||[])declarations.push('export function '+f.name+'_batch(input: Float64Array, output: Float64Array): void;');
    fs.writeFileSync(out+'.d.ts',declarations.join('\n')+'\n');
  }
}
