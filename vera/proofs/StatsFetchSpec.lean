/-
  Vera Stats Fetch Queue Specification (Lean 4).
  The one queue every stats lookup goes through (import, re-classify, series merge, title facts, posters, L's TMDB
  lookups): at most 2 requests at once, at most 30 starts in any rolling minute, and no start while Home or Search is
  loading.

  1. The queue: `canStart`, one step per event. `starts` holds the start times, newest first, and must be saved.
  2. Limits: they hold in every state the queue can reach, whatever the clock does.
  3. It never gets stuck, and its history can be cut to the last minute. What someone waits for (a line just played, a
     page) goes ahead of what can take its time (import, re-classify).
  4. What breaks it: a history lost on a page reload.

  Check with:
    lean vera/proofs/StatsFetchSpec.lean
-/

namespace Vera.StatsFetch

-- ---------------------------------------------------------------------------
-- 1. The queue
-- ---------------------------------------------------------------------------

def maxAtOnce : Nat := 2
def maxPerMinute : Nat := 30
def minute : Nat := 60000          -- ms

structure State where
  waiting : List Nat               -- jobs, the first one is next
  inFlight : Nat
  starts : List Nat                -- start times, newest first
  loading : Bool                   -- Home or Search is loading
  deriving DecidableEq, Repr

/-- Starts still inside the last minute. A start "in the future" (the clock was set back) counts as well. -/
def recent (now : Nat) (starts : List Nat) : List Nat := starts.filter fun t => decide (now < t + minute)

def canStart (s : State) (now : Nat) : Bool :=
  !s.loading && !s.waiting.isEmpty && decide (s.inFlight < maxAtOnce) &&
    decide ((recent now s.starts).length < maxPerMinute)

inductive Event where
  | add (job at_ : Nat)            -- wherever it is put in the line (section 3)
  | pump (now : Nat)               -- try to start the first waiting job
  | finished                       -- an answer, an error or a timeout
  | loading (on : Bool)

def step (s : State) : Event → State
  | .add j n => { s with waiting := s.waiting.take n ++ j :: s.waiting.drop n }
  | .pump now =>
    if canStart s now then
      { s with waiting := s.waiting.tail, inFlight := s.inFlight + 1, starts := now :: s.starts }
    else s
  | .finished => { s with inFlight := s.inFlight - 1 }
  | .loading on => { s with loading := on }

def initial : State := ⟨[], 0, [], false⟩
def run (es : List Event) : State := es.foldl step initial

-- ---------------------------------------------------------------------------
-- 2. The limits
-- ---------------------------------------------------------------------------

/-- Starts inside the minute that begins at `w`. -/
def inWindow (w : Nat) (starts : List Nat) : Nat :=
  (starts.filter fun t => decide (w ≤ t) && decide (t < w + minute)).length

/-- Each start was allowed by the ones before it. -/
def Allowed : List Nat → Prop
  | [] => True
  | t :: ts => (recent t ts).length < maxPerMinute ∧ Allowed ts

theorem filter_le_filter (p q : Nat → Bool) (h : ∀ t, p t = true → q t = true) :
    ∀ l : List Nat, (l.filter p).length ≤ (l.filter q).length
  | [] => Nat.le_refl _
  | t :: ts => by
    have ih := filter_le_filter p q h ts
    cases hp : p t with
    | true => simp [hp, h t hp, ih]
    | false => cases hq : q t <;> simp [hp, hq] <;> omega

theorem window_bound (w : Nat) : ∀ ts, Allowed ts → inWindow w ts ≤ maxPerMinute
  | [], _ => Nat.zero_le _
  | t :: ts, h => by
    have ih := window_bound w ts h.2
    unfold inWindow at *
    cases hw : (decide (w ≤ t) && decide (t < w + minute)) with
    | false => simpa [List.filter_cons, hw] using ih
    | true =>
      simp only [List.filter_cons, hw, ite_true, List.length_cons]
      have hsub := filter_le_filter (fun u => decide (w ≤ u) && decide (u < w + minute))
        (fun u => decide (t < u + minute)) (by
          intro u hu
          simp only [Bool.and_eq_true, decide_eq_true_eq] at hw hu ⊢
          omega) ts
      have := h.1
      unfold recent at this
      omega

