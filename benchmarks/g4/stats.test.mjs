import assert from 'node:assert/strict';
import {timing,compare,summarize} from './stats.mjs';
const fast=timing([[1,1],[1,1],[1,1]]),slow=timing([[2,2],[2,2],[2,2]]);
assert.equal(compare(slow,fast).outcome,'faster');assert.equal(compare(fast,slow).outcome,'slower');assert.equal(compare(fast,fast).outcome,'equivalent');
const g=summarize([{group:'x',status:'faster',correct:true,baselineReady:true,attempts:[{compiled:true}],comparison:compare(slow,fast)},{group:'x',status:'compile-failed',baselineReady:true,attempts:[]},{group:'x',status:'no-adapter',attempts:[]}]).all;
assert.equal(g.total,3);assert.equal(g.jointWinRate,1/3);assert.equal(g.conditionalWinRate,1);assert.equal(g.compatibility,1/3);assert.equal(g.acceptedAny,1);console.log('G4 statistics tests passed');
