# G21 Scene-driven development and exact remainder performance milestone (2026-11-30)

Tested compiler: `ea7713ebf2272805b3347aacd0e992d8ffeec0f0` on feat/verified-ir, PR #3. This checkpoint satisfies the user's major V8 performance progress stopping condition, not the 50% Scene restoration or real-source coverage conditions. The existing G18–G29/R2 plan remains active. No merge to main or release.

## Reproducible acceptance

| Run | Result | Evidence |
|---|---|---|
| [G21 exact and performance 46405478994](https://github.com/aquaori/AxiomScript/actions/runs/46405478994) | pass | 556940 exact comparisons; 84/84 matched cases correct |
| [G18 semantic and corpus 46405479020](https://github.com/aquaori/AxiomScript/actions/runs/46405479020) | pass | 156 checks, 37 negative; native shard 18/27 |
| [G20 frozen 46405479037](https://github.com/aquaori/AxiomScript/actions/runs/46405479037) | pass | G4 56/99; G9 56/72 |
| [Scene audit 46405479007](https://github.com/aquaori/AxiomScript/actions/runs/46405479007) | pass | 9 linked entry probes, 6 differential kernels, original oracle 87/87 |
| [Regular CI 46405479206](https://github.com/aquaori/AxiomScript/actions/runs/46405479206) | pass | native/WASM, Windows native, Lean |

The above named acceptance runs all completed successfully on the tested compiler. Other automatic historical/duplicate workflow runs are not included in this assertion. Local terminal was unavailable; execution and logs came from GitHub Actions.

## Exact remainder optimization

- First guarded signed-int32 constant-divisor specialization improved some closures but regressed numeric performance. Do not enable broadly on this evidence.
- Second stage derived finite integer and absolute magnitude facts, including loop recurrences and small-range exact subtraction. [46404388685](https://github.com/aquaori/AxiomScript/actions/runs/46404388685): 334056 comparisons; 36 correct matched cases; numeric 0.909→0.813×, closure 0.337→0.400×, control 0.582→0.922×. Numeric regression disqualified default promotion.
- Third stage derived nonnegative facts across verified CIR definitions/slots by fixed point, including all initialization and writes. [46404884282](https://github.com/aquaori/AxiomScript/actions/runs/46404884282): 334164 exact comparisons; 36/36 robust faster, 24/36 at least V8. Numeric 0.803→1.334×, closure 0.310→0.454×, control 0.535→1.316×, combined 0.511→0.927× (+81.6%).
- Final conservative default (ea7713e): use proof-backed nonnegative specialization only. Integral bounded input may use unsigned constant-divisor remainder, with ordered range guard; when magnitude is strictly below twice the positive divisor, one exact subtraction suffices (Sterbenz exactness in the subtraction region). NaN, signed zero and nonfinite/out-of-range cases retain their appropriate original numeric semantics; unproven cases use the original IEEE helper. No fast-math, no interpreter/GC/RC or JS execution fallback. Broader guarded experiment remains API opt-in. These are trusted compiler analyses on verified CIR with differential evidence, not an end-to-end mechanized proof of TS semantics.

### Final matched ablation, default versus disabled

Same machine (AMD EPYC 7763, Node v22.23.5), same frozen sources, inputs, selected CIR and memory plan; G4/G9 each 42 cases (seven previously CIR-validated families, six cases/family). Repeated process-cluster measurements, rotating engine order, exploratory bootstrap. Ratios are V8 time / AXS time; geometric mean, not total workload throughput.

| Family | Cases | Before ×V8 | After ×V8 | Improvement | Robust faster |
|---|---:|---:|---:|---:|---:|
| numeric | 12 | 0.808 | 1.347 | 66.6% | 12 |
| closure | 12 | 0.309 | 0.454 | 46.7% | 12 |
| control | 12 | 0.542 | 1.332 | 145.7% | 12 |
| record | 12 | 1.116 | 1.116 | -0.01% | 0 |
| alias | 12 | 1.889 | 3.904 | 106.7% | 12 |
| owned-array | 12 | 20.425 | 26.905 | 31.7% | 12 |
| collection | 12 | 2.335 | 4.738 | 102.9% | 12 |
| all | 84 | 1.452 | 2.395 | 64.9% | 72 |

All 84 correct. All 72 specialized cases improved (1.193–3.229× over disabled); 12 nonspecialized record cases stayed within 0.11% measurement variation. 66/84 at least V8. G4 1.499→2.459×; G9 1.407→2.333×. Exact checks: 556940 across 8 divisors, 12311 inputs, five native/WASM configurations, including fractional values, NaN, infinities, signed zero and loop recurrences; zero WASM imports; identical CIR. This is not 84 arbitrary programs, and closure throughput remains below V8.

### Complete frozen regression (unchanged denominators)

| Corpus | Correct | P60 | P80 | Timed GM ×V8 | Faster |
|---|---:|---:|---:|---:|---:|
| G4 | 56/99 | 50/99 | 50/99 | 2.283 | 44/99 |
| G9 | 56/72 | 50/72 | 47/72 | 2.085 | 39/72 |
| Native shard | 18/27 | 17/27 | 17/27 | 5.315 | not reported here |

Previous G20 checkpoint G4/G9 GM 1.507/1.507, P60 43/45 and P80 37/41. Cross-run runner/timing differences prevent attribution from those ratios alone; the matched ablation provides causal evidence. G4/G9 total correct 112/171 (generated 108/120, external 4/36, Octane 0/15). Native shard real 1/3 and authored 17/24. Four successful external ratios: 0.931, 0.819, 1.016, 1.152. No claim of 50% real-source coverage. G18 semantic 156 checks (37 negatives), HTE 10 + E3 unchanged; no new general lifetime theorem.

## Actual Aevia project audit

Pinned upstream Aevia 8e2f00bab647c07805552da520f13e227a0a7707. Manifest hashes all 17 production Scene files and 13 spec files. 312 primary callable units, 70 top-level entry probes, 242 unprobed. Initial compile/link 4/70; current 9/70. Census validated field remains 0 (compile/link only). Separately six preselected internal functions on original project source/types pass 12512/12512 exact input cases: distanceToSegmentSquared, touchesEraser, three grapheme predicates and DirtyRegionSet.intersects. Native tests do not execute the original 87 test cases end-to-end. Original V8 oracle 87/87 across 13 files. The six-kernel result does not measure restoration of whole Scene. No whole Scene throughput ratio yet.

Generic opt-in projectRoot/projectConfig compilation resolves actual project tsconfig aliases, ambient types and runtime sources; checks scope, dependency-first initialization, inert constants and unreachable declarations. Reject cycles, unknown side effects and selected unsupported state. Host getCurrentDirectory correction fixed project ambient lookup; addon linking used for record-array ABI. No edits to upstream Aevia tracked sources; V8 oracle-only instrumentation for private exports. No Aevia name/path rules in compiler lowering. Prior original-source kernel run 46404651756 reported touchesEraser resident 0.731× and pack-each-call 0.044× on its own workload; not comparable to earlier partial geometry benchmarks. Host ABI overhead remains material.

## Next continuation

Start with the actual blocked entry probes, not new toy microbenchmarks. The earliest reusable blockers are fresh aggregate/tuple return ABI and tuple input, scalar math intrinsics, and persistent object/class state. Then dynamic reference collections, closure capture/aggregate returns, switches, strings/regex, defaults and other diagnosed constructs. Environment/browser imports and non-inert initialization need explicit host contracts and effect checks, never silent JS fallback. More complete host boundary and scenario inventory is required before reporting Scene restoration. The 50/70/90/100% intermediate performance floors are operationally defined relative to the original 0.60× minimum (0.30/0.42/0.54/0.60×), with 0.80× stretch; both restoration and measured throughput required. Independent frozen real-source 50/70/90% gates still unmet. Continue G18–G29/R2 from concrete blockers; G15/QuickJS paused.
