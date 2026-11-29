import assert from 'node:assert/strict';
import {verifyRust} from '../src/rust-proof.mjs';
const c={allocated:[11,23],roots:[11],edges:[],keep:[11],drop:[23]};
const checker=process.env.AXS_PROOF_CHECKER;
if(!checker)throw Error('AXS_PROOF_CHECKER required');
assert(verifyRust([c],checker));
for(const bad of [{...c,edges:[[11,23]]},{...c,drop:[23,23]},{...c,roots:[99]},{...c,edges:[[99,23]]},{...c,keep:[],drop:[11,23]}])assert.throws(()=>verifyRust([bad],checker));
console.log('Rust bridge: 1 valid and 5 invalid proof cases');
