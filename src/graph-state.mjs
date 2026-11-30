import path from 'node:path';
import {extractHIR} from './frontend.mjs';
import {compileGraphHIR} from './region-graph.mjs';
// Select all public methods. Private calls resolve to their actual checked
// declaration, and the backend revalidates the state binding table.
export function compileGraphState(file,{className,methods,projectRoot=path.dirname(path.resolve(file)),projectConfig,...opts}={}){
 if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(className??'')||!Array.isArray(methods)||!methods.length||new Set(methods).size!==methods.length||methods.some(m=>!/^[A-Za-z_][A-Za-z0-9_]*$/.test(m)))throw Error('invalid Graph owner selection');
 return compileGraphHIR(extractHIR(file,{entries:methods.map(m=>'__axs_persist_'+className+'_'+m),graphStateClass:className,projectRoot,projectConfig,graphNumeric:true,dynamicMaps:true,nativeVectors:true,denseArrays:true}),{...opts,semanticAudit:true,referenceLoops:true});
}
