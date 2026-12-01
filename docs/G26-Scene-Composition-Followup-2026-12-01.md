# G26/G29: populated original Scene composition (2026-12-01)

## Acceptance contract

This follow-up retains the B=26/36 frozen-source gate and prioritizes real Scene functionality toward A. No corpus, source, adapter, revision, input, workload or denominator is changed. The production source is Aevia `8e2f00bab647c07805552da520f13e227a0a7707`, with the original SceneCore blob `17f1169774d9a1f9de4e678f35122cefeb121fbd` and SceneEngine blob `d7dd1b85bf109c59725c542b7e253f928e0dc93b`. All pinned source/test blobs in the Scene manifest are checked before differential execution. The V8 oracle bundles the real source with an empty Vite environment, and supplies the same deterministic UUID host value when comparing handles. This is not a rewrite of production business logic.

A still requires both actual original Scene functional restoration and matched full-ABI throughput: 50%/0.30x, 70%/0.42x, 90%/0.54x or 100%/0.60x V8. The 245-step Spatial and 227-step RenderOrder frozen workloads are index workloads, not a whole-Scene restoration denominator. The original test prefix replay and supplemental differential in this follow-up are scoped integration evidence, not a substitute denominator. No throughput gate is claimed, no standalone optimization benchmark was run, and C is unchanged.

## Compiler checkpoints

