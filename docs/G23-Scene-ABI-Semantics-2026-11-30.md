# G23: Scene ABI semantics and native collection coverage (2026-11-30)

Base: 35f7cca. Local WSL Ubuntu 24.04, Ryzen 9 5900HX, Node 22.23.5, Clang 18.1.3. Aevia source pinned at 8e2f00bab647c07805552da520f13e227a0a7707; production and specification blobs unchanged.

## Implemented
- Graph dense numeric vectors: indexOf, includes, deletion-only splice; exact numeric index coercion, NaN/SameValueZero, negative indexes, bounded storage and effects; no insertion or escaped aliases.
- Math.imul: exact 32-bit wrapping multiplication in CIR/LLVM and Graph, independent bitwise replay and inference.
- Typed snapshot ABI: seven numeric typed-array kinds, fixed non-shared read-only snapshots, intrinsic iteration and length; rejects proxy, detached/resizable/shared buffer, own iterator and unsupported mutation/escape. Physical binary64 copy cost included.
- Projected immutable record ABI: only proven observed scalar fields of otherwise unsupported mixed records; rejects mutation, alias escape, optional/non-scalar observed fields.
- Call-scoped reference identity witnesses: immutable flat record/tuple comparisons preserve actual host reference equality even for NaN-containing values; no persistent identity or raw aggregate row batch.

## Local evidence
- Frozen Scene census: 17 modules, 312 callables, 70 entry probes, 19 -> 23 compiled/linked, 242 unprobed. This is not behavioral restoration.
- Original checksum: 582 inputs x 3 backends = 1746 differential checks. Full API V8-relative ratios: generic Node .5254, specialized Node .5395, WASM .4524.
- Original quadraticPoint: 2156 inputs x 3 = 6468 checks. Full API ratios: generic Node .01679, specialized Node .04629, WASM .11899.
- Original boxesEqual and matricesEqual: 4316 inputs each x 3 = 25896 checks. Total new original-function differential assertions 34110; not a whole-engine throughput measurement.
- Rust unit tests 23; npm test 112 native and 112 WASM; test:ir 151 each native/WASM/interpreter; G18 semantic/heap effects, G19 class, G20 string/narrow/vector (568, ASan/UBSan), G21 aggregate (1782), math (98647), persistent (14659), G22 residue/bitwise (306170)/record array (1541), G23 typed snapshot (1296), projected record (4404), identity (39943). Selected ABI and IR regressions rerun after identity changes. All named local checks passed. Remote CI not yet certified for this revision.
- Reproduction: tests/g23-{typed-snapshot,projected-record,identity}.mjs; tests/g20-vectors.mjs; tests/g22-bitwise.mjs; benchmarks/aevia/project-{binary,projected,identity}.mjs; benchmarks/project-audit/run.mjs. G18 and Scene CI include new tests. Local logs in build/g23; final audit in build/scene-g23-final/census.

## Remaining gates
No new user stop gate reached. Whole Scene behavioral restoration and matched throughput are unmeasured; independent frozen real-source coverage not remeasured here (last known 4/36 external and 1/3 native shard); newly supported functions have no prior native baseline, so no qualifying performance wins. Full stateful API remains weak. Next blockers are general mutable-capture closures, nested dynamic state/collections, cross-method identity and lifetime, then full original operation sequences with matched boundary cost. Two parallel worker starts failed before work began (browser UI startup); no worker changes integrated. No production source edits, GC/RC, interpreter fallback, main merge or release.
