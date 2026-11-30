# G22: matched native aggregate ABI performance milestone

Date: 2026-11-30. Branch feat/verified-ir, PR #3. User-defined stop gate: a module/data structure/TS native capability improves its throughput relative to V8 by at least **0.3× absolute** versus the previous implementation on the same semantic and cost scope. Scene 50/70/90/100% restoration and performance, and real-source 50/70/90% coverage gates are unchanged. This report claims only the packed, data-resident aggregate batch module's performance gate.

## Implementation and reproducibility

- 14f5529: corrected milestone contract; add shape-specific logical JS facade and opt-in native Clang/LLD LTO for Linux addon link. The latter links already verified LLVM and generated C wrappers with `-flto -fuse-ld=lld -Wl,-Bsymbolic-functions`. Same original HIR/CIR for LTO on/off, no changed guards, no source modifications. The Node-API export interface stays unchanged; external ELF interposition of private native kernel calls is not an addon contract. No JS fallback, tracing GC or runtime RC added.
- 4bff3a7: independent paired benchmark and differential tests for static, LTO and combined paths.
- c99e7ff: coalesce logical row check within contiguous scalar record reads; preserve actual physical extent checks, do not move checks across writes. Tested independently with baseline, row and combined variants. No major end-to-end gain established.
- a08a7d0: explicit CLI `--addon-lto on|off` and `--specialized-facade on|off`, aggressive profile enables static facade unless overridden; LTO remains opt-in, Linux/LLD required. Manifest records options.
- c784080: experimental fixed private result-buffer reuse in specialized value facade; new output values copied into independent JS objects/arrays; reentrant argument validation occurs before native call, native cannot call JS. Not enabled by default; latest tests pending at first documentation checkpoint.

Benchmark: `node benchmarks/aevia/abi-performance.mjs benchmarks/aevia/scene-manifest.json <pinned-checkout> <out>`. Pinned original Aevia 8e2f00bab647c07805552da520f13e227a0a7707, source blob checks and clean tree verification. Original functions, exact prior input generator/draw order, full output shape, null and identity checks. Baseline uses the previous non-LTO generic ABI; candidate uses **same** resident batch, not switching from scalar to batch or removing pack costs. 15 rotated matched timing rounds after warmup; same number of iterations for all configurations, no fast-math/FP contraction. Ratios are median V8 time / median AXS time, delta = candidate ratio - baseline ratio. Separate resident, pack-inclusive, and ordinary-object facade scope. V8 batch output writes same packed fields and status values. All tested outputs compared using Object.is including signed zero and NaN semantics.

## Result: packed resident aggregate processing

| Original source function | Intel baseline | Intel LTO | delta | AMD baseline | AMD LTO | delta |
|---|---:|---:|---:|---:|---:|---:|
| multiplyMatrices | 26.527 | 36.798 | +10.271 | 34.802 | 54.894 | +20.092 |
| transformPoint | 16.144 | 23.817 | +7.672 | 16.451 | 23.992 | +7.541 |
| invertMatrix | 26.233 | 35.678 | +9.445 | 38.857 | 51.810 | +12.952 |
| quantizeInterval | 14.357 | 17.035 | +2.678 | 12.903 | 16.443 | +3.540 |
| merge | 25.528 | 42.408 | +16.880 | 25.866 | 39.354 | +13.488 |
| geometric mean | 21.034 | 29.565 | +8.531 | 23.667 | 33.806 | +10.139 |

Intel Xeon 6975P-C [run 46414976936](https://github.com/aquaori/AxiomScript/actions/runs/46414976936): 1,271,455 checks, 21 measured scopes, LTO wins 71/75 timing rounds for five resident groups; GM +40.56%. AMD EPYC 9V45 [run 46415326816](https://github.com/aquaori/AxiomScript/actions/runs/46415326816): 1,296,031 checks, 21 measured scopes, LTO wins 75/75 resident timing rounds; GM +42.84%. All five positive deltas on both machines exceed +0.3×, with median paired deltas also above threshold. This is the **same already-supported aggregate batch path** as the preceding checkpoint, with actual same-run baseline/candidate comparisons. It is a localized module-level V8 performance milestone, not restoration, universal TS performance or application FPS.

## Cost-sensitive results that do NOT qualify

| Scope | Intel baseline → candidate | AMD baseline → candidate |
|---|---:|---:|
| Five groups with input pack (LTO) | 1.355 → 1.378 | 1.372 → 1.408 |
| Ten ordinary logical facades (static generation) | 0.046 → 0.077 | 0.049 → 0.084 |
| DirtyRegionSet full class workload | 0.236 → 0.316 (static) | 0.242 → 0.328 (rowCombined) |

No whole-class improvement reaches +0.3×. Resident batch excludes packing and ordinary JS output reconstruction; the previous benchmark excluded those same costs. All three cost scopes measured rather than transferring resident wins to end-to-end performance. The major remaining bottleneck is boundary and representation conversion; profile before asserting exact fraction. Scene coverage remains 19/70 compile-link probes (312 total callable inventory; no restoration percentage), prior 16 differential functions and one four-method class. No real-source 50% milestone.

## Acceptance and remaining work

[G18 at 4bff3a7](https://github.com/aquaori/AxiomScript/actions/runs/46414976775): semantic and corpus passed; 894 aggregate and 5405 persistent checks including new candidate parity, negative inputs, aliases and detached output ownership. [G18 at c99e7ff](https://github.com/aquaori/AxiomScript/actions/runs/46415326624): both jobs passed, 894 aggregate/6955 persistent checks with coalesced row candidate. CLI and private scratch follow-ups at a08a7d0 and c784080 have additional regression jobs; do not claim latest head all-green until confirmed. Prior 3044f98 all four named major workflows passed. No local terminal available; GitHub Actions execution only. No merge, release, or Aevia source edits.

Next: retain these matched scopes, optimize full logical/stateful interface, expand persistent identity and heterogeneous collections towards SpatialGridIndex/RenderOrderIndex/SceneCore, maintain independent real-source denominator and strict constraints. Report interim progress without stopping unless one of the three user-defined gates is met.

### Third independent runner and CLI acceptance

[AMD EPYC 7763 run 46415569867](https://github.com/aquaori/AxiomScript/actions/runs/46415569867), code a08a7d0, passed 1,296,031 checks, five resident batch groups all 15/15 wins. Resident GM 22.854→36.897 (+14.044× V8); individual deltas +23.570, +17.232, +11.833, +3.814, +19.905. [G18 46415569532](https://github.com/aquaori/AxiomScript/actions/runs/46415569532) semantic and corpus passed, including actual CLI flag/manifest/negative option tests (898 aggregate, 6955 persistent checks). Latest scratch experiment c784080: [G18](https://github.com/aquaori/AxiomScript/actions/runs/46415744098), [paired benchmark](https://github.com/aquaori/AxiomScript/actions/runs/46415743820), [regular CI](https://github.com/aquaori/AxiomScript/actions/runs/46415743774), [frozen](https://github.com/aquaori/AxiomScript/actions/runs/46415743843), [Scene](https://github.com/aquaori/AxiomScript/actions/runs/46415744094) not all completed at this checkpoint. The validated LTO milestone is independent of this opt-in follow-up.
