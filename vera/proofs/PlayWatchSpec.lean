/-
  The computer's player watch (`vera/proofs/PlayWatchSpec.lean`, implemented by `vera/picker/play-watch.js`)

  Once a second the page looks at the player after a Play and answers one of:
    wait, left, played, failed, dropped.

  1. `played` needs 10 s of video that really went by: each look adds at most the time since the last look, so a
     seek or a resume far into the film never counts as watching.
  2. `failed` (the next stream may take over) only before the video got going (2 s) and within 2 minutes of Play;
     an error after that is `dropped` (written down as a brief failure, the viewer keeps the error in front of them).
  3. An error has to stay for more than 5 s.
  4. Leaving the player always ends the watch, whatever else is on the screen.
-/

namespace PlayWatchSpec

def PLAYED_MS : Nat := 10000
def BEGUN_MS : Nat := 2000
def ERROR_MS : Nat := 5000
def TAKEOVER_MS : Nat := 120000

inductive Answer where
  | wait | left | played | failed | dropped
  deriving DecidableEq, Repr

structure Watch where
  sinceStart : Nat
  played : Nat
  errorFor : Option Nat
  deriving DecidableEq, Repr

structure Look where
  onPlayer : Bool
  /-- how far the video's clock moved since the last look (0 when it stood still or went back) -/
  moved : Nat
  /-- how long ago the last look was -/
  elapsed : Nat
  error : Bool
  deriving DecidableEq, Repr

def fresh : Watch := { sinceStart := 0, played := 0, errorFor := none }

def step (w : Watch) (l : Look) : Watch :=
  { sinceStart := w.sinceStart + l.elapsed
    played := w.played + min l.moved l.elapsed
    errorFor := if l.error then some (match w.errorFor with | some t => t + l.elapsed | none => 0) else none }

def answer (onPlayer : Bool) (w : Watch) : Answer :=
  if !onPlayer then .left
  else if w.played ≥ PLAYED_MS then .played
  else match w.errorFor with
    | some t =>
      if t > ERROR_MS then
        if w.played < BEGUN_MS ∧ w.sinceStart ≤ TAKEOVER_MS then .failed else .dropped
      else .wait
    | none => .wait

theorem leaving_always_ends (w : Watch) : answer false w = .left := by
  simp [answer]

/-- One look never adds more than the time that went by: a seek isn't watching. -/
theorem look_adds_at_most_elapsed (w : Watch) (l : Look) :
    (step w l).played ≤ w.played + l.elapsed := by
  simp only [step]
  omega

def run (w : Watch) : List Look → Watch
  | [] => w
  | l :: ls => run (step w l) ls

theorem played_within_time (ls : List Look) (w : Watch) (h : w.played ≤ w.sinceStart) :
    (run w ls).played ≤ (run w ls).sinceStart := by
  induction ls generalizing w with
  | nil => simpa [run] using h
  | cons l ls ih =>
    apply ih
    simp only [step]
    omega

/-- A stream is only remembered as played 10 s or more after Play. -/
theorem played_needs_ten_seconds (ls : List Look) (p : Bool)
    (h : answer p (run fresh ls) = .played) : PLAYED_MS ≤ (run fresh ls).sinceStart := by
  have hw := played_within_time ls fresh (by simp [fresh])
  have hp : PLAYED_MS ≤ (run fresh ls).played := by
    unfold answer at h
    split at h
    · cases h
    · split at h
      · assumption
      · split at h
        · split at h
          · split at h <;> cases h
          · cases h
        · cases h
  omega

/-- The next stream only takes over from one that never got going, soon after Play, with its error still up. -/
theorem failed_only_before_it_began (p : Bool) (w : Watch) (h : answer p w = .failed) :
    w.played < BEGUN_MS ∧ w.sinceStart ≤ TAKEOVER_MS ∧ ∃ t, w.errorFor = some t ∧ t > ERROR_MS := by
  unfold answer at h
  split at h
  · cases h
  · split at h
    · cases h
    · split at h
      · rename_i t ht
        split at h
        · split at h
          · rename_i h5 hb
            exact ⟨hb.1, hb.2, t, ht, h5⟩
          · cases h
        · cases h
      · cases h

/-- An error that goes away starts again from nothing. -/
theorem cleared_error_forgets (w : Watch) (l : Look) (h : l.error = false) :
    (step w l).errorFor = none := by
  simp [step, h]

end PlayWatchSpec
