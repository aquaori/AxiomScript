# G26 call-region graph checkpoint

Pinned production revision: 8e2f00bab647c07805552da520f13e227a0a7707. Render IR blob: b97425cb949dc40f7ef16872c917b010ffd4eebf.

The original renderIRItemsEqual and its four reachable helpers are lowered directly to C by a new opt-in read-only graph frontend. The TypeScript checker audits the original module graph; the separate HIR validator checks the lexical bindings, operations, call signatures, non-escaping references and acyclic calls. The C runtime checks every snapshot node, offset, index, and tag. No JS source execution or runtime HIR interpreter is used for the compiled path. One immutable invocation region preserves nested input aliases, optional fields, cycles and UTF-16 code units (including unpaired surrogates). Native copies and frees the transport buffer; WASM has a bounded private input region and zero imports. Only scalar results escape. No GC/RC.

Local generic regression: 279 checks across Native and WASM O0/O3; standalone malformed-snapshot C sanitizer test passes ASan/UBSan. Original-source differential: 1,784 cases per engine, 7,136 in total, 422 self-identity cases per engine, all six atom variants; no discrepancies. Source discriminants are restricted to the declared union. No performance measurement performed. This is one real entry and four helpers, not full Scene or a restoration percentage.

Limits: plain own-data records and dense arrays, no accessors/proxies, built-in prototype property reads, dynamic object mutation, closure escapes, arbitrary JS coercion, or aggregate results. Bounds are 16 MiB / 262,144 input nodes. C runtime failure is explicit outside the admitted subset. No claims of verified arbitrary JS semantics.

Frozen baseline on ff90dfe: GitHub Actions run 46484560972 finished successfully, all three jobs (frozen, graph, native-kernel). Native and zero-import WASM O0/O3 certify 24/36, up from 22/36, including external-d3-array-0 and holdout-d3-array-2. The 26/36 stopping milestone has not been reached. Artifacts are retained on the workflow run. SpatialGridIndex initial native differential is still an isolated candidate pending lifetime, independent verification and WASM acceptance.