structure Good (s : State) : Prop where
  atOnce : s.inFlight ≤ maxAtOnce
  allowed : Allowed s.starts

theorem step_good (s : State) (e : Event) (h : Good s) : Good (step s e) := by
  cases e with
  | add j n => exact ⟨h.1, h.2⟩
  | loading on => exact ⟨h.1, h.2⟩
  | finished => exact ⟨by have := h.1; simp only [step]; omega, h.2⟩
  | pump now =>
    simp only [step]
    split
    · rename_i hc
      simp only [canStart, Bool.and_eq_true, decide_eq_true_eq] at hc
      exact ⟨by have := hc.1.2; simp only; omega, hc.2, h.2⟩
    · exact h

theorem run_good (es : List Event) : Good (run es) := by
  suffices ∀ (es : List Event) (s : State), Good s → Good (es.foldl step s) from this es _ ⟨Nat.zero_le _, trivial⟩
  intro es
  induction es with
  | nil => exact fun _ h => h
  | cons e es ih => exact fun s h => ih _ (step_good s e h)

/-- Never more than 2 at once. -/
theorem never_more_than_two (es : List Event) : (run es).inFlight ≤ 2 := (run_good es).1

/-- Never more than 30 starts in any minute, wherever that minute begins, even when the clock jumps. -/
theorem never_more_than_thirty (es : List Event) (w : Nat) : inWindow w (run es).starts ≤ 30 :=
  window_bound w _ (run_good es).2

/-- While Home or Search loads, nothing starts: no event but the end of the loading changes that. -/
theorem nothing_starts_while_loading (s : State) (h : s.loading = true) (e : Event) : (step s e).starts = s.starts := by
  cases e <;> simp [step, canStart, h]

theorem nothing_starts_all_through_loading (es : List Event) (s : State) (h : s.loading = true)
    (he : ∀ e ∈ es, e ≠ .loading false) : (es.foldl step s).starts = s.starts := by
  induction es generalizing s with
  | nil => rfl
  | cons e es ih =>
    simp only [List.foldl_cons]
    rw [ih (step s e) ?_ fun x hx => he x (List.mem_cons_of_mem _ hx)]
    · exact nothing_starts_while_loading s h e
    · cases e with
      | add j n => exact h
      | finished => exact h
      | pump now => simp [step, canStart, h]
      | loading on =>
        cases on with
        | true => rfl
        | false => exact absurd rfl (he _ List.mem_cons_self)

-- ---------------------------------------------------------------------------
-- 3. It moves on, and its history stays short
-- ---------------------------------------------------------------------------

/-- With a place free and nothing loading, a waiting job starts at the latest a minute after the last start. -/
theorem never_stuck (s : State) (now : Nat) (h1 : s.loading = false) (h2 : s.waiting ≠ [])
    (h3 : s.inFlight < maxAtOnce) (h4 : ∀ t ∈ s.starts, t + minute ≤ now) :
    (step s (.pump now)).waiting = s.waiting.tail ∧ (step s (.pump now)).starts = now :: s.starts := by
  have : recent now s.starts = [] := by
    unfold recent
    rw [List.filter_eq_nil_iff]
    intro t ht
    have := h4 t ht
    simp only [decide_eq_true_eq]; omega
  have hc : canStart s now = true := by
    simp [canStart, h1, h2, h3, this, maxPerMinute]
  simp [step, hc]

/-- Forgetting starts older than a minute changes no later decision (the clock not running back). -/
theorem old_starts_can_go (now later : Nat) (ts : List Nat) (h : now ≤ later) :
    recent later (recent now ts) = recent later ts := by
  unfold recent
  rw [List.filter_filter]
  apply List.filter_congr
  intro t _
  by_cases hl : later < t + minute
  · have : now < t + minute := by omega
    simp [hl, this]
  · simp [hl]

