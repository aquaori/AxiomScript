# Joint reclamation and representation synthesis (JRRS) v1

The compiler now has an actual storage-plan pass between checked CIR and LLVM.
It collects scalar fields and exact path-local allocation interference, then
chooses elided identities, per-field scalar slots, weighted frame regions, or
native heap sites. Fields have per-object layouts with checked offsets and
alignment; symbolic reference fields need no physical pointer storage in this
restricted language. Noninterfering allocation sites may share a frame region.

For <=14 sites the weighted region grouping is an exact subset-DP oracle
(minimize sum of maximum region sizes); larger functions use a deterministic
greedy heuristic. Auto prefers scalar slots for small frames, otherwise
weighted regions and native heap fallback. Wasm rejects plans exceeding its
configured object-frame budget. This is a measured/researchable heuristic,
not a proof of runtime-optimal layout, and not the full joint release-scheduling
problem from the HTML document.

An independent plan checker re-derives field facts, checks physical byte
ranges and capacity, and walks CIR with actual region occupancy to reject
overlapping lifetimes. Candidate layout/placement JSON never bypasses it.
Logical frame bytes exclude scalar loop slots, alignment between allocas,
call frames and LLVM's own spills; they are not a total stack/RSS bound.

Memory modes: auto, stack (weighted regions, native heap overflow), scalar,
heap (native only). Frame budget default: 65536 logical object bytes.
