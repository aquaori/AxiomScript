# Proof-amortized compilation (PAC) v1

The actual Rust lowerer caches graph-specific reachability proofs, not generated
machine code or arbitrary model output. Keys contain exact allocation, root and
reference facts after canonicalizing parallel edges. A proof combines a closed
cut (upper bound on reachability) with an ordered witness of reachability
(lower bound). Each witness step adds previously unproved world bits from
a root or a previously justified predecessor through an enabled edge.
The two directions establish exact reachability in the supplied graph.

Disk caches are versioned, bounded, checked on load, and each hit is rechecked
against the current graph. Cache writes occur only after CIR verification and
code generation. A corrupted proof causes a diagnostic; delete the cache to
recompute. Changing scalar arithmetic can reuse memory proofs while still
regenerating LLVM. Changing reference facts invalidates the affected graph key.

Commands:
- node src/axs.mjs dev examples/graph.ts --out build/dev
- node src/axs.mjs build examples/graph.ts --cache .axs/proofs.json --out build/cycle
- node tests/pac.mjs

This is a proof-search cache, not yet a general compiler query graph or
distributed cache. For the small graph solver verification may cost as much as
solving; reuse of future SMT/JRRS proofs needs separate measured evidence.
