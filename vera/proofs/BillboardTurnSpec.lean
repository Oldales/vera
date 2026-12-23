/-
Home's billboard turning by itself (VeraBillboardPick.kt `billboardTurnWait`, VeraBillboard.kt's rotation effect).

A phone left on Home once kept asking the page for the rotation setting for days: the loop ran while the app was in the
background, and with "Don't rotate" on it woke every 5 seconds only to ask again. The rule now: the card either waits a
real number of seconds and turns, or sleeps until something it depends on changes. It sleeps with no timer at all.

* `turns`  — nothing holds the card still (`billboardTurns`: focus, a sheet, animations off, the viewer's Pause)
* `slides` — how many titles there are
* `raw`    — the saved setting in seconds, 0 for "Don't rotate"
* `resume` — "Don't rotate" resumed for this visit
* `last`   — the last setting above 0 seen on this visit, 0 when there was none
* `shown`  — Home is on screen (the lifecycle is STARTED)
-/

structure Card where
  turns : Bool
  slides : Nat
  raw : Nat
  resume : Bool
  last : Nat
  shown : Bool

/-- `billboardEffectiveInterval` -/
def interval (raw : Nat) (resume : Bool) (last : Nat) : Nat :=
  if raw > 0 then raw else if resume then (if last > 0 then last else 9) else 0

/-- `billboardTurnWait`: the seconds to wait before the next title; none: nothing to wait for. -/
def turnWait (c : Card) : Option Nat :=
  if c.turns && decide (c.slides > 1) && decide (interval c.raw c.resume c.last > 0) then
    some (interval c.raw c.resume c.last)
  else none

/-- The timer the card holds: only while Home is on screen (`repeatOnLifecycle`). -/
def timer (c : Card) : Option Nat := if c.shown then turnWait c else none

/-- How often the card can wake by itself in `secs` seconds. -/
def wakes (c : Card) (secs : Nat) : Nat :=
  match timer c with
  | none => 0
  | some w => secs / w

/-- Off screen, the card never wakes, however long the app stays there. -/
theorem hidden_never_wakes (c : Card) (secs : Nat) (h : c.shown = false) : wakes c secs = 0 := by
  simp [wakes, timer, h]

/-- "Don't rotate", not resumed: no timer, so no waking to look again. -/
theorem off_never_wakes (c : Card) (secs : Nat) (h : c.raw = 0) (r : c.resume = false) :
    wakes c secs = 0 := by
  simp [wakes, timer, turnWait, interval, h, r]

/-- Held still, or one title or none: no timer. -/
theorem still_never_wakes (c : Card) (secs : Nat) (h : c.turns = false ∨ c.slides ≤ 1) :
    wakes c secs = 0 := by
  rcases h with h | h
  · simp [wakes, timer, turnWait, h]
  · have : ¬ c.slides > 1 := by omega
    simp [wakes, timer, turnWait, this]

/-- A timer is never 0 seconds: the loop can't spin. -/
theorem wait_positive (c : Card) (w : Nat) (h : turnWait c = some w) : 0 < w := by
  unfold turnWait at h
  split at h
  · rename_i hc
    simp only [Bool.and_eq_true, decide_eq_true_eq] at hc
    simp only [Option.some.injEq] at h
    omega
  · simp at h

/-- It still turns when it should: on screen, free to turn, two titles or more, a setting above 0, at that setting. -/
theorem turns_at_the_setting (c : Card) (t : c.turns = true) (s : 1 < c.slides) (r : 0 < c.raw)
    (v : c.shown = true) : timer c = some c.raw := by
  simp [timer, turnWait, interval, t, s, r, v]

/-- Resumed for this visit with "Don't rotate" saved: it turns, at the last setting seen or 9 seconds. -/
theorem resumed_turns (c : Card) (t : c.turns = true) (s : 1 < c.slides) (r : c.raw = 0)
    (m : c.resume = true) (v : c.shown = true) :
    timer c = some (if c.last > 0 then c.last else 9) := by
  by_cases l : c.last > 0 <;> simp [timer, turnWait, interval, t, s, r, m, v, l]
