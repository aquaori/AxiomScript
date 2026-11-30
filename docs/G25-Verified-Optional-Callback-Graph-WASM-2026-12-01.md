# G25: verified optional numbers, closed callbacks, and Graph WASM

Base: 1525821 (G24). Local WSL Ubuntu 24.04; AMD Ryzen 9 5900HX; Node 22.23.5, TypeScript 5.8.3, Clang 18.1.3. Aevia remains pinned to 8e2f00bab647c07805552da520f13e227a0a7707. No frozen production source, adapter, manifest, revision, oracle input or measurement boundary was changed.

## Compiler and runtime

- Numeric exponentiation: native Graph and verified CIR use the same portable binary64 pow implementation derived from fdlibm/V8, with original notices and source provenance in src/native-pow.mjs. scripts/generate-number-pow.mjs regenerates the LLVM body with Clang 18. Literal squaring remains a direct multiply. General Number powers are not replaced with integer approximations.
- Verified borrowed-buffer induction: nonnegative starting index and bounded unit update, with physical length or eligible positive divisor. The independent CIR analysis checks the recurrence and preserves bounds checks; unsafe proof candidates fall back to checked addressing.
- Dense numeric array helpers: bounded fixed-array iteration, structured early return of scalar/tuple results, pure numeric reduce with explicit initial value, ordered receiver/initial/capture evaluation. Not general sparse arrays, callback mutation or arbitrary aggregate ABI.
- Closed callable specialization: direct named functions and noncapturing arrows with known identity, omitted/default/explicit-undefined callbacks, forwarded identity, scalar result and extra argument evaluation in source order. Callables do not become heap objects or runtime dispatch values. Unsupported capture, escape, alias and rebinding remain errors.
- Graph opt_num is an internal tagged scalar (double plus presence flag); undefined remains distinct from NaN and signed zero. Numeric conversion, presence tests, nullish fallback, truthiness, strict equality and Object.is lower independently. Optional locals/parameters/returns use the tag; narrowed reads check presence. Unknown non-null assertions, tagged record fields and optional exported ABI are not accepted.
- JS inference uses fixed-point virtual JSDoc, call/forwarding/use constraints, typed defaults and optional unions. For immutable numeric/undefined parameters, pure predicates may fold. Relational ToNumber of an optional numeric operand is explicit in the virtual source and the strict checker reruns; no blanket diagnostic suppression. Original bytes and hashes remain the oracle. Typed inline helper parameters are independently checked. Candidate annotations are not memory proofs.
- Fixed dense numeric array iterators are nonescaping checked cursors. next() destructuring provides tagged value and done, including repeated exhaustion and empty arrays. Optional numeric Map/Set keys use SameValueZero for numeric values and a distinct internal key for undefined after canonicalizing all NaNs. No generic iterator or heterogeneous collection support.
- New update/assignment expressions preserve evaluation order. Independent HIR rejects wrong tags, invalid projections, immutable writes and wrong key kinds. New operations conservatively disable incompatible integer/ring optimizations.
- Graph scalar WASM has checked entry points, an explicit bounded free-list allocator (128 MiB limit), free-list reuse, and boundary leak checks. No host interpreter, imports, GC or RC. This is not a general persistent/aggregate Graph WASM ABI.
- Private persistent method calls borrow the same header/data state. A closed acyclic call graph bounds transitive append reservation; recursion and unbounded append paths reject. Header cache is disabled where a call can mutate logical length. Existing per-access bounds checks remain. Multiple heterogeneous persistent collections, stable arbitrary object identities and the full original Scene indexes remain unresolved.

## Frozen milestone B

| Cohort | G24 | G25 |
|---|---:|---:|
| G4 primary | 7/24 | 13/24 |
| G9 holdout | 4/12 | 5/12 |
| Combined | 11/36 | 18/36 |

All 36 source blobs verified and all 36 V8 baselines available. The newly accepted cases are thi.ng polynomial and d3-array every, maxIndex, greatestIndex, deviation, subset, superset. The user's most recent in-turn baseline was 12/36, so the increase from that point is six. The original selected-backend rule is unchanged; the 18 accepted rows each passed eight cold and seven hot comparisons (270 selected Native comparisons). This satisfies the first 50% independent real-source milestone, not a claim of complete language coverage.

Supplemental WASM audit (benchmarks/g4/wasm-correctness.mjs): validates the same source blobs, pinned checkout revisions, adapter source, protocol and native-selected oracle values; all 18 Native successes also passed O0 and O3 WASM (540 comparisons), with zero imports. The 18 Native failures remain in the denominator; supplemental audit does not change the Native gate.

