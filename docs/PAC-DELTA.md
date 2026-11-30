# Incremental reachability witness repair

PAC now attempts bounded reuse across non-identical graphs. It replays the
ordered previous witness against the new roots and edge guards, discards every
unjustified bit, adds missing roots, propagates to a fixed point, and independently
checks exactness. Both additions and deletions are supported. An unchanged graph
still uses the existing exact-key cache.

For each retained witness step, its source must already be justified under the
new graph. Thus induction establishes a lower bound; closed-cut verification
establishes an upper bound. Together these imply exact reachability.

The bounded candidate selection is a heuristic (32 recent canonical-order
entries), not a dependency graph. Repair can be slower than fresh derivation;
measure before using it as a compile-time performance claim. Counters report
exact hits, misses, repairs, full derivations and reused witness bits. A seeded
1024-edit oracle test compares each repair with an independent fresh fixed point.

## Persistent query dependencies

Each function's deterministic reclamation-query ordinal now links to its prior exact graph witness. The link is persisted as a validated entry index; after a graph edit it guides candidate repair instead of scanning unrelated graphs. Counters distinguish exact contextual hits from contextual repairs. Source edits can shift ordinals, so the index is only a hint, never a correctness premise. Every reused witness is independently checked against the current graph. No executable code is trusted from the cache, and frontend/lowering still rerun. This is a proof-query dependency index, not full incremental compilation.
