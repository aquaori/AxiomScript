# G22 weak-path performance acceptance (2026-11-30)

This report applies the user's revised gate: at least three independent weak modules/data structures/native TS capabilities must each improve relative throughput by at least 100% compared with the best applicable previous implementation. The Scene restoration+performance and independent real-source coverage gates are unchanged. This checkpoint satisfies only the performance gate, not full Scene restoration or semantic coverage.

## Three qualifying capabilities

Every ratio below is AXS throughput / V8 throughput measured in the same paired run. No cross-run division, packed-resident substitution, source rewrites, or multiple matrix functions counted as independent wins. All three qualify on native addon/CIR implementations; WASM figures are supplemental. The prior fixed-result scratch option is included in the applicable comparison baseline.

| Capability / fixed workload | Previous | Candidate | Improvement factor | Correctness / timing |
|---|---:|---:|---:|---|
| Closure recurrence loops, all 12 G4/G9 closure cases (AMD EPYC 7763) | 0.455038 | 1.203050 | 2.643846 | 12/12 correct and robust faster |
| Closure recurrence loops (AMD EPYC 9V74) | 0.467247 | 1.148066 | 2.457087 | 12/12 correct and robust faster |
| Closure recurrence loops (Intel Xeon 6975P-C) | 0.529235 | 1.101198 | 2.080737 | 12/12 correct and robust faster |
| Dynamic numeric-array result, original cellsForBounds | 0.099233 | 0.384291 | 3.873 | full logical API, 15/15 wins |
| Dynamic numeric-array result, repeat | 0.101039 | 0.398636 | 3.945 | full logical API, 15/15 wins |
| Dynamic numeric-array result, repeat | 0.099436 | 0.387854 | 3.901 | full logical API, 15/15 wins |
| Record-array input, original touchesEraser, 2099 frozen inputs (AMD EPYC 9V74) | 0.027739 | 0.068846 | 2.482 | all checked, 15/15 wins |
| Record-array input, 256 long paths (AMD EPYC 9V74) | 0.029675 | 0.069117 | 2.329 | all checked, 15/15 wins |
| Record-array input, 2099 frozen inputs (Intel Xeon 8573C) | 0.028713 | 0.078684 | 2.740 | all checked, 15/15 wins |
| Record-array input, 256 long paths (Intel Xeon 8573C) | 0.026961 | 0.071873 | 2.666 | all checked, 15/15 wins |

