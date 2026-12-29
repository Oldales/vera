/- Behind-buffer byte accounting (BorrowTrack.kt) and local file-facts store (VeraFileFacts.kt).
   Proves:
   1. Behind-buffer trimming keeps `behindBytes ≤ maxBehind + slack` and never drops samples at or after `at`.
   2. Only a verified `"clean"` verdict without adult flags is ever recorded; adult and unknown/legacy titles are untouched.
   3. Clearing bumps the generation counter and empties the store; any in-flight write holding an older generation is ignored.
   4. Clearing is idempotent.
   5. A size mismatch drops the stored fact instead of returning stale metadata. -/
namespace FileFacts

/-! ## 1. Behind-buffer byte accounting (`BorrowTrack.kt`) -/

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

/-! ## 2. Local file-facts store (`VeraFileFacts.kt`) -/

inductive AdultClass | clean | adult | legacy deriving DecidableEq

/-- Mirrors `VeraFileFacts.mayRecord`: only a proven `"clean"` verdict with no adult flags may be stored. -/
def mayRecord (cls : AdultClass) (adultAllowed : Bool) (adultTitleNonEmpty : Bool) : Bool :=
  decide (cls = .clean) && !adultAllowed && !adultTitleNonEmpty

structure Fact where
  key : Nat
  sizeBytes : Nat
  durationMs : Nat
  deriving DecidableEq

structure Store where
  gen : Nat := 0
  entries : List Fact := []
  deriving DecidableEq

def removeKey (k : Nat) (l : List Fact) : List Fact := l.filter fun f => f.key != k

def upsert (f : Fact) (l : List Fact) : List Fact := f :: removeKey f.key l

/-- Background write commits only when its captured generation still matches the store and the title is clean. -/
def record (s : Store) (capturedGen : Nat) (cls : AdultClass) (adultAllowed adultTitleNonEmpty : Bool) (f : Fact) : Store :=
  if capturedGen != s.gen then s
  else if !mayRecord cls adultAllowed adultTitleNonEmpty then s
  else { s with entries := upsert f s.entries }

def clearAll (s : Store) : Store := { gen := s.gen + 1, entries := [] }

/-- Lookup returns a fact only when key and size match; a size mismatch drops the stale entry. -/
def lookup (s : Store) (k sizeBytes : Nat) : Option Fact × Store :=
  match s.entries.find? fun f => f.key == k with
  | none => (none, s)
  | some f =>
    if f.sizeBytes == sizeBytes then (some f, s)
    else (none, { s with entries := removeKey k s.entries })

theorem adult_never_recorded (s : Store) (g : Nat) (allowed nonEmpty : Bool) (f : Fact) :
    record s g .adult allowed nonEmpty f = s := by
  simp [record, mayRecord]

theorem legacy_never_recorded (s : Store) (g : Nat) (allowed nonEmpty : Bool) (f : Fact) :
    record s g .legacy allowed nonEmpty f = s := by
  simp [record, mayRecord]

theorem adult_flag_never_recorded (s : Store) (g : Nat) (cls : AdultClass) (nonEmpty : Bool) (f : Fact) :
    record s g cls true nonEmpty f = s := by
  simp [record, mayRecord]

theorem adult_title_never_recorded (s : Store) (g : Nat) (cls : AdultClass) (allowed : Bool) (f : Fact) :
    record s g cls allowed true f = s := by
  simp [record, mayRecord]

theorem clear_bumps_generation_and_empties (s : Store) :
    (clearAll s).gen = s.gen + 1 ∧ (clearAll s).entries = [] := ⟨rfl, rfl⟩

/-- Any in-flight write started before `clearAll` is dropped and cannot resurrect deleted facts. -/
theorem stale_write_ignored (s : Store) (capturedGen : Nat) (h : capturedGen ≤ s.gen)
    (cls : AdultClass) (allowed nonEmpty : Bool) (f : Fact) :
    record (clearAll s) capturedGen cls allowed nonEmpty f = clearAll s := by
  have hne : (capturedGen != (clearAll s).gen) = true := by
    simp [clearAll]; omega
  simp [record, hne]

/-- Clearing twice leaves the store empty, just like clearing once. -/
theorem delete_is_idempotent (s : Store) :
    (clearAll (clearAll s)).entries = (clearAll s).entries := rfl

theorem size_mismatch_drops_fact (s : Store) (f : Fact) (sizeBytes : Nat)
    (hfind : (s.entries.find? fun x => x.key == f.key) = some f)
    (hne : f.sizeBytes ≠ sizeBytes) :
    let (res, s') := lookup s f.key sizeBytes
    res = none ∧ ∀ x ∈ s'.entries, x.key ≠ f.key := by
  have hne' : (f.sizeBytes == sizeBytes) = false := beq_false_of_ne hne
  simp only [lookup, hfind, hne', Bool.false_eq_true, ite_false]
  refine ⟨trivial, ?_⟩
  intro x hx
  simp only [removeKey, List.mem_filter, bne_iff_ne, ne_eq] at hx
  exact hx.2

end FileFacts