/-- A job and whether someone waits for it. Such a job goes behind the others like it, ahead of all the rest. -/
def place (j : Nat × Bool) (w : List (Nat × Bool)) : Nat := if j.2 then (w.filter (·.2)).length else w.length

def put (j : Nat × Bool) (w : List (Nat × Bool)) : List (Nat × Bool) := w.take (place j w) ++ j :: w.drop (place j w)

def InOrder (w : List (Nat × Bool)) : Prop := w = w.filter (·.2) ++ w.filter (!·.2)

theorem put_soon (j : Nat) (w : List (Nat × Bool)) (h : InOrder w) :
    put (j, true) w = (w.filter (·.2) ++ [(j, true)]) ++ w.filter (!·.2) := by
  unfold put place
  simp only [ite_true]
  have h1 : w.take (w.filter (·.2)).length = w.filter (·.2) := by
    conv => lhs; rw [h]
    simp
  have h2 : w.drop (w.filter (·.2)).length = w.filter (!·.2) := by
    conv => lhs; rw [h]
    simp
  rw [h1, h2]; simp

theorem put_later (j : Nat) (w : List (Nat × Bool)) : put (j, false) w = w ++ [(j, false)] := by
  simp [put, place]

/-- First come first served among each kind, and nothing that can wait is ever ahead of what can't. -/
theorem put_in_order (j : Nat × Bool) (w : List (Nat × Bool)) (h : InOrder w) : InOrder (put j w) := by
  obtain ⟨j, soon⟩ := j
  cases soon with
  | true =>
    rw [put_soon j w h]; unfold InOrder
    have none : w.filter (fun _ => false) = [] := by simp [List.filter_eq_nil_iff]
    simp [List.filter_append, List.filter_filter, none]
  | false =>
    rw [put_later]; unfold InOrder
    conv => lhs; rw [h]
    simp [List.filter_append]

theorem tail_in_order (w : List (Nat × Bool)) (h : InOrder w) : InOrder w.tail := by
  unfold InOrder at *
  cases w with
  | nil => rfl
  | cons j ts =>
    obtain ⟨j, soon⟩ := j
    cases soon with
    | true => simpa using h
    | false =>
      have hall : ts.filter (·.2) = [] := by
        cases hf : ts.filter (·.2) with
        | nil => rfl
        | cons a as =>
          have ha : a ∈ ts.filter (·.2) := by simp [hf]
          have hp : a.2 = true := (List.mem_filter.mp ha).2
          simp [hf] at h
          have := h.1
          rw [← this] at hp; simp at hp
      simp [hall] at h ⊢
      exact h

-- ---------------------------------------------------------------------------
-- 4. What breaks it
-- ---------------------------------------------------------------------------

def burst (from_ n : Nat) : List Event := (List.range n).flatMap fun i => [.add i i, .pump (from_ + i), .finished]

/-- 40 quick jobs: 30 start, 10 wait. -/
example : (run (burst 0 40)).starts.length = 30 ∧ (run (burst 0 40)).waiting.length = 10 := by decide +kernel

/-- The page reloads (WebView restart) and the start times were only in memory: 60 starts in one minute. They have to
    be saved with the queue. -/
example : inWindow 0 ((run (burst 1000 40)).starts ++ (run (burst 0 40)).starts) = 60 := by decide +kernel

/-- Saved, the reload changes nothing: requests cut off by it are no longer in flight, their starts still count. -/
def reload (s : State) : State := { s with inFlight := 0 }

theorem reload_good (s : State) (h : Good s) : Good (reload s) := ⟨Nat.zero_le _, h.2⟩

example : ((burst 1000 40).foldl step (reload (run (burst 0 40)))).starts.length = 30 := by decide +kernel

/-- The clock set back an hour: 30 starts lie in the future and hold the queue until the clock has caught up. So a saved
    start later than now should be dropped (or the queue use a clock that only runs forward). -/
example : canStart { (run (burst 3700000 30)) with waiting := [1] } 100000 = false ∧
    canStart { (run (burst 3700000 30)) with waiting := [1] } 3760029 = true := by decide +kernel

end Vera.StatsFetch
