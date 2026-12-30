/-!
# Which titles are fetched ahead, and when

While posters are on screen the phone fetches their title pages ahead, `parallel` at a time. A finger on a poster is
often a page about to open, so that title starts at once, however many are going. But a finger is also how every
scroll starts, so there is only one place more than `parallel`: the next title under a finger takes it, and the one
that had it goes back to the queue. The Kotlin class `VeraPrefetchQueue` mirrors this, and `VeraPrefetchQueueTest`
checks the same cases.
-/

namespace PrefetchQueue

structure State where
  /-- on screen, not started yet -/
  waiting : Nat
  going : Nat
  deriving DecidableEq, Repr

inductive Event
  | seen   -- a card has been on screen long enough
  | press  -- a finger on a card that isn't going yet
  | done   -- one of those going is ready
  deriving DecidableEq, Repr

/-- The next one in the queue goes when fewer than `parallel` are going. -/
def fill (n : Nat) (s : State) : State :=
  if 0 < s.waiting ∧ s.going < n then ⟨s.waiting - 1, s.going + 1⟩ else s

/-- A title under a finger goes at once. Only when one more than `parallel` are going already does another make way. -/
def press (n : Nat) (s : State) : State :=
  if s.going ≤ n then { s with going := s.going + 1 } else { s with waiting := s.waiting + 1 }

def step (n : Nat) (s : State) : Event → State
  | .seen => fill n { s with waiting := s.waiting + 1 }
  | .press => press n s
  | .done => fill n { s with going := s.going - 1 }

def run (n : Nat) (s : State) (es : List Event) : State := es.foldl (step n) s

/-- A press loses nothing: the titles going and waiting are the ones before and the pressed one. -/
theorem press_loses_nothing (n : Nat) (s : State) :
    (press n s).going + (press n s).waiting = s.going + s.waiting + 1 := by
  unfold press; split <;> simp only <;> omega

/-- Nothing makes way while there is still room for the pressed one. -/
theorem no_needless_stop (n : Nat) (s : State) (h : s.going ≤ n) : (press n s).waiting = s.waiting := by
  simp [press, h]

theorem step_going (n : Nat) (s : State) (e : Event) (h : s.going ≤ n + 1) : (step n s e).going ≤ n + 1 := by
  cases e <;> simp only [step, fill, press] <;> split <;> simp only <;> omega

/-- However many posters are touched, one title more than usual at most. -/
theorem one_more_at_most (n : Nat) (es : List Event) (s : State) (h : s.going ≤ n + 1) : (run n s es).going ≤ n + 1 := by
  induction es generalizing s with
  | nil => exact h
  | cons e es ih => exact ih (step n s e) (step_going n s e h)

/-- Level-aware completion: `Seen < Likely < Pressed`. Finishing at `Seen` (e.g. About + pictures on Wi-Fi)
    still permits a later `Likely` or `Pressed` request to run once more for heavier work (addon meta, static
    shards, TMDB More Like This bundle), while the same or lower level never repeats. -/
inductive Level where
  | seen
  | likely
  | pressed
  deriving DecidableEq, Repr

def levelRank : Level → Nat
  | .seen => 0
  | .likely => 1
  | .pressed => 2

def canRunLevel (completed : Option Level) (completedLikely : Bool) (requested : Level) (wantLikely : Bool) : Bool :=
  match completed with
  | none => true
  | some done => decide (levelRank done < levelRank requested) || (wantLikely && !completedLikely)

theorem higher_level_reruns_after_seen :
    canRunLevel (some .seen) false .likely true = true ∧
    canRunLevel (some .seen) false .pressed false = true := by
  decide

theorem higher_level_reruns_after_likely :
    canRunLevel (some .likely) true .pressed true = true := by
  decide

theorem likely_reruns_after_pressed_when_not_yet_likely :
    canRunLevel (some .pressed) false .pressed true = true := by
  decide

theorem same_or_lower_level_never_repeats (done req : Level) (doneLikely reqLikely : Bool)
    (h : levelRank req ≤ levelRank done) (hl : reqLikely = true → doneLikely = true) :
    canRunLevel (some done) doneLikely req reqLikely = false := by
  cases reqLikely
  · simp [canRunLevel, Nat.not_lt.mpr h]
  · simp [canRunLevel, Nat.not_lt.mpr h, hl rfl]

/-- Provisional hero pick invariant: final candidates are `wide ++ tvdb ++ narrow`.
    If a wide candidate `p` is the first element of `wide` that is distinct from the card (`distinct p = true`),
    then `p` is also the first distinct element of the full final list `wide ++ tvdb ++ narrow`.
    Therefore caching a confirmed-distinct provisional pick from `wide` never locks in a worse poster than
    waiting for TVDB. -/
theorem provisional_wide_prefix_is_first_in_full {α : Type}
    (distinct : α → Bool) (wide tvdb narrow : List α) (p : α)
    (h : wide.find? distinct = some p) :
    (wide ++ tvdb ++ narrow).find? distinct = some p := by
  rw [List.append_assoc, List.find?_append, h]
  rfl

end PrefetchQueue
