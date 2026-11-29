"""Finite-state experiment for guarded reclamation certificates (Python 3).
No dependencies. All graphs have 3 allocated objects and 2 input worlds.
This tests only finite graph snapshots, not a TS compiler or inductive CFG analysis.
"""
from itertools import product
import json
N=3
ALL=(1<<N)-1
EDGES=[(a,b) for a in range(N) for b in range(N) if a!=b]

def rows(mask):
    out=[0]*N
    for i,(a,b) in enumerate(EDGES):
        if mask>>i&1: out[a]|=1<<b
    return tuple(out)

def closure(roots, graph):
    live=roots
    while True:
        nxt=live
        for a in range(N):
            if live>>a&1: nxt|=graph[a]
        if nxt==live: return live
        live=nxt

def oracle(roots, graph):
    # Independent reachability implementation: enumerate simple paths.
    def path(a,b,seen):
        if a==b: return True
        return any(graph[a]>>c&1 and not seen>>c&1 and path(c,b,seen|1<<c) for c in range(N))
    return sum(1<<b for b in range(N) if any(roots>>a&1 and path(a,b,1<<a) for a in range(N)))

def verify(roots, graph, live, free):
    # Only local closure obligations, no trusted reachability computation.
    return not (roots & ~live or free & live or (live|free)&~ALL or any(live>>a&1 and graph[a]&~live for a in range(N)))

def guarded(roots0, g0, roots1, g1):
    # Bit 0/1 in each predicate indicates truth in the two worlds.
    roots=[((roots0>>a)&1)|(((roots1>>a)&1)<<1) for a in range(N)]
    edges=[[((g0[a]>>b)&1)|(((g1[a]>>b)&1)<<1) for b in range(N)] for a in range(N)]
    live=roots[:]
    while True:
        nxt=live[:]
        for a,b in product(range(N),repeat=2): nxt[b]|=live[a]&edges[a][b]
        if nxt==live: break
        live=nxt
    return tuple(sum(1<<a for a in range(N) if live[a]>>w&1) for w in range(2))

def mincut_certificate(roots, graph, target):
    # Candidate graph includes every possible root and field edge.
    # A real edge cannot be cut. A proved-absent edge costs one proof.
    src=N; sink=N+1; size=N+2; inf=100
    cap=[[0]*size for _ in range(size)]
    for a in range(N):
        cap[src][a]=inf if roots>>a&1 else 1
    for a,b in EDGES: cap[a][b]=inf if graph[a]>>b&1 else 1
    cap[target][sink]=inf
    residual=[r[:] for r in cap]; flow=0
    while True:
        pred={src:None}; q=[src]
        for a in q:
            for b in range(size):
                if residual[a][b]>0 and b not in pred:
                    pred[b]=a; q.append(b)
        if sink not in pred: break
        b=sink; aug=inf
        while b!=src:
            a=pred[b]; aug=min(aug,residual[a][b]); b=a
        b=sink
        while b!=src:
            a=pred[b]; residual[a][b]-=aug; residual[b][a]+=aug; b=a
        flow+=aug
    live=sum(1<<a for a in range(N) if a in pred)
    assert flow<inf and verify(roots,graph,live,1<<target)
    # Independent exhaustive check of every admissible cut.
    def cost(u):
        return sum(not (u>>a&1) for a in range(N))+sum(bool(u>>a&1) and not (u>>b&1) for a,b in EDGES)
    assert flow==min(cost(u) for u in range(ALL+1) if verify(roots,graph,u,1<<target))
    return flow

def main():
    states=[]
    rejected=0
    for em, r in product(range(1<<len(EDGES)),range(1<<N)):
        g=rows(em); l=oracle(r,g)
        assert closure(r,g)==l and verify(r,g,l,ALL^l)
        # Every certificate claiming to free a reachable object must be rejected.
        for a in range(N):
            if l>>a&1:
                assert not any(verify(r,g,u,1<<a) for u in range(ALL+1))
                rejected+=1
        states.append((r,g,l))
    m={k:0 for k in ('state_pairs','world_object_slots','exact_dead_slots','union_dead_slots','guarded_dead_slots','extra_unconditional_pair_object_slots','pairs_with_unconditional_gain','unsafe_guarded_frees')}
    for (r0,g0,l0),(r1,g1,l1) in product(states,repeat=2):
        merged=closure(r0|r1,tuple(a|b for a,b in zip(g0,g1)))
        p0,p1=guarded(r0,g0,r1,g1)
        f0,f1=ALL^p0,ALL^p1
        assert verify(r0,g0,p0,f0) and verify(r1,g1,p1,f1)
        m['state_pairs']+=1; m['world_object_slots']+=2*N
        m['exact_dead_slots']+=(ALL^l0).bit_count()+(ALL^l1).bit_count()
        m['union_dead_slots']+=2*(ALL^merged).bit_count()
        m['guarded_dead_slots']+=f0.bit_count()+f1.bit_count()
        gain=(f0&f1)&merged
        m['extra_unconditional_pair_object_slots']+=gain.bit_count()
        m['pairs_with_unconditional_gain']+=bool(gain)
        m['unsafe_guarded_frees']+=(f0&l0).bit_count()+(f1&l1).bit_count()
        assert (p0,p1)==(l0,l1)
    # Correlation witness: root A only in world 0, A->B only in world 1.
    g0=(0,0,0); g1=(2,0,0)
    assert guarded(1,g0,0,g1)==(1,0)
    assert closure(1,g1)==3
    # Cyclic graph A<->B, no roots; entire cycle safely reclaimed.
    assert verify(0,(2,1,0),0,3)
    assert not verify(1,(2,1,0),1,2) # missing edge obligation
    queries=cost=baseline=0
    for r,g,l in states:
        for target in range(N):
            if not (l>>target&1):
                queries+=1
                cost+=mincut_certificate(r,g,target)
                baseline+=N-r.bit_count()+len(EDGES)-sum(v.bit_count() for v in g)
    m['mincut_queries']=queries
    m['all_absent_edge_facts']=baseline
    m['minimum_cut_edge_facts']=cost
    m['individual_graph_states']=len(states)
    m['reachable_object_claims_rejected_for_all_candidate_sets']=rejected
    print(json.dumps(m,indent=2))
if __name__=='__main__': main()
