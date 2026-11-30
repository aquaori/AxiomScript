# G10 — runtime feedback-guided compilation and local graph collection

2026-11-30. Baseline compiler checkpoint fbe30bd; frozen G10 manifest 24c3d7f. No AI or API credentials used.

## Changes

- Graph training instrumentation emits actual function/field access, allocation, peak physical rows, branch/loop, call/inlined-call and alias comparison events. Numeric entry value distributions retain counts for i32, negative zero, fractional and nonfinite values. Profile identity hashes the exact HIR (including dependency hashes and selected entries). Profile-guided ranges are guarded; observations never justify removing memory safety checks.
- Profile guides narrower integer range facts, checked AoS/SoA layout, bounded initial region capacity (growth retained), and optional scalar hot-call inlining. CIR scalar expression inlining is restricted to pure scalar substitutions. Train-only candidate search compares CIR, Graph, joint memory planning and scalar inlining, with a 5% adoption threshold; candidate output must match baseline on training data. LLVM PGO remains optional. CLI feedback-build performs native collection, selection, final link and writes evidence.
- LocalGC: optional checked stable typed handles, iterative marking from lexical roots, per-shape live/mark/free lists, sweep/reuse at loop backedges, adaptive allocation threshold. Disabled in combination with ring/rollback code generation; no native external reference roots, shape mutation or cross-ABI object identity. Not end-to-end formally verified. Uses heap-backed storage and does not shrink capacity. Explicit host/native hybrid supports a pure scalar native kernel and ordinary ECMAScript fallback through V8; host dynamic features are not native compiler coverage.
- 610fd09/259dfb0 strengthen induction across continue and nested branches and bounded additive accumulators; integer arithmetic proof bounds use BigInt to avoid rounding 2^53+1 into an exact range. Added tests for guarded narrow ranges, call/layout decisions and boundary values; newest gate pending at writing.

## Commands

Training file JSON: {"version":1,"args":[["12001","3"],["14003","5"],["16001","7"],["18013","11"]]}.

```sh
node src/axs.mjs feedback example.ts --entry run --profile-train train.json --out profile.json
node src/axs.mjs graph example.ts --entry run --semantic-profile profile.json --out build/profile
node src/axs.mjs feedback-build example.ts --entry run --profile-train train.json --pgo-train train.json --out build/feedback
node src/axs.mjs graph example.ts --entry run --local-gc on --out build/gc
node src/axs.mjs hybrid kernel.ts --entry run --out build/kernel.node
```

The explicit hybrid API bindHybridKernel(binary, originalFunction, {trainingProfile}) must be supplied the matching original implementation. It does not automatically partition an arbitrary module. Profiling/build execute developer-selected training programs; use trusted inputs.

## Results

All figures from successful CI jobs, same-host within each row. G10 12 generated source cases, 36 held-out in-distribution, 72 shifted (negative, fractional, outside i32, -0, NaN, Infinity), and 48 edge case/input combinations. Exact Object.is checks; 3 independent processes, 8 warmups, 12 samples. All 108 timed combinations correct for all four main groups. The corpus is not representative of the JS ecosystem, and training selection may vary between runners.

| Run | CPU | Static / V8 | LLVM PGO / static | Semantic / static | Combined / static | Combined / V8 | Narrow profile / broad guard |
|---|---|---:|---:|---:|---:|---:|---:|
| 46361306483 | EPYC 9V74 | 0.5011 | 1.0204 | 1.9483 | 1.9872 | 0.9958 | not measured |
| 46361966300 | EPYC 9V74 | 0.5056 | 1.0199 | 2.2648 | 2.3095 | 1.1677 | 1.4548 |
| 46362121193 | EPYC 7763 | 0.5381 | 1.0433 | 2.3406 | 2.4100 | 1.2968 | 1.5000 |

Ratios are geometric means of in-distribution timings. The second and third rows include narrower guarded canonical induction and diagnostic broad-guard comparison. 46361966300: closure profile / V8 1.6244x and 1.6764x, versus static .6024x/.6121x; control 0.6509x and .7007x; range profile / broad guard 2.4295x/3.4433x; closure narrow/broad 3.3402x/3.3575x; bitwise narrow/broad near 1x (benefit mainly static integer storage). Allocation about 1.18x static, layout candidate not selected. 46362121193 shifted semantic/static .9685x, combined/static .9213x, narrow/broad .9297x. Negative result is retained. 46362121193 passed 154 semantic differential cases including end-to-end CLI API, plus 196 GC sanitizer/ordinary checks; 7 graph programs x 2 layouts x 7 inputs x 2 builds.

### Local GC cold wall / peak RSS

46361620738, Xeon 6975P-C: conditional-retention 1,000,000 allocations: V8 31.685 ms / 54572 KiB, region 9.748 ms / 17600 KiB, localGC 7.030 ms / 1856 KiB. Retain-all 300000: V8 39.173 ms / 69500 KiB, region 5.468 ms / 6448 KiB, localGC 11.458 ms / 10304 KiB. 46361966300 replicated trend (conditional region 17312 -> 1912 KiB; retain-all region 6564 -> 10412 KiB). GC is not default and not a universal performance gain.

### Dynamic application

46361966300: host V8 evaluates new Function, direct eval, exception, Map and cyclic objects. Only pure numeric kernel is native. 300000 native dispatches and zero fallback calls on nominal distribution; shifted 100020 native and 199980 host. Same-process exploratory medians 1.999 ms pure host vs 3.087 hybrid; shifted 5.983 vs 6.414 ms. Type-boundary and N-API overhead matter; no native full-language performance claim.

### Regression and limits

46361966108 native/WASM, Windows, Lean all passed; 46361966122 G4 default 49/99 correct, 24/99 wins, 1.249x matched geomean, real TS 1/16, JS 0/8, Octane 0/15. Older G5-G9 all workflows on fbe30bd passed. Latest 259dfb0 G10 workflow 46362500552 and other G3/G4/G5-G9 workflows started; no claim of success before completed logs.

G10 currently profiles checked Graph scalar kernels rather than arbitrary JS heap/closures. Alias equality is observed, not used to assume no alias; branch counts recorded but LLVM handles backend branch PGO; no full high-level alias/lifetime profiler with arbitrary object identity. General native ECMAScript, arbitrary dynamic shape changes, native eval/new Function, full escaping closure environments, automatic host partition, global GC and real standard benchmark AXS harness remain incomplete. Full-chain research implementation is a prototype. PR #3 remains open/unmerged.
