/-!
# Home failure state ("Couldn't reach your addons")

Phone Home replaces its endless loading rows with a failure screen when the
addons do not answer. This spec fixes when that screen shows and clears; the
Kotlin reducer `HomeFailure` in `phone/ui/home/VeraHomeFailure.kt` mirrors it
and `VeraHomeFailureTest` checks the same cases.

* `since`  — when the current wait started (Home opened, or Try again pressed).
* `armed`  — whether an "every catalog row failed" snapshot may show the screen
  at once. Try again disarms it: the old rows still say "failed" until the
  reload marks them loading again, and that stale snapshot must not bring the
  screen straight back. Seeing any snapshot that is not all-failed re-arms it.

The screen shows only while nothing has loaded, and then either when every
catalog row failed (armed) or when the wait reached 15 s.
-/

namespace HomeFailure

/-- How long Home waits with nothing loaded before giving up, in ms. -/
def wait : Nat := 15000

structure State where
  armed : Bool
  since : Nat
deriving Repr, DecidableEq

/-- Home opened (or a new viewer's Home started) at `now`. -/
def start (now : Nat) : State := { armed := true, since := now }

/-- A new snapshot of the rows arrived. -/
def observe (s : State) (allFailed : Bool) : State :=
  if allFailed then s else { s with armed := true }

/-- Try again pressed at `now`. -/
def retry (_ : State) (now : Nat) : State := { armed := false, since := now }

/-- Whether the failure screen shows at `now`. -/
def shows (s : State) (now : Nat) (allFailed anyLoaded : Bool) : Bool :=
  !anyLoaded && (decide (s.since + wait ≤ now) || (s.armed && allFailed))

/-- Anything loaded hides the failure screen, whatever else is true. -/
theorem loaded_never_shows (s : State) (now : Nat) (af : Bool) :
    shows s now af true = false := by
  simp [shows]

/-- Every row failing on first load shows the screen at once. -/
theorem all_failed_shows_at_start (t now : Nat) :
    shows (start t) now true false = true := by
  simp [shows, start]

/-- Nothing loaded for the whole wait shows the screen, failed or not. -/
theorem timeout_shows (s : State) (now : Nat) (af : Bool)
    (h : s.since + wait ≤ now) :
    shows s now af false = true := by
  simp [shows, h]

/-- Before the wait ends, rows that are still loading never show it. -/
theorem loading_waits (s : State) (now : Nat) (h : now < s.since + wait) :
    shows s now false false = false := by
  have h' : ¬ (s.since + wait ≤ now) := by omega
  simp [shows, h']

/-- Try again hides the screen at the moment it is pressed. -/
theorem retry_hides_at_once (s : State) (t : Nat) (af al : Bool) :
    shows (retry s t) t af al = false := by
  have h : ¬ (t + wait ≤ t) := by unfold wait; omega
  cases af <;> cases al <;> simp [shows, retry, h]

/-- After Try again, a stale all-failed snapshot does not bring the screen
back before the wait ends. -/
theorem stale_failure_waits (s : State) (t now : Nat) (h : now < t + wait) :
    shows (retry s t) now true false = false := by
  have h' : ¬ (t + wait ≤ now) := by omega
  simp [shows, retry, h']

/-- Once the reload is seen loading, a second all-failed snapshot shows the
screen again at once. -/
theorem rearmed_failure_shows (s : State) (t now : Nat) :
    shows (observe (retry s t) false) now true false = true := by
  simp [shows, observe, retry]

/-- A failed retry with nothing loaded still shows the screen when its own
wait runs out. -/
theorem retry_then_timeout_shows (s : State) (t now : Nat) (af : Bool)
    (h : t + wait ≤ now) :
    shows (retry s t) now af false = true := by
  simp [shows, retry, h]

/-- Snapshots never move the wait's start. -/
theorem observe_keeps_since (s : State) (af : Bool) :
    (observe s af).since = s.since := by
  cases af <;> simp [observe]

/-- Only Try again disarms: snapshots never do. -/
theorem observe_keeps_armed (s : State) (af : Bool) (h : s.armed = true) :
    (observe s af).armed = true := by
  cases af <;> simp [observe, h]

/-- Once shown, the screen stays while time passes and nothing loads. -/
theorem shows_stays (s : State) (now later : Nat) (af : Bool)
    (h : shows s now af false = true) (hl : now ≤ later) :
    shows s later af false = true := by
  unfold shows at h ⊢
  by_cases hw : s.since + wait ≤ now
  · have : s.since + wait ≤ later := by omega
    simp [this]
  · simp [hw] at h
    simp [h]

end HomeFailure