Evidence:
- Closure: [narrowed run 46420040518](https://github.com/aquaori/AxiomScript/actions/runs/46420040518), [replication 46420425486](https://github.com/aquaori/AxiomScript/actions/runs/46420425486), [replication 46421045273](https://github.com/aquaori/AxiomScript/actions/runs/46421045273). All 84 matched cases correct. Only the 12 closure cases transformed; the other categories remain essentially unchanged (timing noise, worst group on third run owned-array -2.64%). The first broad recurrence experiment regressed alias by about 41% and was not promoted. The narrower recurrence-only guard replaces that candidate.
- Dynamic results: [46418499601](https://github.com/aquaori/AxiomScript/actions/runs/46418499601), [46419040510](https://github.com/aquaori/AxiomScript/actions/runs/46419040510), [46420040799](https://github.com/aquaori/AxiomScript/actions/runs/46420040799). Same 1035 original cases, normal input objects, actual fresh JS array returned and consumed, no resident data assumption. WASM candidate 0.500484 on first run, 0.511848 with lookup on second, 0.481676 with lookup on third. Native-only candidate qualifies independently of WASM and record-array input changes.
- Record input: [Scene 46420040862](https://github.com/aquaori/AxiomScript/actions/runs/46420040862), [Scene 46420425530](https://github.com/aquaori/AxiomScript/actions/runs/46420425530). Each run 16485 differential assertions across seven engines and two workloads, checked original ordinary input objects each call. WASM lookup frozen ratio 0.070826 / 0.082396 on the two runs; long path 0.066904 / 0.067069. Native lookup qualifies independently. AXS still roughly 13–15 times slower than V8 on the frozen full record input workload.

## What actually changed

- `src/residue-strength.mjs`: proven, bounded scalar remainder recurrence strength reduction after optional scalar inlining, retaining original path outside the guard. Recurrence-only candidate does not rewrite unrelated index residues. `compileIR(...,{residueStrength:true})` / CLI `--residue-strength on`; original conservative default retained. No arbitrary closure or unrestricted remainder proof claimed.
- `src/static-facade.mjs`: independently specialize dynamic numeric-array output with reusable private capacity, two-pass replay when needed, actual fresh materialized results; specialize record-array input with direct checked packing, separate private buffers per live input, preserving own data/prototype/type/accessor validation. Native API `linkAddon(result,out,{opt:'3',specializedFacade:true,reuseResultBuffer:true,dynamicResult:true})` or `{opt:'3',specializedFacade:true,recordArray:true,lookup:true}`. These are opt-in candidate options, not default global speed claims. No raw packed input in acceptance.
- `src/wasm-value.mjs`: checked synchronous WASM logical facades and isolated persistent instances. Private scratch has a bounded transactional allocator and reuses freed holes. Only checked scalar data passes across boundary; no JS callbacks executing original engine logic. `--wasm-lookup on` emits optional lookup variant; shape variant uses lookup only for tuples (no function-name policy).
- Native-owned state handle candidate uses tagged opaque Node-API handles, explicit disposal and a host finalizer for abandoned handles. Native state transitions remain compiled. This does not implement a general GC or RC runtime. Resource reservation failure no longer automatically disposes an otherwise valid instance (follow-up 32a9338).

## Nonqualifying results and next priority

- Matrix: all seven previously compiled matrix.ts callables, ordinary input/output. [46420425516](https://github.com/aquaori/AxiomScript/actions/runs/46420425516) GM 0.090559→0.193969, 2.142x, summed workload 1.998x. [46421044497](https://github.com/aquaori/AxiomScript/actions/runs/46421044497) GM 0.097563→0.198058, 2.030x, summed workload 1.949x. cloneMatrix remains unsupported. Do not count matrix as a fourth qualifying capability: total workload falls short of doubling. The initial measurement chose between facade variants; 32a9338 replaces that with a single shape-derived policy, pending fresh results at writing.
- DirtyRegionSet full stateful workload on 46421044497: best prior 0.293312, native-owned handle 0.303979 (1.036x), not a milestone. Independent fixture correctness is not throughput. Persistent object construction, transitions, packing and dispatch are next major bottleneck. Header caching and WASM state variants also fail the 2x gate.
- Native bitwise CIR implements exact ECMAScript numeric bitwise conversions and operators; 272152 comparisons passed, but paired CIR vs strongest prior Graph baseline 0.907225→0.226630 (0.250x). Remain opt-in; do not select it as the default faster path. Investigate integer loop representation and checked conversion overhead before promotion.
- Frozen Scene denominator remains 17 production modules, 312 callables, 70 probed entries. Compile/link count last established 19/70, not a restoration percentage. Original oracle 87/87. Independent real-source coverage last established G4/G9 4/36 and native shard 1/3, below 50%. No G29 end-to-end native restoration or throughput evidence. Continue these frozen scopes and weakest full logical pathways in future work.

## Validation and code status

- [G18 46420425511](https://github.com/aquaori/AxiomScript/actions/runs/46420425511), [regular CI 46420425613](https://github.com/aquaori/AxiomScript/actions/runs/46420425613), [G20 frozen 46420425725](https://github.com/aquaori/AxiomScript/actions/runs/46420425725), [Scene 46420425530](https://github.com/aquaori/AxiomScript/actions/runs/46420425530), [matched ABI 46420425516](https://github.com/aquaori/AxiomScript/actions/runs/46420425516), [weak scalar 46420425486](https://github.com/aquaori/AxiomScript/actions/runs/46420425486), [bitwise ablation 46420425565](https://github.com/aquaori/AxiomScript/actions/runs/46420425565) completed successfully at f44e37c.
- [G18 46421044436](https://github.com/aquaori/AxiomScript/actions/runs/46421044436) semantic and corpus passed at 5ab757e: 14659 persistent checks, 3501 residue checks, 272152 bitwise checks, 1541 record-array checks. Matched ABI and weak scalar also completed successfully at that revision.
- Follow-up code 32a9338 (shape-derived policy and resource-error preservation) queued/running [G18 46421411346](https://github.com/aquaori/AxiomScript/actions/runs/46421411346) and [ABI 46421411399](https://github.com/aquaori/AxiomScript/actions/runs/46421411399) at time of documentation. Do not claim all workflows on newest commit green.
- Local user terminal was disconnected; tests actually ran in GitHub Actions. All changes remain in feat/verified-ir / PR #3, no merge/release. No Aevia production source modifications, interpreter fallback, tracing GC or runtime RC.

The three-capability performance stop gate is reached. The other two gates are not reached.
