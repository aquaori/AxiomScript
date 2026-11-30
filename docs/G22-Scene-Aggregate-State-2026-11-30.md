# G21/G22: original Scene aggregate ABI and persistent state

Date: 2026-11-30. Branch feat/verified-ir, PR #3. Pinned Aevia 8e2f00bab647c07805552da520f13e227a0a7707. This is a scoped native engineering checkpoint, not G29 full acceptance or a proof of all TS semantics.

## Implementation
- 0edbea3: fixed tuple input and flat fresh aggregate/tuple output via caller-owned result buffer; nullable output. Explicit value ABI and logical Node facade.
- 395c62c: exact scalar Math abs/sqrt/floor/ceil/trunc/round, preserve signed zero/NaN; Native/WASM and Graph differential. caef6f9: original-source aggregate oracle. bfcc96d: update obsolete sqrt rejection fixture.
- 456b3b3: dynamic numeric result vector, checked capacity, prefix + required count; deterministic retry restricted to no externally mutable input.
- c20e1d9 / 1739415: read-only snapshot helper composition, fixed map property spread into min/max, tuple destructuring, return status preserves input object identity, correct shorthand binding.
- f1f640d: raw C SDK and WASM output ABI, project CLI configuration, overlap checks.
- 6884188: packed fixed aggregate batch with shape/extent/overlap checks, result and status buffers.
- 204d4c0: nullable record presence proof, exact own enumerable spread layout.
- 8664bcf: opt-in closed persistent class, private flat numeric record vector plus scalar header, explicit host-owned buffers, native mutations and state transitions, separate instances and dispose. No general persistent reference graph, no tracing GC/RC or interpreter. Host facade only packs/grows buffers and materializes results.
- c5c8377: elementwise Object.is batch comparator (NaN payload is unobservable at JS Number level, signed zero checked), efficient direct packing, separate batch success count, dispose instance on unexpected native failure, exact record snapshot fields.
- 1874280: checked borrowed-header loads and stores; fixed first persistent rejection. b59b007: obsolete repair negative fixture updated to unsupported Math.sin. 3044f98: stricter exact fresh object/helper return shape and full splice(start,1) index normalization; latest follow-up pending verification at time of initial report.

## Verified checkpoint 1874280
[G18](https://github.com/aquaori/AxiomScript/actions/runs/46411999794) semantic and corpus passed, including 3080 persistent checks across two instances/four methods. Prior [G18](https://github.com/aquaori/AxiomScript/actions/runs/46410542652) 555 aggregate checks, 98647 Math checks, no WASM imports in math fixture. [Scene](https://github.com/aquaori/AxiomScript/actions/runs/46412000167) original-source oracle and native audit passed. 17 production files, 312 callable units, frozen 70 top-level probes, 19 linked at preceding census (9 baseline). 242 units not probed by that census. Six original kernels 12512/12512, ten aggregate callables 19575/19575. Five packed batch cases fully validated, 10309 rows (three 2061-row, one 2078-row, one 2048-row). NaN typed-array byte equality initially failed quantizeInterval despite single-number equality; Object.is per lane now passes. No denominator changes.

### Matched performance
Nine alternating timing repetitions after five warmups, original source V8 output packed to same field/status shape. Ratio = V8 time / native time. Resident uses existing packed input; pack includes constructing and populating Float64Array, but not materializing ordinary result objects. Scalar facade ratio from separate ordinary-object comparison; not directly interchangeable.

| Function | resident vs V8 | pack vs V8 | scalar facade vs V8 |
|---|---:|---:|---:|
| multiplyMatrices | 21.527 | 1.395 | 0.104 |
| transformPoint | 14.053 | 0.491 | 0.027 |
| invertMatrix | 27.846 | 2.164 | 0.146 |
| quantizeInterval | 20.511 | 3.664 | 0.131 |
| merge | 19.777 | 0.997 | 0.058 |

Three of five including packing are faster than V8; merge approximately equal, transformPoint slower. These are useful data-resident throughput results, not whole-engine FPS or a claim that all host costs are removed. Prior benchmark used nested flatMap packer and did not prove quantizeInterval batch; do not compare ratios across runners as causal improvements.

### First original stateful class
DirtyRegionSet add, clear, toArray, shouldRenderFull compiled together from original source. 4096 deterministic operations, 12288 exact checks, including normal and retain variants; native output/decisions identical. Whole tested class workload median ~0.224x V8, so still ~4.46x slower; native call overhead, marshaling and internal work require measured ablation, not presumed sole causes. No native browser integration, no whole-Scene restoration or throughput milestone claimed.

## Regression and outstanding validation
[Prior frozen G20](https://github.com/aquaori/AxiomScript/actions/runs/46410542574) passed: G4 56/99 GM 2.264; G9 56/72 GM 2.070; external remains 4/36. [Native shard](https://github.com/aquaori/AxiomScript/actions/runs/46411560763) corpus passed 18/27, real 1/3. Initial persistent semantic failure was borrowed buffer load; fixed at 1874280. Research CI at 204d4c0 failed obsolete repair test; b59b007 changes only negative fixture. Latest follow-up code 3044f98: [G18](https://github.com/aquaori/AxiomScript/actions/runs/46412363343), [Scene](https://github.com/aquaori/AxiomScript/actions/runs/46412363226), [regular CI](https://github.com/aquaori/AxiomScript/actions/runs/46412363611), [frozen](https://github.com/aquaori/AxiomScript/actions/runs/46412363143) not all confirmed at report time. Do not assert all green. Local terminal offline; all executed results from GitHub Actions. No main merge/release or source edits to Aevia.

## Next
Recheck latest CI and exact shape/splice negatives; extend persistence to multiple heterogeneous vectors and identity-preserving stable references with explicit ownership, then dynamic collections in remaining Scene classes. Measure stateful dispatch fusion and amortized host packing versus V8 on same original workloads. Preserve source/holdout denominators. Full Scene behavior 50/70/90/100% and independent real-source 50/70/90% gates remain unmet.
