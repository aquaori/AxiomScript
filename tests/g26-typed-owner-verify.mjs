import assert from "node:assert/strict";
import fs from "node:fs";import os from "node:os";import path from "node:path";
import {extractHIR} from "../src/frontend.mjs";
import {verifyTypedOwnership} from "../src/typed-ownership.mjs";import {adapter} from "../benchmarks/g4/adapters.mjs";

const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"axs-owner-proof-")),repo=path.join(tmp,"repo");fs.mkdirSync(path.join(repo,"src"),{recursive:true});fs.copyFileSync(path.resolve("tests/fixtures/g26-fsum/src/fsum.js"),path.join(repo,"src/fsum.js"));const manifest=JSON.parse(fs.readFileSync("benchmarks/g4/holdout-g9.json","utf8")),spec=manifest.sources.find(x=>x.id==="holdout-d3-array-0"),a=adapter(spec,"./src/fsum.js"),file=path.join(repo,"entry.ts");fs.writeFileSync(file,a.source);
const opts={entries:["run"],graphNumeric:true,dynamicMaps:true,optionalRecords:true,nativeClasses:true,finiteStringKeys:true,nativeVectors:true,inferJS:true,denseArrays:true};
const hir=extractHIR(file,opts),proof=verifyTypedOwnership(hir);
assert.deepEqual({classes:proof.classes,typedFields:proof.typedFields,typedSites:proof.typedSites,checkedCalls:proof.checkedCalls},{classes:1,typedFields:1,typedSites:1,checkedCalls:3});
assert.equal(proof.sites[0].length,32);

const badLength=structuredClone(hir);badLength.native_classes[0].fields.find(f=>f.kind==="typed_array").length=31;
assert.throws(()=>verifyTypedOwnership(badLength),/bound mismatch/);

const badKind=structuredClone(hir);badKind.native_classes[0].fields.find(f=>f.kind==="typed_array").kind="scalar";
assert.throws(()=>verifyTypedOwnership(badKind),/unrecorded typed owner field/);

const cls=hir.native_classes[0],typedField=cls.fields.find(f=>f.kind==="typed_array"),self=cls.methods.find(m=>m.return==="self"),numeric=cls.methods.find(m=>m.return==="num");
assert(self&&numeric&&typedField);

const rebound=structuredClone(hir),rf=rebound.inline_functions.find(f=>f.name===self.helper);
rf.body.splice(rf.body.length-1,0,{span:"forged",op:"set",object:{op:"var",id:self.receiver},field:typedField.name,value:{op:"typed_array",items:[],length:typedField.length}});
assert.throws(()=>verifyTypedOwnership(rebound),/field identity mutation/);

const escaped=structuredClone(hir),nf=escaped.inline_functions.find(f=>f.name===numeric.helper);
const alias=nf.body.find(s=>s.op==="let"&&s.value?.op==="get"&&s.value.field===typedField.name)?.id;assert(Number.isSafeInteger(alias));
nf.body[nf.body.length-1]={span:"forged",op:"return",value:{op:"var",id:alias}};
assert.throws(()=>verifyTypedOwnership(escaped),/typed-array identity escape/);

const wrongReceiver=structuredClone(hir);let forged=false;
function walk(x){if(!x||typeof x!=="object"||forged)return;if(x.op==="call"&&x.function===self.helper){x.args[0]={op:"num",bits:"0000000000000000"};forged=true;return;}for(const v of Object.values(x))if(typeof v==="object")Array.isArray(v)?v.forEach(walk):walk(v);}
for(const f of [...wrongReceiver.functions,...wrongReceiver.inline_functions])walk(f);assert(forged);
assert.throws(()=>verifyTypedOwnership(wrongReceiver),/receiver provenance mismatch/);

const joined=structuredClone(hir),jf=joined.inline_functions.find(f=>f.name===numeric.helper);
jf.body[jf.body.length-1]={span:"forged",op:"return",value:{op:"conditional",cond:{op:"bool",value:true},yes:{op:"var",id:alias},no:{op:"num",bits:"0000000000000000"}}};
assert.throws(()=>verifyTypedOwnership(joined),/incompatible reference provenance/);
const wrongSelf=structuredClone(hir),sf=wrongSelf.inline_functions.find(f=>f.name===self.helper);
sf.body[sf.body.length-1]={span:"forged",op:"return",value:{op:"call",function:cls.constructor,args:[]}};
assert.throws(()=>verifyTypedOwnership(wrongSelf),/method returns wrong owner/);
console.log("G26_TYPED_OWNER_VERIFY "+JSON.stringify({proof,negatives:7}));fs.rmSync(tmp,{recursive:true,force:true});
