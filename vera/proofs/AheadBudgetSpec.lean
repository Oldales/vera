/-!
# Searching for streams early, without wearing out the addon

The phone looks up the first Continue Watching title and a pressed title a moment
early. Addons limit how often one connection may ask, so an early search is only
made while that addon's server has been asked rarely, and not for a while after it
said "too many requests". The page's own requests always go through; they count
here too. The Kotlin class `VeraAheadBudget` in `phone/net/VeraAheadBudget.kt`
mirrors this and `VeraAheadBudgetTest` checks the same cases.

One `State` is one server. Times only go forward.
-/

namespace AheadBudget

structure Limit where
  window : Nat
  most : Nat

structure Ask where
  at_ : Nat
  early : Bool

structure State where
  asks : List Ask
  /-- No early search before this moment. -/
  hold : Nat

def inWindow (w now : Nat) (a : Ask) : Bool := now < a.at_ + w

def count (l : Limit) (now : Nat) (asks : List Ask) : Nat :=
  (asks.filter (inWindow l.window now)).length

def earlyCount (l : Limit) (now : Nat) (asks : List Ask) : Nat :=
  count l now (asks.filter Ask.early)

/-- May an early search be made now? -/
def may (ls : List Limit) (s : State) (now : Nat) : Bool :=
  decide (s.hold ≤ now) && ls.all (fun l => decide (count l now s.asks < l.most))

inductive Event where
  /-- The page asks: never refused. -/
  | page
  /-- An early search is wanted. -/
  | early
  /-- The server said "too many requests": quiet for this long. -/
  | busy (wait : Nat)

def step (ls : List Limit) (s : State) (now : Nat) : Event → State
  | .page => { s with asks := ⟨now, false⟩ :: s.asks }
  | .early => if may ls s now then { s with asks := ⟨now, true⟩ :: s.asks } else s
  | .busy wait => { s with hold := max s.hold (now + wait) }

/-- States reached by events at times that never go back; `now` is the last one. -/
inductive Reach (ls : List Limit) : State → Nat → Prop
  | start : Reach ls ⟨[], 0⟩ 0
  | next {s now} (later : Nat) (h : now ≤ later) (e : Event) :
      Reach ls s now → Reach ls (step ls s later e) later

theorem count_later (l : Limit) {now later : Nat} (h : now ≤ later) (asks : List Ask) :
    count l later asks ≤ count l now asks := by
  unfold count
  induction asks with
  | nil => simp
  | cons a t ih =>
    simp only [List.filter_cons]
    by_cases h1 : inWindow l.window later a = true
    · have h2 : inWindow l.window now a = true := by
        simp only [inWindow, decide_eq_true_eq] at h1 ⊢
        omega
      simp [h1, h2, ih]
    · by_cases h2 : inWindow l.window now a = true
      · simp [h1, h2]; omega
      · simp [h1, h2, ih]

theorem early_le (l : Limit) (now : Nat) (asks : List Ask) :
    earlyCount l now asks ≤ count l now asks := by
  unfold earlyCount count
  exact (List.filter_sublist.filter _).length_le

/-- However it is used, a server gets at most `most` early searches in any `window`. -/
theorem never_over (ls : List Limit) {s : State} {now : Nat} (r : Reach ls s now)
    (l : Limit) (hl : l ∈ ls) : earlyCount l now s.asks ≤ l.most := by
  induction r with
  | start => simp [earlyCount, count]
  | @next s now later h e _ ih =>
    have old : earlyCount l later s.asks ≤ l.most := Nat.le_trans (count_later l h _) ih
    cases e with
    | page => simpa [step, earlyCount] using old
    | busy wait => simpa [step] using old
    | early =>
      by_cases hm : may ls s later = true
      · have hc : count l later s.asks < l.most := by
          simp only [may, Bool.and_eq_true, List.all_eq_true, decide_eq_true_eq] at hm
          exact hm.2 l hl
        have he := early_le l later s.asks
        simp only [step, hm, ite_true, earlyCount, count, List.filter_cons] at he hc ⊢
        split
        · simp only [List.length_cons]; omega
        · omega
      · simpa [step, hm] using old

/-- After "too many requests" there is no early search until the wait is over. -/
theorem quiet_after_busy (ls : List Limit) (s : State) (now wait later : Nat)
    (h : later < now + wait) : may ls (step ls s now (.busy wait)) later = false := by
  have : ¬ (max s.hold (now + wait) ≤ later) := by omega
  simp [may, step, this]

/-- Nothing shortens a wait. -/
theorem hold_stays (ls : List Limit) (s : State) (now : Nat) (e : Event) :
    s.hold ≤ (step ls s now e).hold := by
  cases e with
  | page => simp [step]
  | busy wait => simp only [step]; omega
  | early => simp only [step]; split <;> simp

/-- The page is never refused: its request is always made (and counted). -/
theorem page_always (ls : List Limit) (s : State) (now : Nat) :
    (step ls s now .page).asks = ⟨now, false⟩ :: s.asks := rfl

/-! ## Cases the test repeats (seconds) -/

private def limits : List Limit := [⟨60, 4⟩, ⟨3600, 20⟩]
private def asked (ts : List Nat) : State := ⟨ts.map (fun t => ⟨t, true⟩), 0⟩

example : may limits (asked [103, 102, 101]) 104 = true := by decide
example : may limits (asked [104, 103, 102, 101]) 105 = false := by decide
/-- A minute after the first of the four there is room again. -/
example : may limits (asked [104, 103, 102, 101]) 161 = true := by decide
example : may limits (step limits (asked []) 100 (.busy 600)) 699 = false := by decide
example : may limits (step limits (asked []) 100 (.busy 600)) 700 = true := by decide

end AheadBudget
