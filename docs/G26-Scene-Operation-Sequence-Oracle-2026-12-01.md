# G26 Scene operation-sequence oracle

This benchmark freezes the original Aevia Scene index behavior used by the G26 Scene Engine restoration work. The upstream source is `aquaori/aevia@8e2f00bab647c07805552da520f13e227a0a7707`, the same commit recorded by `benchmarks/aevia/scene-manifest.json`.

## Frozen source identity

| Source | Git blob |
| --- | --- |
| `spatialGridIndex.ts` | `f42da08828dd8bf8b647b8cb774d4e1f4e327f0c` |
| `renderOrderIndex.ts` | `70801754cbb96d9a63cadeafac6f1a7db52527d3` |
| `sceneCore.ts` | `17f1169774d9a1f9de4e678f35122cefeb121fbd` |
| `sceneEngine.ts` | `d7dd1b85bf109c59725c542b7e253f928e0dc93b` |

The two executable index fixtures in `benchmarks/aevia/scene-sequence/upstream/` are byte-for-byte copies of the pinned upstream files. The runner verifies their Git blob hashes before executing them. It also verifies all four source hashes against the existing Scene manifest, so a later manifest/source drift fails closed.

`SpatialGridIndex` has only a type-only shared import, so its V8 oracle is transpiled directly. `RenderOrderIndex` depends on the shared `compareRenderOrder`; the runner replaces that import only with the pinned comparator semantics before TypeScript transpilation. The class body, methods, constants, block logic and public behavior remain the frozen source.

## Frozen workload and denominator

The workload is generated deterministically by `workload.mjs` and guarded by SHA-256 hashes in `manifest.json`:

| Workload | SHA-256 | Public calls per full trace |
| --- | --- | ---: |
| Spatial trace | `e8c8a2ba0044b8071772852ec282940e0f422d36fdf75fa897e211e582954ddb` | 245 |
| Render-order keys | `6b89a81f478abf543c1a9494f2bc6833cfdf3ea903c53793df7d7eb9d613a240` | n/a |
| Render-order trace | `52f0bf280ab7d3fbeffbd18f2c0c49ceaf6767f66a9d336fff32be0bf01f2d5b` | 227 |

One trace entry is one public API call and is one throughput operation. That denominator is fixed for V8 and every injected native implementation. Reindex callbacks are part of the actual method execution, but their callback invocations are reported separately rather than silently inflating the public-operation denominator. The frozen Spatial trace currently makes 87 bounds lookups through the two reindex calls.

Timing includes constructing a fresh class instance and executing the complete trace. Correctness probing is outside the timed scope. This prevents per-step snapshot/assertion overhead from contaminating throughput while still requiring exact stepwise agreement before a native implementation is timed.

## Operation coverage

The Spatial sequence covers `addAtom`, `query`, `getElementAtomRefs`, `reindexElement`, `stats` and `clear`. It deliberately forces the 16-cell chunk boundary, the 64-atom chunk boundary, the large-chunk path, clamped out-of-range geometry, more than 128 chunks to exercise seen-table growth, two different reindex shapes, old/new cell queries, stable atom refs across reindex, clear and reuse of the same long-lived instance.

The RenderOrder sequence covers `insert`, `forEach`, `refs`, `lastRef`, `toArray`, the `blockCount` getter and `clear`. The fixed keys contain Lamport ties and the full `opId -> sourceIndex -> subIndex` tie-break chain. A permuted insertion phase drives binary insertion and block splitting with block size 4. After clear, a canonical sorted insertion phase drives the append fast path. Every ref must remain present exactly once and the resulting order must stay monotonic under the original comparator.

These paths were chosen from the pinned SceneCore/SceneEngine call sites and original tests: SceneCore stores atoms into both indexes, reindexes transformed elements, queries candidates/hit tests through the spatial index, and traverses visible atoms through render order. The original specs specifically exercise cross-cell chunk retention, reindex after movement, local-query independence, out-of-order ordering, tie-breaks, block splits, fast append, iteration and clear.

## Oracle and native adapter contract

The runner always executes the pinned V8 classes first. With correctness capture enabled it records a detached state snapshot after every one of the 245 Spatial and 227 RenderOrder trace entries. A native adapter must match every snapshot, final checksum and Spatial reindex callback count before benchmark timing begins.

Pass a native adapter with:

```bash
node benchmarks/aevia/scene-sequence/run.mjs \
  --native-adapter=build/g26/scene-native-adapter.mjs
```

The adapter module must export:

```js
export const label = 'axsNative'; // optional
export function createSpatialGridIndex() { /* return native-backed instance */ }
export function createRenderOrderIndex(keyFor, blockSize) { /* return native-backed instance */ }
```

The Spatial instance must provide `clear/addAtom/query/getElementAtomRefs/reindexElement/stats`. The RenderOrder instance must provide `clear/insert/forEach/refs/lastRef/toArray` and numeric `blockCount`. Missing modules, missing methods or any semantic divergence abort the run. There is no interpreter fallback, V8 substitution, recovery path or partial timing for a failed native adapter.

Useful validation commands:

```bash
node --test benchmarks/aevia/scene-sequence/run.test.mjs
node benchmarks/aevia/scene-sequence/run.mjs
node benchmarks/aevia/scene-sequence/run.mjs --native-adapter=<adapter.mjs>
```

The benchmark establishes a reproducible oracle and throughput denominator for the two recovered Scene index classes. It does not by itself claim that the whole original SceneCore or SceneEngine has been compiled natively; that claim requires the corresponding native class implementation and this runner's native differential path to pass.
