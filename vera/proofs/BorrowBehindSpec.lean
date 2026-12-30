/- Behind-buffer byte accounting (BorrowTrack.kt): trimming keeps `behindBytes ≤ maxBehind + slack` and never drops
   samples at or after `at`. -/
namespace BorrowBehind

/-! ## Behind-buffer byte accounting (`BorrowTrack.kt`) -/

/-- Each buffered sample carries its aligned payload size plus fixed object/array/slot overhead. -/
def sampleOverhead : Nat := 64

def sampleCost (payloadLen : Nat) : Nat := ((payloadLen + 7) / 8) * 8 + sampleOverhead

def totalBytes (costs : List Nat) : Nat := costs.sum

structure BehindState where
  costs : List Nat   -- per-sample accounted bytes, oldest first
  at_ : Nat          -- index of next sample the player reads (≤ costs.length)
  behindBytes : Nat  -- sum of costs[0..at_)
  deriving DecidableEq

/-- Exact invariant: `behindBytes` matches the sum of the first `at_` sample costs. -/
def behindInv (s : BehindState) : Prop :=
  s.at_ ≤ s.costs.length ∧ s.behindBytes = (s.costs.take s.at_).sum

/-- Drop oldest samples strictly before `at_` until `behindBytes ≤ maxBehind`. -/
def trimLoop (maxBehind : Nat) : List Nat → Nat → Nat → List Nat × Nat × Nat
  | [], at_, bytes => ([], at_, bytes)
  | c :: rest, 0, bytes => (c :: rest, 0, bytes)
  | c :: rest, at_ + 1, bytes =>
    if bytes ≤ maxBehind then (c :: rest, at_ + 1, bytes)
    else trimLoop maxBehind rest at_ (bytes - c)

def trim (maxBehind slack : Nat) (s : BehindState) : BehindState :=
  if s.behindBytes ≤ maxBehind + slack then s
  else
    let (cs, a, b) := trimLoop maxBehind s.costs s.at_ s.behindBytes
    ⟨cs, a, b⟩

/-- Forward samples (from index `at_` onward) are untouched by `trimLoop`. -/
theorem trimLoop_preserves_ahead (maxBehind : Nat) : ∀ (cs : List Nat) (at_ bytes : Nat),
    at_ ≤ cs.length →
    let r := trimLoop maxBehind cs at_ bytes
    r.1.drop r.2.1 = cs.drop at_ ∧ r.2.1 ≤ r.1.length
  | [], at_, bytes, hle => by
    have : at_ = 0 := by simp at hle; omega
    subst this; simp [trimLoop]
  | c :: rest, 0, bytes, _ => by simp [trimLoop]
  | c :: rest, at_ + 1, bytes, hle => by
    unfold trimLoop
    have hrest : at_ ≤ rest.length := by simp at hle; omega
    split
    · exact ⟨rfl, hle⟩
    · have ih := trimLoop_preserves_ahead maxBehind rest at_ (bytes - c) hrest
      simpa [List.drop_succ_cons] using ih

/-- When every sample is at most `maxBehind`, trimming keeps `behindBytes ≤ maxBehind` (assuming `behindInv`). -/
theorem trimLoop_bounds (maxBehind : Nat) : ∀ (cs : List Nat) (at_ bytes : Nat),
    bytes = (cs.take at_).sum →
    (∀ c ∈ cs.take at_, c ≤ maxBehind) →
    let r := trimLoop maxBehind cs at_ bytes
    r.2.2 ≤ maxBehind ∧ r.2.2 = (r.1.take r.2.1).sum
  | [], at_, bytes, hb, _ => by
    simp at hb; subst hb; simp [trimLoop]
  | c :: rest, 0, bytes, hb, _ => by
    simp at hb; subst hb; simp [trimLoop]
  | c :: rest, at_ + 1, bytes, hb, hall0 => by
    unfold trimLoop
    split
    · rename_i hle; exact ⟨hle, hb⟩
    · have hsum : (rest.take at_).sum = bytes - c := by
        simp [List.take_succ_cons] at hb
        omega
      have hall : ∀ x ∈ rest.take at_, x ≤ maxBehind := by
        intro x hx; apply hall0
        simp [List.take_succ_cons, hx]
      exact trimLoop_bounds maxBehind rest at_ (bytes - c) hsum.symm hall

theorem trim_preserves_ahead_and_bounds (maxBehind slack : Nat) (s : BehindState)
    (hinv : behindInv s) (hsmall : ∀ c ∈ s.costs.take s.at_, c ≤ maxBehind) :
    let t := trim maxBehind slack s
    t.behindBytes ≤ maxBehind + slack ∧ t.costs.drop t.at_ = s.costs.drop s.at_ ∧ behindInv t := by
  unfold trim
  split
  · rename_i hle; exact ⟨hle, rfl, hinv⟩
  · have ha := trimLoop_preserves_ahead maxBehind s.costs s.at_ s.behindBytes hinv.1
    have hb := trimLoop_bounds maxBehind s.costs s.at_ s.behindBytes hinv.2 hsmall
    refine ⟨Nat.le_trans hb.1 (Nat.le_add_right _ _), ha.1, ⟨ha.2, hb.2⟩⟩

end BorrowBehind
