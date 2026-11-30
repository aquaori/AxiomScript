# G26/G29: independent frozen coverage milestone and Scene composition

## Accepted independent-source milestone B

The unchanged 36-case G4/G9 frozen corpus reaches **26/36 (72.22%)**, 19/24 primary and 7/12 holdout, at commit `059a833b74c395cbf5f87296b9a73e24e003a653`. Prior confirmed coverage was 24/36. New exact cases are original `primesUntil` (external-umbrella-4) and `fsum/Adder` (holdout-d3-array-0). No source pin, adapter, input, denominator or cold/hot protocol changed. Native corpus differential and independent zero-import WASM O0/O3 differential passed; both new candidates additionally have Native O0/O3 exact tests.

- [Actions run 46501927646](https://github.com/aquaori/AxiomScript/actions/runs/46501927646)
- [Frozen job](https://github.com/aquaori/AxiomScript/actions/runs/46501927646/job/142141932840) and [artifact](https://github.com/aquaori/AxiomScript/actions/runs/46501927646/artifacts/15417108665).
- [Native-kernel job](https://github.com/aquaori/AxiomScript/actions/runs/46501927646/job/142141933383) and [artifact](https://github.com/aquaori/AxiomScript/actions/runs/46501927646/artifacts/15418207323): 18/27, all oracle-ready, 18/24 authored and 0/3 external. This matches the 6b8b664 run, not the historical G25 1/3 external result; shard job success is not complete shard coverage.
- Graph job passed. Scene job failed at the missing Rust compiler binary after prior Scene checks passed. The follow-up adds the required Rust build and new integration tests. Do not label 059a833's whole workflow green.

[Archived evidence](evidence/g26-frozen26/checkpoint.json) contains exact successful IDs, run/job/artifact identifiers and local log hashes. Local integration logs are kept alongside it; remote artifacts are separately identified by their SHA-256 metadata.

## Composition and ownership integration

- Generic closed class and constructor-owned bounded Float64Array proof, independently verified receiver provenance, immutable aliases, joins and self-return identity; fsum 60 exact frozen comparisons and seven forged-HIR negatives.
- Original RenderOrderIndex compiled as a C child inside a persistent owner region. Verified root-field callback recipe, graph schema, lexical cursor/visitor consumption, explicit C child handle and lifetime, independent reset-slot proof. Clear/reuse transfers unique child ownership into a new region only after preflight and rejects live cursor escape. Tested 7,132 exact state/lifetime assertions on Native/WASM O0/O3, including mutation interleave, early exit, exception recovery and repeated reset. Native ASan/UBSan 3,374 checks (LSan disabled for Node host); WASM imports zero for this test parent.
- Checked private WASM fault token uses native exception unwinding to run destructors and restore the stack before preserving the raw trap ABI. Only the private fault is caught; unexpected fatal traps invalidate the facade. The unoptimized ABI catch wrapper avoids a clang 18 optimized EH codegen crash; business functions are still compiled at requested O0/O3. No arbitrary C++ exception ABI or general JS exception semantics claimed.
- Original strokeCompiler compileStrokeSample and finishCompiledStroke, 6,321 differential/identity/negative checks across Native/WASM O0/O3 with zero WASM imports. Verified plain-record inout shadow/writeback, numeric rest, safe-integer interpolation, and packet preflight. Separate native C sanitizer harness. Malicious packets cannot perform partial writeback, duplicate mutation, imported-patch substitution or inherited-property writes.
- Old owned-call-region 129 checks including ASan/UBSan/LSan, owned WASM malformed/reentrant/callback recovery and 64-cycle persistent/scratch reset regressions pass locally. No new performance experiment.

## Scope and remaining work

The child-owner differential is a synthetic persistent parent invoking unchanged production RenderOrderIndex; it is not an original SceneCore or SceneEngine instance. The Stroke functions run directly as compiled functions, but resident Scene integration and the entire init/CRUD/spatial/order/update/Render IR chain are not certified. Construction host capabilities, selected reachable methods, external object identity and suspended generators remain restricted or open. Native-kernel external failures remain in the denominator. A remains unmeasured; C stays 1/3. B 26/36 is the only newly reached gate. Continue from the original source chain, keeping independent throughput work deferred until restoration. No main merge or release.
