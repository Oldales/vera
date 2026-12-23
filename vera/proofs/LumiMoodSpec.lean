/- Lumi's Happy, Irritated and Sad faces on the loading screens (`LumiMoodFace.kt`).
   A poke cycles Happy → Irritated → Sad → Happy. Each mood eases in and out on the guide's own times. -/
namespace LumiMood

inductive Reaction | awe | happy | irritated | sad
  deriving DecidableEq

def poke : Reaction → Reaction
  | .awe => .happy
  | .happy => .irritated
  | .irritated => .sad
  | .sad => .happy

/-- A poke always brings a mood, so while one leaves for another there is always one arriving to take over. -/
theorem pokeNeverRests (r : Reaction) : poke r ≠ .awe := by
  cases r <;> simp [poke]

/-- When a mood takes over, the others keep `held` between them and give way as it arrives, and it starts from what was
    left of its own last visit (`left`). `come` is how far it has come since it took over. Weights are out of `one`,
    so products are out of `one * one`. -/
def drawn (one held left come : Nat) : Nat := held * (one - come) + (left * (one - come) + one * come)

theorem split (one come : Nat) (s : come ≤ one) : one * (one - come) + one * come = one * one := by
  rw [← Nat.mul_add, Nat.sub_add_cancel s]

/-- Together the three moods never draw more than one whole face, however fast the pokes come. -/
theorem neverMoreThanOneFace (one held left come : Nat) (h : held + left ≤ one) (s : come ≤ one) :
    drawn one held left come ≤ one * one := by
  have a := Nat.mul_le_mul_right (one - come) h
  have b := split one come s
  rw [Nat.add_mul] at a
  unfold drawn
  omega

/-- A settled mood turns straight into the next one: the resting face never shows on the way. -/
theorem noRestBetween (one held left come : Nat) (h : held + left = one) (s : come ≤ one) :
    drawn one held left come = one * one := by
  have b := split one come s
  have c : held * (one - come) + left * (one - come) = one * (one - come) := by rw [← Nat.add_mul, h]
  unfold drawn
  omega

/-- The hand-over starts exactly where the faces were, so nothing jumps on the poke, and ends on one whole mood. -/
theorem startsWhereItWas (one held left : Nat) : drawn one held left 0 = (held + left) * one := by
  simp [drawn, Nat.add_mul]

theorem endsOnTheMood (one held left : Nat) : drawn one held left one = one * one := by
  simp [drawn]

/-- During an entrance Lumi's own movement (gaze, lean, mood) blends in by `script`, which only the clock moves. A touch
    or a mood brings it in early through `touch`, which moves at most `step` a frame either way. -/
def toward (touch goal step : Int) : Int :=
  if touch < goal then min (touch + step) goal else max (touch - step) goal

def live (script touch : Int) : Int := max script touch

theorem touchNeverJumps (script touch goal step : Int) (h : 0 ≤ step) :
    live script (toward touch goal step) ≤ live script touch + step ∧
      live script touch - step ≤ live script (toward touch goal step) := by
  unfold live toward
  split <;> omega

/-- Once the entrance is over, touches change nothing here. -/
theorem settledStaysLive (touch one : Int) (h : touch ≤ one) : live one touch = one := by
  unfold live
  omega

/-- A blink (ms): down in 60, shut for 24, open again by 190. -/
inductive Lid | closing | shut | opening | done
  deriving DecidableEq

def blink (ms : Nat) : Lid :=
  if ms < 60 then .closing else if ms < 84 then .shut else if ms < 190 then .opening else .done

theorem blinkAlwaysEnds (ms : Nat) (late : 190 ≤ ms) : blink ms = .done := by
  unfold blink
  split <;> first | omega | skip
  split <;> first | omega | skip
  split <;> first | omega | rfl

/-- No new blink starts in Happy, whose eyes are already shut, but one under way still finishes. -/
def mayStart (r : Reaction) : Bool := r ≠ .happy

theorem happyStartsNone : mayStart .happy = false := by decide

end LumiMood
