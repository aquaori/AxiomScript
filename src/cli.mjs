#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {compile} from './compiler.mjs';
const [command,file,...args]=process.argv.slice(2);
function option(key,defaultValue){const i=args.indexOf(key);if(i<0)return defaultValue;if(i+1>=args.length||args[i+1].startsWith('--'))throw Error(`missing ${key} value`);return args[i+1];}
try {
  if(!['build','analyze','emit'].includes(command)||!file)throw Error('usage: axs build|analyze|emit FILE [--target native|wasm] [--out PATH] [--entry NAME] [--budget N]');
  for(let i=0;i<args.length;i+=2)if(!['--target','--out','--entry','--budget'].includes(args[i])||i+1>=args.length)throw Error(`unknown or incomplete option ${args[i]}`);
  const target=option('--target','native');const r=compile(path.resolve(file),{target,budget:Number(option('--budget','256'))});
  if(command==='analyze'){console.log(JSON.stringify({stats:r.stats,exports:r.exports,certificates:r.certificates},null,2));}
  else if(command==='emit'){console.log(r.c);}
  else {
    const out=path.resolve(option('--out',target==='wasm'?'out.wasm':process.platform==='win32'?'out.exe':'out'));
    fs.mkdirSync(path.dirname(out),{recursive:true});
    let c=r.c;
    if(target==='native'){
      const entry=option('--entry',r.exports[0].name), f=r.exports.find(x=>x.name===entry);if(!f)throw Error('unknown entry');
      const pars=f.paramKinds.map((k,i)=>k==='bool'?`(strtod(argv[${i+1}], 0) != 0.0)`:`strtod(argv[${i+1}], 0)`);
      c+=`\n#include <stdio.h>\nint main(int argc, char **argv) { if (argc != ${pars.length+1}) return 2; printf("%.17g\\n", (double)axs_fn_${entry}(${pars.join(', ')})); return 0; }\n`;
    }
    fs.writeFileSync(out+'.c',c);fs.writeFileSync(out+'.proof.json',JSON.stringify({stats:r.stats,certificates:r.certificates},null,2));
    const flags=target==='wasm'?['--target=wasm32','-nostdlib','-Wl,--no-entry']:[];
    const p=spawnSync(process.env.CLANG||'clang',[...flags,'-std=c11','-O2','-fno-fast-math','-ffp-contract=off',out+'.c','-o',out],{stdio:'inherit'});
    if(p.error||p.status!==0)throw Error(`clang failed: ${p.error?.message||p.status}`);
    console.log(`AXS ${target}: ${out} (${r.stats.paths} paths, ${r.certificates.length} release certificates)`);
  }
} catch(e){console.error(e.message);process.exitCode=1;}
