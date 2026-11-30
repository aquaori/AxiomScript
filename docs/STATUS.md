# Research status

Bounded research compiler. No claim of complete TypeScript compatibility or end-to-end formal correctness.

## Acceptance

- [CI 46336928141](https://github.com/aquaori/AxiomScript/actions/runs/46336928141), commit 2d7e233: Linux Native/WASM, Windows and Lean passed. Bounded owned-array stack storage, certified integer induction and direct indexing, first-write initialization elimination, and abstract integer/fill theorems. [Feasibility 46336807588](https://github.com/aquaori/AxiomScript/actions/runs/46336807588): all 13 execution configurations and 2x2x2 ablation passed. Intel 6975P-C: original AXS 2.713 ms, full 0.524 ms, manually optimized C stack 0.532 ms. G1 representative benchmark passes; general coverage remains open.

- [CI 46330461245](https://github.com/aquaori/AxiomScript/actions/runs/46330461245), commit 945edd7: final code checkpoint, all three jobs passed. New guard-count test verified one dominating check and six invalid-input rejections. Same-scene Aevia comparison (Intel runner): V8 1.644 ms, scalar Native FFI 15.291 ms, Native traversal 4.124 ms, exact 312 intervals. Full native module compilation and application speedup remain open.

- [CI 46330095743](https://github.com/aquaori/AxiomScript/actions/runs/46330095743), commit 412521e: Native/WASM, Windows and Lean passed with dominating record guard reuse and transitive failure analysis. Aevia traversal output exact; 524288-point Native batch 48.776 ms versus V8 37.077 ms on this runner. Not yet faster than V8.

- [CI 46329806261](https://github.com/aquaori/AxiomScript/actions/runs/46329806261), commit 71bf757: Linux native/WASM, Windows and Lean passed. Direct unchanged Aevia selected traversal and its distance helper compiled and matched original JS. The interval workload still executes outer TS.
- Packed numeric record arrays, shared-buffer batch ABI, scalar-record snapshots, arrow functions, module constants, inferred returns and selected entry compilation: differential and rejection tests passed.
- Parameter-sensitive effects: direct/transitive/aliased receivers, one widened receiver instead of two, four differential cases.
- Checked native failure: nested cleanup, host RangeError, partial batch outputs, repeated failures and ASan/LSan regression passed.
- Agent candidate lock and independent offline replay: loopback HTTP fixture, verifier feedback, changed-source and tampering rejections passed. No external LLM evaluation.
- Lean executable finite-world cut checker and packed-record element/byte bounds passed.

- [CI 46326184172](https://github.com/aquaori/AxiomScript/actions/runs/46326184172), commit bd85571: Linux native/WASM, Windows and Lean all passed.
- Dynamic finite heap-edge domains: 36 differential cases.
- Runtime-owned Float64Array: 40 differential cases; explicit native allocation/free and bounded WASM capacity.
- Transitive effects and structured reference helpers: 10 differential cases.
- Nullable finite aliases and heap edges: 10 differential cases.
- Unique scalar-record replacement: six differential cases, one allocation across 100 iterations; escaping identity remains rejected.
- Nested break/continue: 16 differential cases with release accounting.
- PAC contextual query index, hotness-aware JRRS budget selection and bounded Agent verifier feedback covered by full regression.
- New formal may-edge and tag-dispatch lemmas passed Lean.
- Scalar early return through nested loops: 10 differential cases, full CI passed.

## G2 experimental graph backend checkpoint

- [Final CI 46340548234](https://github.com/aquaori/AxiomScript/actions/runs/46340548234): 129 Linux graph differential cases, 24 injected allocation failures, sanitizer checks, stale-null alias check, forged layout rejection; original Windows native regression and Lean abstract theorems also passed.
- [Intel benchmark](https://github.com/aquaori/AxiomScript/actions/runs/46340400940) and [AMD benchmark](https://github.com/aquaori/AxiomScript/actions/runs/46340548250): three graph workloads, all comparator groups successful and all sample checksums matched. AXS median faster than V8/Bun AOT/scriptc for these six measured combinations.
- A separate experimental HIR-to-C graph backend now supports runtime instance counts, fixed multi-shape reference graphs, stable handles, conservative iteration-region rollback and reference-sensitive AoS/SoA selection with unobserved-field removal.
- The open items in the table below refer to the primary Rust CIR pipeline unless otherwise specified. Graph backend integration into CIR, cross-function reference ABI, external escape, dynamic properties/arrays, WASM/addon graph targets, complete source/target refinement, and unmodified Aevia module execution remain open. The Aevia dirty-rectangle test is an algorithm adaptation checked against the pinned original queue with renderer/scheduler mocks. It does not demonstrate an end-to-end application speedup.

## Remaining research gates

| Area | Implemented | Open |
|---|---|---|
| P0 / PRF | shared continuation, finite alias domains including null, conservative mutable heap edges, stable-topology loop invariants, unique record reuse, break/continue | arbitrary dynamically growing heap, escaping per-iteration identity, precise predicate edge/root correlation, general CFG/SSA and proof of abstraction |
| P1 | fixed arrays, borrowed buffers, runtime-sized owned Float64Array, relative modules, structured internal reference helpers, parameter-sensitive effects, opt-in record snapshots, checked native error propagation | arbitrary owned collections, identity-preserving reference ABI, field-sensitive nested alias effects, try/catch/finally, unrestricted reference returns |
| JRRS | bounded release/layout search, region reuse, identity-erasure optimization, static hotness-aware frame budget, owned-array capacity inference and frame reuse | calibrated cost models, general dynamic regions, SIMD/SoA transformations, scalable solver |
| PAC | exact graph witness reuse/repair, persisted query-to-witness index, content-bound candidate locks and shared HIR snapshots | full dependency-aware incremental compiler, proof amortization scaling measurements |
| Formal | graph, heap transition, region, loop, index, executable finite/world-indexed cut checker, packed bounds, integer loop/fill independence and conservative reachability lemmas | executable TS semantics and refinement proofs for actual lowering/checker/LLVM |
| Agent | verified candidate search, joint deterministic baseline, bounded diagnostic feedback, loopback HTTP integration and offline verified replay | real external provider evaluation, generalized rewrite learning |
| Toolchain | native/WASM/addon, ABI manifests and checked WASM handles | packaging, Windows addon, Electron validation, IDE/debugging |
| Evaluation | Aevia distance and unchanged selected traversal benchmark, standalone native C/Rust/V8/Bun/AS/scriptc comparisons, factorial ablation, independent differential tests | full Aevia module compilation and speedup, representative corpus, allocation/GC/RSS and compile scaling |

## G3 generalization checkpoint

- Fixed exploratory corpus: 21 external source files, 48 deterministic generated programs, 12 adversarial programs. Source Git blob hashes verified. Baseline [46342978124](https://github.com/aquaori/AxiomScript/actions/runs/46342978124); improved [46343710903](https://github.com/aquaori/AxiomScript/actions/runs/46343710903): 6/24 external TS module/entry attempts accepted (4 executed and validated); 7/12 adversarial and 36/36 type-valid generated programs validated. Twelve generated cases have TS diagnostics. Direct JS/SunSpider acceptance is zero; four external TS files still have dependency/type diagnostics. Not a blind holdout or population estimate.
- [CI 46344124007](https://github.com/aquaori/AxiomScript/actions/runs/46344124007), f522f45: 383 G3 differential cases passed; bounded-age ring allocation, proven extent-check elimination, definite assignment, exact JS numeric operations, weighted layout selection and restricted internal reference-helper inlining. The graph path remains experimental and separate from Rust CIR.
- [Performance 46343841662](https://github.com/aquaori/AxiomScript/actions/runs/46343841662) and [46344123979](https://github.com/aquaori/AxiomScript/actions/runs/46344123979): rolling lifetimes benefit from constant region storage, but two unchanged PixiJS function workloads remain substantially slower than the comparison engines. Full results in DEVLOG-008.
- Pending checkpoint e951f12: integer range specialization, scalar call-site inlining and fixed-root-prefix reuse are implemented but not accepted. Actions [46344695696](https://github.com/aquaori/AxiomScript/actions/runs/46344695696) failed before recorded steps even after retry; logs unavailable. No claim of correctness or speedup for this checkpoint.
- Still open: true frozen holdout, dependency-complete source modules and standard suites, long mixed workloads, primary CIR integration, general reference ABI/escape, dynamic collections, graph WASM/addon and end-to-end refinement.

## G3 prospective checkpoint (unaccepted)

- 94f9e55 adds exact binary64 low-bit conversion with legacy toggle, and <=4096-byte stack backing for certified bounded rings with heap fallback. 786432 local conversion inputs and 168 native HIR-to-C oracle results passed; these are not a full source/CIR regression.
- 2a61b26 freezes 28 external files and 32 generated programs after compiler checkpoint 94f9e55. Local TS 5.8.3 strict diagnostics: zero; 320 V8 oracle inputs and 12 stress oracles executed. No AXS holdout outcome yet. The sampling is prospective, not independently blinded; JetStream files are compatibility probes only.
- 5628908 adds the holdout runner, memory stress, setup-failure denominator and strict output checks. Actions [46346729652](https://github.com/aquaori/AxiomScript/actions/runs/46346729652), [46346729756](https://github.com/aquaori/AxiomScript/actions/runs/46346729756), [46346729558](https://github.com/aquaori/AxiomScript/actions/runs/46346729558) failed before recorded steps. Last full accepted code remains f522f45. See DEVLOG-009; graph backend remains separate from primary CIR.

## G3 accepted follow-up and next checkpoint

- Public repository Actions restored. [Frozen baseline 46349164626](https://github.com/aquaori/AxiomScript/actions/runs/46349164626): 16/32 legal generated programs validated; 0/28 external files accepted (10 TS diagnostic cases). The manifest SHA typo was corrected without changing compiler or corpus; later runs are observed-corpus retests.
- [CI 46349829567](https://github.com/aquaori/AxiomScript/actions/runs/46349829567), a7965a4, all jobs successful; 600900 math checks, 525102 G3 checks. [G3 46349829519](https://github.com/aquaori/AxiomScript/actions/runs/46349829519) and [feasibility 46349829537](https://github.com/aquaori/AxiomScript/actions/runs/46349829537) passed. CIR exact remainder adds four owned-array programs: retest 20/32. No external coverage gain.
- Old-root reads/scalar writes can coexist with young-region rollback when no reference escape is possible. [Same-runner ablation 46349648518](https://github.com/aquaori/AxiomScript/actions/runs/46349648518): nested-lifetime million iterations graph 81.903 -> 19.789 ms wall, 103328 -> 1852 KiB RSS, 64 MiB AS failure -> success. This is not a general workload speedup.
- 0c907bf exact unchanged array-length alias certificates: [CI 46350178311](https://github.com/aquaori/AxiomScript/actions/runs/46350178311), [G3 46350178339](https://github.com/aquaori/AxiomScript/actions/runs/46350178339), [feasibility 46350178370](https://github.com/aquaori/AxiomScript/actions/runs/46350178370) first regression failed to recognize slot copies (Linux IR assertion; Windows/Lean passed). 58c3eea uses a must-equality flow analysis with branch intersection and loop fixed point. Latest [CI 46350558459](https://github.com/aquaori/AxiomScript/actions/runs/46350558459), [G3 46350558482](https://github.com/aquaori/AxiomScript/actions/runs/46350558482), [feasibility 46350558492](https://github.com/aquaori/AxiomScript/actions/runs/46350558492) pending. Last fully accepted code a7965a4. See DEVLOG-010 for corrections, measurements and boundaries.

## G3 accepted follow-up: closed generations and scalar closures

- 58c3eea full CI, G3 and feasibility accepted; 45 length alias differential cases. [G3 46350558482](https://github.com/aquaori/AxiomScript/actions/runs/46350558482).
- c6a3a6f: bounded two-generation graph regions, all three workflows accepted. [G3 46351826865](https://github.com/aquaori/AxiomScript/actions/runs/46351826865): million mixed-shape 18.436 -> 7.630 ms and 25372 -> 1912 KiB RSS (same runner); 216 added sanitizer differential checks. Four escape/control-flow counterexamples retain old path.
- 0c19aa6: nonescaping local scalar arrow lambda lifting, [CI 46352004556](https://github.com/aquaori/AxiomScript/actions/runs/46352004556), [G3 46352004490](https://github.com/aquaori/AxiomScript/actions/runs/46352004490), [feasibility 46352004506](https://github.com/aquaori/AxiomScript/actions/runs/46352004506) all passed. Retest 24/32 generated cases, CIR 12 and graph 20; external acceptance remains 0/28. G3_TEST 525363.
- 0b4d4c9: abstract closed-generation Lean theorem passed; [CI 46352146400](https://github.com/aquaori/AxiomScript/actions/runs/46352146400) and [G3 46352146397](https://github.com/aquaori/AxiomScript/actions/runs/46352146397) passed; owned-array same-runner ablation 125.931 -> 40.846 ms, 48.072 ms with only zero elision disabled. Feasibility 46352146404 pending at writing.
- 1ecf7be: fixed allocation batches per shape, 2k slots per shape, tests added; [CI 46352415549](https://github.com/aquaori/AxiomScript/actions/runs/46352415549), [G3 46352415575](https://github.com/aquaori/AxiomScript/actions/runs/46352415575), [feasibility 46352415588](https://github.com/aquaori/AxiomScript/actions/runs/46352415588) pending at writing. Last full accepted 0c19aa6. See DEVLOG-011.

## Fixed-batch accepted and provenance frontier

- 1ecf7be all three workflows passed: [CI](https://github.com/aquaori/AxiomScript/actions/runs/46352415549), [G3](https://github.com/aquaori/AxiomScript/actions/runs/46352415575), [feasibility](https://github.com/aquaori/AxiomScript/actions/runs/46352415588). G3_TEST 525435.
- 90e4975 dedicated [warmed batch performance](https://github.com/aquaori/AxiomScript/actions/runs/46353179897) passed: AXS vs V8 4.93x same-shape / 4.53x interleaved. Same-shape reuse slows execution vs disabled by 30.2% while RSS falls 77.1%; interleaved improves 13.62x and RSS falls 88.8%. See DEVLOG-012.
- 1a756b7 old/young provenance rollback and 120 planned sanitizer differential checks; CI 46353390001, G3 46353389888, feasibility 46353389908 pending verification.
- 8994d31 hand-written C fixed region baselines and two provenance hot ablations added, pending results.

## Safety and semantic boundary

Finite reference domains are overapproximations; runtime tags retain identity. The cut checker verifies conservative graph safety, not correctness of source-to-tag lowering. Objects escaping a loop with newly allocated identity are rejected except for identity-erased scalar records. The owned Float64Array implementation supports lengths after truncation from 0 to 4096 (NaN maps to zero); unsupported lengths propagate explicit errors in checked native entries, which clean up live allocations; Node wrappers throw RangeError. Legacy raw native entries and WASM trap. General exception handling remains unsupported. This is an experimental bounded contract, not a general-purpose addon API. WASM reserves 32768 logical bytes per owned site; native may select bounded reusable frame storage from all constant/slot/select definitions or the 4096-element contract, otherwise heap. Canonical forward/reverse loops can use i32 induction and proven direct accesses; a linear first full overwrite can eliminate initialization. Other loops retain original checks and zero fill. The recognizer is part of the trusted compiler; Lean proves abstract arithmetic/fill obligations, not its implementation.  the reported frame budget does not include all stack overhead. Native raw callers must obey allocation extent contracts. Host buffers cannot escape. Opt-in record ABI uses snapshots; it excludes identity, mutation, accessors and proxies. Raw packed array callers must honor shape and lifetime contracts. No general GC is emitted.

The frontend, lowering, verifier, symbolic audit, memory planner/checker, backend, linker and host interface remain trusted. Lean theorems establish abstract obligations and are not an end-to-end refinement proof. Executable Lean checker soundness is not a refinement proof of the Rust checker. Completion percentages are subjective and not acceptance tests. P0/P1 remain incomplete. See [DEVLOG.md](DEVLOG.md) for cross-session history and acceptance checkpoints.

## G18–G20 continuation checkpoint (2026-11-30)

- Current roadmap: [integrated G18–G29/R2 plan](AXS-G18-G29-Integrated-Plan.html). Strict native, no tracing GC/runtime RC, no Aevia specialization. G15/QuickJS extension remains paused.
- Baseline 75940d4: [G18 46383182453](https://github.com/aquaori/AxiomScript/actions/runs/46383182453), calibrated shard 14/27 strictCorrect, 0/3 real. G18 HTE is allocation-site MAY provenance only, not a lifetime certificate.
- ea50df6: [G18 46384957150](https://github.com/aquaori/AxiomScript/actions/runs/46384957150), [CI 46384957276](https://github.com/aquaori/AxiomScript/actions/runs/46384957276) passed. Dense local numeric vector for-of, ordered variadic statement push, discarded pop/reduce, reducer cycle rejection, opt-in --native-vectors on CLI/Graph SDK.
- 1b5f437: [G18 46385149350](https://github.com/aquaori/AxiomScript/actions/runs/46385149350) both jobs passed: narrow arrays/integer DataView 572 checks (12 negatives), vector 187 checks (4 negatives, ASan/UBSan). Fixed nonescaping DataView slices share backing identity; byte cells are binary64 storage, not byte-packed optimization. Latest shard 15/27 strictCorrect, P60 14/27, P80 13/27, real 0/3. Unchanged frozen corpus; timings cover only successful units. Latest general CI 46385149509 and other studies not yet confirmed complete.
- Next: checked JS source module/type resolution, finite discriminated unions, strings/dynamic collections and independent HTE checks. G18–G29 remain incomplete; no claim of general TS coverage or Aevia end-to-end performance. See DEVLOG for exact failures and fixes.

## G20 comprehensive evaluation checkpoint (2026-11-30)

- Tested compiler: `be566fee184d7f78c308ee36e01cb1023b73f668`. [G18](https://github.com/aquaori/AxiomScript/actions/runs/46394662533), [regular CI](https://github.com/aquaori/AxiomScript/actions/runs/46394662440), and [G20 frozen G4/G9](https://github.com/aquaori/AxiomScript/actions/runs/46394662431) passed. Full report: [G20-Evaluation-2026-11-30.md](G20-Evaluation-2026-11-30.md).
- Current G4 56/99 correct, G9 56/72 correct, native shard 18/27 correct (17/24 authored, 1/3 real). G4/G9 external 4/36; Octane 0/15. Successful-case geomeans 1.507×, 1.507×, 5.759× V8 respectively; denominators and protocols differ. Full frozen-set win counts 30/99 and 36/72. No claim of general language coverage or G29 acceptance.
- New strict features: checked runtime JS modules, direct-call inference and closed slice, definite-init and mutability, finite tagged unions, numeric vector sort, fixed dense nested reference arrays. HTE E3 bounded concrete counterexample experiment is not a general proof. CLI/SDK exposure for inferJS and denseArrays incomplete. Next target is safe global/module initialization, strings/exceptions, closure/control speed and memory proof research. No GC/RC, no Aevia specialization; G15/QuickJS paused. macOS not accepted (runner cancelled). See evaluation and DEVLOG for evidence and remaining limits.

## G21 performance milestone (2026-11-30)

- Tested compiler `ea7713ebf2272805b3347aacd0e992d8ffeec0f0`: all five named acceptance runs passed. [Full report](G21-Scene-Performance-2026-11-30.md), [milestone contract](Scene-Driven-Development.md).
- Matched 84 previously CIR-validated cases, 84/84 correct, 72/72 specialized robust faster, GM 1.452→2.395× V8, 556940 exact native/WASM comparisons. Conservative proof-backed default; closure GM still 0.454×.
- Frozen G4 56/99 (P60/P80 50/50, GM 2.283×), G9 56/72 (50/47, 2.085×), native shard 18/27 (17/17, 5.315×). External 4/36; shard real 1/3; no real-source 50% milestone.
- Aevia 8e2f00b, 17 production modules, 312 callables, 70 probes, 9 linked, 6 separately differential validated (12512 cases), original V8 87/87. Whole Scene restoration and throughput not measured. Generic project aliases/initialization support opt-in. Next: aggregate/tuple ABI, persistent object state and other measured blockers. No general lifetime proof; no G29 acceptance.

## G22 aggregate and persistent-state checkpoint (2026-11-30)

- [Detailed report](G22-Scene-Aggregate-State-2026-11-30.md). Verified compiler 1874280: [G18](https://github.com/aquaori/AxiomScript/actions/runs/46411999794) and [Scene](https://github.com/aquaori/AxiomScript/actions/runs/46412000167) passed. 16 original callables, 32087/32087 exact single-function cases; five batch groups validated. Packed resident 14.05–27.85× V8; packing-inclusive 0.49–3.66× (3/5 faster); no claim of whole-engine acceleration. Original DirtyRegionSet four methods, 12288/12288 state assertions, whole tested class ratio 0.224× V8; independent persistent fixture 3080 checks. Frozen census 9→19/70 links, 312 total callables. No 50% restoration or independent real-source coverage milestone. Prior G20 frozen coverage 56/99 and 56/72; native shard 18/27. Latest follow-up 3044f98 exact shape/splice and repair test fixture changes, CI not all confirmed at report time. Next inspect actual CI, extend persistent heterogeneous collections and measure stateful boundary fusion. No GC/RC, interpreter, Aevia specialization, main merge or release.

## G22 matched aggregate ABI performance milestone (2026-11-30)

- [Report](G22-ABI-Performance-2026-11-30.md). User's ONLY stop gates: Scene restoration+performance 50/70/90/100%, reliable real-source semantics 50/70/90%, or same-scope module/data structure/TS capability throughput increase >=0.3× V8. No additional gates. [Intel paired run](https://github.com/aquaori/AxiomScript/actions/runs/46414976936) and [AMD paired run](https://github.com/aquaori/AxiomScript/actions/runs/46415326816) passed; same original five resident aggregate batch inputs and outputs, LTO off/on, GM 21.034→29.565 (+8.531×) and 23.667→33.806 (+10.139×), respectively. All five deltas exceed 0.3× on both CPUs; 71/75 and 75/75 timing round wins; 1,271,455 and 1,296,031 differential assertions across measured scopes. This fulfills the localized performance gate only; pack-inclusive GM +0.024/+0.036, ordinary facade and full DirtyRegionSet still below gate. No claim of full Scene throughput/restoration. G18 at 4bff3a7 and c99e7ff both green; 894 aggregate/6955 persistent checks at latter. CLI opt-in and scratch candidates c784080 latest, follow-up runs must be checked. Keep prior frozen denominators, no main merge/release. Continue persistent state and full logical performance after this authorized gate.

### Third independent runner and CLI acceptance

[AMD EPYC 7763 run 46415569867](https://github.com/aquaori/AxiomScript/actions/runs/46415569867), code a08a7d0, passed 1,296,031 checks, five resident batch groups all 15/15 wins. Resident GM 22.854→36.897 (+14.044× V8); individual deltas +23.570, +17.232, +11.833, +3.814, +19.905. [G18 46415569532](https://github.com/aquaori/AxiomScript/actions/runs/46415569532) semantic and corpus passed, including actual CLI flag/manifest/negative option tests (898 aggregate, 6955 persistent checks). Latest scratch experiment c784080: [G18](https://github.com/aquaori/AxiomScript/actions/runs/46415744098), [paired benchmark](https://github.com/aquaori/AxiomScript/actions/runs/46415743820), [regular CI](https://github.com/aquaori/AxiomScript/actions/runs/46415743774), [frozen](https://github.com/aquaori/AxiomScript/actions/runs/46415743843), [Scene](https://github.com/aquaori/AxiomScript/actions/runs/46415744094) not all completed at this checkpoint. The validated LTO milestone is independent of this opt-in follow-up.

## G22 weak-path performance milestone (2026-11-30)

- [Detailed evidence and reproducible options](G22-Weak-Path-Performance-2026-11-30.md). The revised +100% gate is met by **three** independently measured below-V8 capabilities, all qualifying on native implementations: 12 closure recurrence cases 2.081–2.644x prior; original cellsForBounds dynamic array output 3.873–3.945x prior; original touchesEraser checked record-array input 2.482–2.740x prior on frozen cases, 2.329–2.666x on long paths. Compare strongest previous applicable ABI; no batch-resident substitution. Do not count matrix, DirtyRegionSet or bitwise as additional wins. Full Scene restoration and real-source coverage gates not met. Prior complete regression set f44e37c green, 5ab757e G18 passed, latest 32a9338 follow-up runs not all completed at documentation. Continue weakest stateful/record-input full logical workloads and real-source coverage. No main merge/release.