- `fa9caa6`: closed project/tsconfig reference and path resolution, checked actual re-export barrels, imported immutable default binding identity, checked project types for spread. All four jobs in [46533711686](https://github.com/aquaori/AxiomScript/actions/runs/46533711686) passed.
- `8322254`: original shared matrix and protocol functions, shallow typed array copy, exact UTF-8 comparator, resident call-region child linkage, multiple C unit WASM link, checked optional receiver chain and bounded tuple default proof. Original populated SceneCore executes actual Stroke, spatial and order state through one owner. All four jobs in [46535760522](https://github.com/aquaori/AxiomScript/actions/runs/46535760522) passed.
- `d6c3e51`: complete aggregate root barrier, with scalar metadata preserved. Raw ABI populated reset reclaims persistent/scratch/Graph allocations. [46537550036](https://github.com/aquaori/AxiomScript/actions/runs/46537550036) passed frozen/native-kernel/graph but failed the legacy adversarial reset proof test. The final integration makes the two proof forms mutually exclusive, independently revalidates both and preserves the original negative test (local transfer regression PASS).
- `222cb5d`: closed single inheritance, base fields resident in the same owner, exact super and virtual dispatch, scalar-only derived-state barrier, lexical yield/visitor fusion, memoized structured clone, checked Set construction and ordinary primitive Set ABI, independently verified lexicographic sort projection. [46541114645](https://github.com/aquaori/AxiomScript/actions/runs/46541114645) is the final integration workflow.

## Actual functional scope

The original production SceneEngine extends the original SceneCore. The base's real SpatialGridIndex, DirtyRegionSet, RenderOrderIndex and compiled Stroke call children are resident in the same owner graph. The selected constructor permits an unobserved optional callback from the checked closure factory, not general retained callbacks. The source methods execute without JS business fallback. The compiler binds actual source/module identities; no class, package or method-name special case is introduced. All persistent allocations are explicitly owned and released at a proven barrier or owner disposal; no tracing collector or reference counting is added.

The test replays the exact legacy ingest prefix of upstream `sceneEngine.spec.ts` ("adopts V2 path geometry from the ordered init stream without duplicating atoms") and separately adds state transitions for append, finish, remove, page change, reset and reuse. It checks full/empty/changed Render IR, invalid and valid handles, ordering and sorted/unsorted candidate queries with explicit exclusion sets against the real V8 oracle. It does **not** replay the later V2 portion of that upstream test.

Selected methods: `ingestFlatPoint`, `appendCommandPoints`, `finishElement`, `finishAllOpenStrokes`, `getElementPoints`, `getVisibleAtomOrder`, `getStats`, `removeElement`, `reset`, `setPage`, `getElementBounds`, `getSceneRevision`, `hasValidPrefixCache`, `getRenderIR`, `getRenderIRDelta`, `resolveAtomHandle`, `queryDirtyCandidates`.

Lexical generators are admitted only with independently validated immediate consumers (Array.from, exhaustive for-of visitor, first next().value); yields and visitor side effects interleave rather than eagerly materializing the generator. Escaping/suspended iterators, yield*, unsupported abrupt consumer exits and virtual generator overrides reject. Sorting derives a total-preorder certificate from verified HIR (finite numeric fields and the independently checked UTF-8 comparator), checks key types at runtime and snapshots only the sorting work list. Arbitrary comparator callbacks are not admitted. Primitive Set inputs are restricted to ordinary unmodified Sets, not subclasses or arbitrary host iterables. The selected scene slice may use the bounded host epoch capability, and the frozen corpus WASM remains zero-import. Existing private exception unwinding and graph child cursors are preserved.

## Differential and ownership evidence

| Stage / scope | Assertions | Actual interface calls | Targets |
| --- | ---: | ---: | --- |
| Original shared barrel + multiple call children | 199 + 11 negatives | n/a | Native/WASM O0/O3 |
| Original matrix/protocol call functions | 498 | n/a | Native/WASM O0/O3 |
| Original nonempty SceneCore (8322254) | 542 + 4 negatives | 536 | Native/WASM O0/O3 |
| Original nonempty SceneCore + aggregate barrier (d6c3e51) | 790 + 4 negatives | 536 | Native/WASM O0/O3 |
| Same SceneCore Native sanitizer | 159 + 1 negative | 134 | Native O0 ASan/UBSan |
| Original inherited SceneEngine + aggregate barrier | 858 + 4 negatives | 604 | Native/WASM O0/O3 |
| Generic hierarchy verifier | 37 + 7 negatives | n/a | Native/WASM O0/O3 |
| Generic lexical generators and Set boundary | 47 + 12 negatives | n/a | Native/WASM O0/O3 |
| Final integrated original SceneEngine (222cb5d) | 1,098 + 4 negatives | 844 | Native/WASM O0/O3 |
| Final integrated SceneEngine Native sanitizer | 214 + 1 negative | 211 | Native O0 ASan/UBSan |

The four-target barrier test runs 12 populated-reset cycles per target, asserting that the raw ABI allocation counts return exactly to their initial baseline. Native sanitizer runs use ASan/UBSan with Node-host LSan disabled. Source proof tampering and disposal failures are explicitly rejected; assertion counts include repeated target variants, lifetime checks and state comparisons and are not unique original product operations. The final combined four-target result is 1,098 checks and 844 actual interface calls. The O0 WASM run is substantially slower than the other variants due to repeated large bounded call-region buffers; this is a correctness run, not matched throughput evidence. Workflow evidence is recorded in the checkpoint below.

## Remaining blockers and disposition

`applyOperation`, `rebuildFromCommands` and `setLegacyCommandState` fail at `stickerAssets.ts:10:70` (AXS100 unsupported project state or class): the shared nested static asset table and returned singleton identity are not covered by the restricted source proof. Completing V2 additionally requires nested/delegated and suspended generator state, recursive ownership construction, actual retained text measurement/segmentation callbacks, and the rest of the original operation/Canvas chain. `hitTestTopmost` fails at `matrix.ts:25:8` (fixed lexical bindings); `queryElements` lowers but has no certified integrated execution in this checkpoint. No isolated candidate or compile-only result counts. A late isolated geometry candidate at `build/g26/scene-call-worker/worker8-scene-query-current.patch` (SHA-256 `fa17a1cf18be031c31b73a7e5a511b22f8970f30c17e2a41a6863d6f98fc934c`) is not merged or counted; its broader switch, arithmetic, destructuring and geometry changes require independent review and full integration regression. The admitted prefix cache predicate does not restore Canvas rendering or full cache creation. Full V2 create/update/delete, transforms, undo/redo, history and canvas operations have not been certified.

B remains 26/36 (19/24 primary, 7/12 holdout), with the exact same successful IDs and 780 zero-import WASM comparisons in the final frozen job. Native-kernel independently remains 18/27, authored 18/24 and external 0/3. No B=33/36 expansion. A has no certified whole-scene restoration percentage or matched full-ABI throughput; the selected real production slice is substantial progress but does not qualify for A=50%/0.30x. No main merge or Release.

Reproduction from the prepared pinned Aevia checkout and WASI sysroot:

```sh
node tests/g26-scene-core-nonempty.mjs
AXS_SCENE_HIERARCHY=1 AXS_SCENE_IR=1 AXS_SCENE_QUERY=1 node tests/g26-scene-core-nonempty.mjs
node tests/g26-owned-hierarchy.mjs
node tests/g26-owned-lexical-generators.mjs
node tests/g26-owned-transfer.mjs
```

Evidence: [checkpoint](evidence/g26-scene-composition/checkpoint.json); prior B acceptance [checkpoint](evidence/g26-frozen26/checkpoint.json). The code commit and documentation commit are distinct; the code checkpoint is the one exercised by Actions.

Final remote acceptance: [Actions 46541114645](https://github.com/aquaori/AxiomScript/actions/runs/46541114645) completed successfully in all four jobs on 222cb5d. The [Scene artifact](https://github.com/aquaori/AxiomScript/actions/runs/46541114645/artifacts/15436268642) independently reproduces the exact 1,098 checks, 844 interface calls and 4 disposal negatives across Native/WASM O0/O3. All downloaded report and log hashes are recorded in the evidence checkpoint. The existing Node 20 Actions deprecation warning is nonblocking.
