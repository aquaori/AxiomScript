# G18–G20 冻结综合评估（2026-11-30）

## 1. Checkpoint / methodology

Compiler and tests: `be566fee184d7f78c308ee36e01cb1023b73f668`. PR #3 / feat/verified-ir; no merge or release. The logs use the GitHub PR merge checkout `06ccae1d44093c6368c0793eb2141ac354f3f1b4`, not the branch SHA. G20 evaluation activates the current opt-in native features for both CIR and Graph. G4 and G9 manifests, seeds, input sets and primary selector are unchanged: CIR first, Graph only when CIR fails compile/link, never select by speed or retry a wrong output. All failed units remain in denominators. No JS interpreter/fallback, tracing GC or runtime reference counting is added by this work. The three corpora are separate frozen benchmark units, not a count of unique upstream projects or a representative population.

- G4/G9: [run 46394662431](https://github.com/aquaori/AxiomScript/actions/runs/46394662431), both matrix jobs passed, 99 and 72 units. 8 cold inputs + 7 hot outputs differential per linked backend, then 3 separate process clusters × 8 warmups + 12 timed calls. Ratio = V8 median ms / AXS median ms. ±5% equivalence; bootstrap is exploratory. G4 CPU AMD EPYC 7763 64-Core Processor; G9 CPU Intel(R) Xeon(R) 6975P-C; Node v22.23.5, V8 12.4.254.21-node.57, Ubuntu clang version 21.1.8 (6ubuntu1).
- Native shard: [run 46394662533](https://github.com/aquaori/AxiomScript/actions/runs/46394662533), both jobs passed; 24 authored + 3 pinned upstream drivers, 6 inputs; timings only for correct native units. Different driver/protocol; do not pool speedups across corpora.
- Same compiler and evaluator, before a test-only fixture correction: [run 46394616328](https://github.com/aquaori/AxiomScript/actions/runs/46394616328) also obtained 56/99 and 56/72; successful-case GM 1.554× and 1.456×, versus final 1.507× and 1.507×. Host variance is not a causal improvement.

## 2. Coverage and performance

P60/P80 = correctly validated, timed units with ratio >=0.60/0.80 over all frozen units.

| Corpus | Oracle ready | Strict correct | Faster/equivalent/slower | Median (timed) | GM (timed) | P60 | P80 |
|---|---:|---:|---:|---:|---:|---:|---:|
| G4 | 99/99 | 56/99 (56.6%) | 30/3/23 | 1.187× | 1.507× | 43/99 | 37/99 |
| G9 holdout | 72/72 | 56/72 (77.8%) | 36/2/18 | 1.368× | 1.507× | 45/72 | 41/72 |
| Native shard | 27/27 | 18/27 (66.7%) | — | — | 5.759× | 17/27 | 16/27 |

G4/G9 together: 112/171 correct (65.5%), 66/171 faster (38.6%), 5/171 equivalent, 41/171 slower, 59/171 compile-failed; 108/120 generated correct; 4/36 external-source correct; 0/15 Octane. All 171 V8 baselines ready. Native shard: 17/24 authored, 1/3 pinned upstream. Across three suites there are 130 correct benchmark units out of 198 executed units, not necessarily 198 independent or distinct programs. The 230+ independent-corpus target is not satisfied.

| Generated family | G4 correct | G4 GM | G9 correct | G9 GM |
|---|---:|---:|---:|---:|
| numeric | 6/6 | 0.766× | 6/6 | 0.872× |
| bitwise | 6/6 | 1.017× | 6/6 | 1.293× |
| record | 6/6 | 1.237× | 6/6 | 1.559× |
| alias | 6/6 | 1.927× | 6/6 | 1.894× |
| owned-array | 6/6 | 25.451× | 6/6 | 17.593× |
| closure | 6/6 | 0.305× | 6/6 | 0.370× |
| cross-generation | 6/6 | 4.274× | 6/6 | 2.692× |
| collection | 6/6 | 1.990× | 6/6 | 1.729× |
| exception | 0/6 | — | 0/6 | — |
| control | 6/6 | 0.520× | 6/6 | 0.616× |

| Native shard family | Correct | P60 | P80 | GM (timed) |
|---|---:|---:|---:|---:|
| math | 2/2 | 2/2 | 1/2 | 2.501× |
| graph | 2/2 | 2/2 | 2/2 | 2.143× |
| object | 4/4 | 4/4 | 4/4 | 9.072× |
| collections | 5/6 | 4/6 | 4/6 | 2.400× |
| string | 0/2 | 0/2 | 0/2 | — |
| binary | 3/4 | 3/4 | 3/4 | 42.572× |
| control | 1/4 | 1/4 | 1/4 | 12.899× |
| real-geometry | 1/2 | 1/2 | 1/2 | 3.153× |
| real-graph | 0/1 | 0/1 | 0/1 | — |

### Real source units that passed

| Unit | Backend | V8-relative throughput |
|---|---|---:|
| external-umbrella-5 | cir | 0.339× |
| external-d3-array-6 | cir | 0.423× |
| holdout-umbrella-0 | cir | 0.449× |
| holdout-umbrella-2 | cir | 0.365× |
| d3-polygon (native shard) | graph | 3.153× |

These are source-level driver results, not whole-library compatibility. The d3-polygon source is pinned and unchanged; direct native C hot-call performance is not host SDK performance. Its ratio also varied across repeated runners (4.227×, 4.167×, 3.153×). The other real successes are slower than V8.

## 3. Correctness and independent experiments

- `G18_SEMANTIC`: {"checks":139,"negative":30,"denseArrays":true,"jsInference":true,"closedSlice":true,"hoistedVar":true,"definiteInitialization":true,"checkedModuleResolution":true,"cir":true,"graph":true,"cli":true,"recursiveEffects":true,"scope":"statement CFG and may-effects, not a memory certificate"}.
- `G18_HTE`: {"checks":10,"rounds":4,"work":216,"scope":"MAY provenance: allocation sites not instances; field loads unknown; no strong heap updates, no escape/reclamation proof"}.
- `G18_HTE_E3`: {"programs":128,"executions":512,"instances":3924,"observedFacts":23024,"mutationDetected":512,"unknownTargets":64,"scope":"bounded concrete execution vs MAY summaries; no general soundness or reclamation proof; unknown matches conservatively"}.
- `G19_CLASS`: {"checks":75,"negative":5,"asanUbsan":true,"scope":"closed scalar-field class, exact receiver, no external refs or inheritance"}.
- `G20_FINITE_KEYS`: {"checks":91,"negative":7,"finiteUnionCases":3,"asanUbsan":true,"scope":"closed literal keys and immutable local finite scalar tagged unions; numeric IDs unobservable"}.
- `G20_NARROW_ARRAY`: {"checks":572,"types":7,"negative":12,"dataViewCases":7,"native":true,"wasm":true,"scope":"fixed nonescaping narrow arrays and alias-preserving integer DataView slices; binary64 physical slots with exact store conversion"}.
- `G20_VECTOR`: {"checks":258,"negative":11,"sortCases":4,"asanUbsan":true,"scope":"dense nonescaping numeric vectors with live-length iteration, ordered variadic push, pure scalar reducer and function-scope release"}.
- Existing npm run test:ir passed in the same semantic job. [Regular CI 46394662440](https://github.com/aquaori/AxiomScript/actions/runs/46394662440): native/WASM, Windows and Lean all passed. These do not establish a full language or end-to-end memory-safety proof.
- Historical broad matrix on compiler checkpoint 2182ae8: G3 46393514279, G4 46393514496, G5–G9 46393514358, G10 46393514503, G11 46393514292 and feasibility 46393514620 completed successfully. G12–G14 46393514498 native 127 checks, randomized Map 288 checks (ASan/UBSan), 12/12 dedicated native kernels correct and faster, proof, Linux/Windows SDK and both legacy frozen jobs passed; macOS job cancelled twice without completed execution. Latest duplicate historical matrices are separately tracked below. No assertion of full macOS validation.
- Pinned Aevia measurement (2182ae8, job 141761593279): touchesEraser native batch at 4096 / 65536 / 524288 points = 0.578× / 0.775× / 0.764× V8 throughput; large-input WASM resident 0.634×. Full geometry native traversal 0.297× (V8 0.775 ms, native 2.605 ms), scalar FFI 0.091×. Not G29 full Scene Engine SDK acceptance.

## 4. Rejected native-shard units

| ID | First compiler rejection (condensed) |
|---|---|
| map-object | /A/X/S/1/0/0/ /b/u/i/l/d///n/a/t/i/v/e/-/k/e/r/n/e/l/-/s/h/a/r/d/-/0/1///m/a/p/-/o/b/j/e/c/t///d/r/i/v/e/r/./t/s/:/1/:/4/5/:/ /n/a/t/i/v/e/ /c/o/l/l/e/c/t/i/o/n/ /r/e/q/u/i/r/e/s/ /n/u/m/e/r/i/c/ /k/e/y/s/ /o/r/ /o/p/t/-/i/n/ /f/i/n/i/t/e/ /s/t/r/i/n |
| utf16 | /A/X/S/1/0/0/ /b/u/i/l/d///n/a/t/i/v/e/-/k/e/r/n/e/l/-/s/h/a/r/d/-/0/1///u/t/f/1/6///d/r/i/v/e/r/./t/s/:/1/:/4/7/:/ /u/n/s/u/p/p/o/r/t/e/d/ /e/x/p/r/e/s/s/i/o/n/ /S/t/r/i/n/g/L/i/t/e/r/a/l/ |
| string-slice | /A/X/S/1/0/0/ /b/u/i/l/d///n/a/t/i/v/e/-/k/e/r/n/e/l/-/s/h/a/r/d/-/0/1///s/t/r/i/n/g/-/s/l/i/c/e///d/r/i/v/e/r/./t/s/:/1/:/4/7/:/ /u/n/s/u/p/p/o/r/t/e/d/ /e/x/p/r/e/s/s/i/o/n/ /S/t/r/i/n/g/L/i/t/e/r/a/l/ |
| closure-escape | /A/X/S/1/0/0/ /b/u/i/l/d///n/a/t/i/v/e/-/k/e/r/n/e/l/-/s/h/a/r/d/-/0/1///c/l/o/s/u/r/e/-/e/s/c/a/p/e///d/r/i/v/e/r/./t/s/:/1/:/5/1/:/ /u/n/s/u/p/p/o/r/t/e/d/ /e/x/p/r/e/s/s/i/o/n/ /A/r/r/o/w/F/u/n/c/t/i/o/n/ |
| generator | /A/X/S/1/0/0/ /b/u/i/l/d///n/a/t/i/v/e/-/k/e/r/n/e/l/-/s/h/a/r/d/-/0/1///g/e/n/e/r/a/t/o/r///d/r/i/v/e/r/./t/s/:/1/:/1/:/ /o/n/l/y/ /p/l/a/i/n/ /s/y/n/c/h/r/o/n/o/u/s/ /f/u/n/c/t/i/o/n/s/ /a/r/e/ /s/u/p/p/o/r/t/e/d/ |
| exception-finally | /A/X/S/1/0/0/ /b/u/i/l/d///n/a/t/i/v/e/-/k/e/r/n/e/l/-/s/h/a/r/d/-/0/1///e/x/c/e/p/t/i/o/n/-/f/i/n/a/l/l/y///d/r/i/v/e/r/./t/s/:/1/:/4/7/:/ /u/n/s/u/p/p/o/r/t/e/d/ /s/t/a/t/e/m/e/n/t/ /T/r/y/S/t/a/t/e/m/e/n/t/ |
| json-roundtrip | /A/X/S/1/0/0/ /b/u/i/l/d///n/a/t/i/v/e/-/k/e/r/n/e/l/-/s/h/a/r/d/-/0/1///j/s/o/n/-/r/o/u/n/d/t/r/i/p///d/r/i/v/e/r/./t/s/:/1/:/4/7/:/ /u/n/s/u/p/p/o/r/t/e/d/ /e/x/p/r/e/s/s/i/o/n/ /C/a/l/l/E/x/p/r/e/s/s/i/o/n/ |
| robust-predicates | /A/X/S/1/0/0/ /b/u/i/l/d///n/a/t/i/v/e/-/k/e/r/n/e/l/-/s/h/a/r/d/-/0/1///r/o/b/u/s/t/-/p/r/e/d/i/c/a/t/e/s///u/p/s/t/r/e/a/m///e/s/m///o/r/i/e/n/t/2/d/./j/s/:/3/:/7/:/ /t/o/p/-/l/e/v/e/l/ /c/o/n/s/t/a/n/t/s/ /r/e/q/u/i/r/e/ /i/m/m/u/t/a/b/l/e/ /n/u/m |
| d3-quadtree | /A/X/S/1/0/0/ /b/u/i/l/d///n/a/t/i/v/e/-/k/e/r/n/e/l/-/s/h/a/r/d/-/0/1///d/3/-/q/u/a/d/t/r/e/e///u/p/s/t/r/e/a/m///s/r/c///q/u/a/d/t/r/e/e/./j/s/:/3/5/:/1/:/ /o/n/l/y/ /p/l/a/i/n/ /s/y/n/c/h/r/o/n/o/u/s/ /f/u/n/c/t/i/o/n/s/,/ /l/i/t/e/r/a/l/ /c/o/n/s |

G4/G9: 12/12 generated exception units rejected. External rejection families include generic/async and class/prototype declarations, nonliteral module initialization, Date, callbacks/iterators, unsupported throw, implicit-any and collection semantics. Full Octane unsupported. The ratio results expose closure-heavy (~0.3–0.4×), control-heavy (~0.5–0.6×), and simple numeric (<1×) weaknesses. Owned arrays have high ratios but limited workloads, not general acceleration.

## 5. Workflow snapshot

| AXS G18 shared semantic foundation | [46394662533](https://github.com/aquaori/AxiomScript/actions/runs/46394662533) | success |
| AXS G11 automatic hybrid partition study | [46394662505](https://github.com/aquaori/AxiomScript/actions/runs/46394662505) | success |
| AXS G5-G9 compiler research | [46394662619](https://github.com/aquaori/AxiomScript/actions/runs/46394662619) | in_progress (not accepted yet) |
| AXS standalone feasibility study | [46394662574](https://github.com/aquaori/AxiomScript/actions/runs/46394662574) | success |
| AXS research CI | [46394662440](https://github.com/aquaori/AxiomScript/actions/runs/46394662440) | success |
| AXS G3 generalization study | [46394662676](https://github.com/aquaori/AxiomScript/actions/runs/46394662676) | success |
| AXS G20 current native frozen evaluation | [46394662431](https://github.com/aquaori/AxiomScript/actions/runs/46394662431) | success |
| AXS G4 joint generalization and performance | [46394662491](https://github.com/aquaori/AxiomScript/actions/runs/46394662491) | success |
| AXS G12-G14 native kernel research | [46394662583](https://github.com/aquaori/AxiomScript/actions/runs/46394662583) | cancelled |
| AXS G10 runtime feedback study | [46394662496](https://github.com/aquaori/AxiomScript/actions/runs/46394662496) | success |

## 6. Decisions and remaining boundaries

- Fixed runtime source/declaration resolution: actual relative JS/MJS/CJS bodies checked for executable imports, declaration-file relative imports retain TS declaration resolution. Type-only declaration barrel test and executable implicit-any negative test added. The initial regression test accidentally used a type alias on the scalar ABI parameter and correctly failed; test-only correction preserved the scalar ABI and passed.
- G20 runner initially experimented with validation-based backend selection. Both preliminary matrices had zero selector deviations in actual rows. The current runner restores the manifest's original primary rule; final evaluation above uses that rule.
- Inference uses virtual JSDoc from typed direct calls and repeats strict checking; only narrowly scoped diagnostics in non-emitted imported bodies are excluded. No general inference of untyped exported ABI. Dense arrays <=31, no dynamic resize/escaping; dynamic invalid index fails explicitly rather than general undefined semantics. Numeric sort pure a-b/b-a, NaN domain explicitly rejected. Integer DataView uses binary64 physical slots. Math.hypot maps to C hypot, implementation-approximated result not universally bit-identical.
- HTE may provenance and independent finite E3 experiment are evidence only, no general PRF-II/RBS or reclamation proof. No G15/QuickJS work, no Aevia-specific lowering. Next priorities: safe module initialization/constants and global state model; general strings and exception/effect semantics; closure/control performance; reference collections, richer JS/TS inference and independent memory proof replay. G18–G29 remains incomplete.

Raw JSON reports and detailed rows are retained as workflow artifacts in the linked runs. No local workstation execution is claimed.
