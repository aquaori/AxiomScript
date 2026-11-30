import Lean
/- Abstract obligations for disjoint batch IO and region-owned list map.
   These are model-level lemmas, not verification of the C/LLVM emitter. -/
namespace NativeSDK
theorem rowIndexBound (row rows arity field : Nat)
    (hr : row < rows) (hf : field < arity) :
    row * arity + field < rows * arity := by
  have h : row + 1 ≤ rows := by omega
  have hm := Nat.mul_le_mul_right arity h
  rw [Nat.add_mul, Nat.one_mul] at hm
  omega
theorem disjointAccess (a b n m i j : Nat)
    (h : a + n ≤ b ∨ b + m ≤ a) (hi : i < n) (hj : j < m) :
    a + i ≠ b + j := by
  rcases h with h | h <;> omega
def setAt (a : Nat → α) (i : Nat) (v : α) : Nat → α :=
  fun j => if j = i then v else a j
theorem disjointWrite (a : Nat → α) (i j : Nat) (v : α) (h : j ≠ i) :
    setAt a i v j = a j := by simp [setAt, h]
def lookup (eq : α → α → Bool) (k : α) (xs : List (α × Option β)) : Option β :=
  match xs with
  | [] => none
  | (key, value) :: tail => if eq key k then value else lookup eq k tail
theorem insertLookup (eq : α → α → Bool) (k : α) (v : β)
    (xs : List (α × Option β)) (h : eq k k = true) :
    lookup eq k ((k, some v) :: xs) = some v := by simp [lookup, h]
theorem tombstoneLookup (eq : α → α → Bool) (k : α)
    (xs : List (α × Option β)) (h : eq k k = true) :
    lookup eq k ((k, none) :: xs) = none := by simp [lookup, h]
theorem otherKeyUnaffected (eq : α → α → Bool) (k j : α)
    (v : Option β) (xs : List (α × Option β)) (h : eq k j = false) :
    lookup eq j ((k, v) :: xs) = lookup eq j xs := by simp [lookup, h]
end NativeSDK
