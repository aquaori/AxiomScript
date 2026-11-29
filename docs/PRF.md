# Symbolic PRF and allocation coverage

The finite-world bitset solver is supplemented by a canonical reduced ordered
BDD domain. Each allocation, root and edge has a predicate. Delta propagation
computes the least guarded reachability fixed point; a separate checker checks
allocation partition, root inclusion and closure. The manager supports up to 512
Boolean variables, subject to explicit node/operation budgets. The worst case
remains exponential; budgets return errors rather than claiming false facts.

The actual compiler additionally runs a symbolic coverage audit on verified
structured CIR. Each branch receives a fresh predicate, conservatively treating
different branch occurrences as independent. For each allocation site, the union
of release guards must equal the allocation guard, and releases must be mutually
disjoint. Loop headers and iteration bodies have separate scopes; the temporal
checker separately establishes that no heap survives a loop boundary.

This audit checks release coverage across paths, not TS semantic equivalence.
The full symbolic graph solver is tested against the finite-world oracle, but the
frontend still path-specializes branches rather than deriving arbitrary guarded
heap states at joins. No scalable loop-heap abstraction or cross-function object
effect inference is claimed.
