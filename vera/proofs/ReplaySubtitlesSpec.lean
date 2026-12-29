/- The window follows media position. A file can arrive only for its own still-open replay. -/
namespace ReplaySubtitles

structure Window where
  returnAt : Nat
  ticket : Nat

structure State where
  window : Option Window := none
  serial : Nat := 0

def jump (s : State) (enabled casting subtitlesOn hasTrack : Bool) (fromMs toMs : Nat) : State :=
  if !enabled || casting || fromMs ≤ toMs then s
  else match s.window with
  | some w => { s with window := some { w with returnAt := max w.returnAt fromMs } }
  | none =>
    if subtitlesOn || !hasTrack then s
    else ⟨some ⟨fromMs, s.serial + 1⟩, s.serial + 1⟩

def clear (s : State) : State := { s with window := none }

def position (s : State) (ms : Nat) : State :=
  match s.window with
  | none => s
  | some w => if w.returnAt ≤ ms then clear s else s

def accepts (s : State) (ticket ms : Nat) : Bool :=
  match s.window with
  | none => false
  | some w => w.ticket == ticket && ms < w.returnAt

theorem alreadyOn (serial fromMs toMs : Nat) (enabled casting available : Bool) :
    (jump ⟨none, serial⟩ enabled casting true available fromMs toMs).window = none := by
  simp [jump]

theorem repeatsKeepFurthest (w : Window) (serial fromMs toMs : Nat) (prior : toMs < fromMs) :
    (jump ⟨some w, serial⟩ true false true false fromMs toMs).window =
      some { w with returnAt := max w.returnAt fromMs } := by
  simp [jump, Nat.not_le.mpr prior]

theorem pausedBelowReturn (w : Window) (serial ms : Nat) (below : ms < w.returnAt) :
    position ⟨some w, serial⟩ ms = ⟨some w, serial⟩ := by
  simp [position, Nat.not_le.mpr below]

theorem atOrPastReturn (w : Window) (serial ms ticket : Nat) (reached : w.returnAt ≤ ms) :
    (position ⟨some w, serial⟩ ms).window = none ∧
      accepts ⟨some w, serial⟩ ticket ms = false := by
  simp [position, clear, accepts, reached, Nat.not_lt.mpr reached]

theorem manualOrCloseDiscardsArrival (s : State) (ticket ms : Nat) :
    accepts (clear s) ticket ms = false := by rfl

theorem newWindowDiscardsOldArrival (serial fromMs toMs ms : Nat) (prior : toMs < fromMs) :
    accepts (jump (clear ⟨some ⟨fromMs, serial⟩, serial⟩) true false false true fromMs toMs)
      serial ms = false := by
  simp [accepts, jump, clear, Nat.not_le.mpr prior, Nat.succ_ne_self]

end ReplaySubtitles