Independent native-kernel shard: 18/27 strict/native, 17/24 authored and 1/3 real. It is not pooled with G4/G9. Shard timing is not a new performance milestone.

## Validation and integration fixes

- G25 dedicated tests: 392,326 pow/reduce checks; 414 borrowed-induction checks (two accepted, seven rejected proof cases); 274 reference iteration checks; 126 checked Graph WASM allocation/reuse checks; 2,406 private persistent call checks; 689 optional/callback/iterator checks including malformed HIR and source rejection. The latter also passed 224 extra native ASan/UBSan/LSan runs.
- Full regression exposed an interaction of the word-domain and owned-length-alias analyses: an i64-backed slot used by a proven i32 array bound lacked its i32 SSA definition. The lowering now emits the independently bounded truncation, with existing branch-alias/fractional/changed-length controls and native/WASM/IR differential tests passing. No weakening of bound checks.
- The old math test expecting general power rejection now compares the accepted cube against JS, CIR and WASM. Its 600,910 edge/generated checks passed. The Rust proof bridge passed one valid and five invalid certificates using the locally built checker. Cargo release tests/build and basic JS/IR tests passed.
- After the LLVM projection fix, G4 primary and holdout were rerun (13/24 and 5/12) and the supplemental WASM audit again passed all 540 comparisons. Pre-fix raw reports are also retained for reproducibility.

## Weak-path experiments and remaining gates

Record-array full ordinary input interface paired against archived previous implementations (15 rounds, 30,615 correctness assertions). Strongest frozen candidate: 0.096453x V8 vs best previous 0.095812x, 1.00669x prior. Long-path strongest: 0.071021x V8 vs best previous 0.069393x, 1.023455x prior. These small differences do not establish a robust improvement and are far below 2x. Direct V8 C++ property inspection microprobe: median 28.3333 ms vs JS 11.3369 ms, approximately 2.50x slower; not integrated. Preserved samples: build/g25/record-bounded.log, build/g25/record-bounded, build/g25/record-prior, build/g25/v8-packing-probe.log. AXS_RECORD_BASELINE supports pairing exact archived binary/facade paths with hash provenance. No prepacked-input substitution.

C remains 1/3 qualifying independent capabilities from G24 binary processing. A remains unmeasured: last verified Scene census 24/70 links, 312 callable units, not restoration. No full original SpatialGridIndex or RenderOrderIndex recovery or whole-engine throughput claim. Remaining independent source failures include general Date, exceptions, generic higher-order logic, richer typed arrays, generators and dynamic callbacks. Next priorities: stable persistent identity/ownership across multiple collections; full original Scene operation sequences; ordinary record/collection boundary costs with reproducible best-baseline pairing; remaining frozen cases toward 26/36. Do not count this milestone as completion of G26-G29.

## Reproduction

Run on pinned local toolchain:
```sh
cargo test --release --locked
cargo build --release --locked --bins
npm test
npm run test:ir
G4_MODE=g20 G4_EXTERNAL_CORRECTNESS=1 node benchmarks/g4/run.mjs
G4_MODE=g20 G4_EXTERNAL_CORRECTNESS=1 G4_HOLDOUT=1 node benchmarks/g4/run.mjs
node benchmarks/g4/wasm-correctness.mjs
node benchmarks/native-kernel/run.mjs
AXS_G25_SANITIZE=1 node tests/g25-optional-callback-iterator.mjs
```

G18 workflow includes the G25 suites. Original reports, generated WASM artifacts, regression logs and raw evidence are retained in ignored local build/g25/milestone-b. No main merge or release. Remote CI is not certified by local checks.

### Evidence SHA-256 (local archives)

```text
b2c227b581baf200d84993ea23c3245313dd1665bb5e77fee71f331ac05c8c92  build/g25/milestone-b/external-correctness-primary.json
d44c78388136170818ec82d0cf72067ac62f2626da576cb07dc2e2aa99548abb  build/g25/milestone-b/external-correctness-holdout.json
df66d072d7f9c0c05febbada74b2ac79d74de81a45ad3fb0767a1a2b39b96083  build/g25/milestone-b/frozen-wasm.json
64d81b82422762e87ecea0611b90c4b348ffc47576ce0968214f2e45cb93feb9  build/g25/milestone-b/native-kernel.json
db6500d408ff33eba0bb2082d769c8f5cd8683ac4872466d64ef4dac47254197  build/g25/record-bounded/report.json
```

All local tests/*.mjs suites passed (including the three targeted reruns above), along with cargo release tests/build and the pow generator reproducibility check. The isolated shard was rerun for correctness after the projection fix; its concurrent timing samples are not performance gate evidence.
