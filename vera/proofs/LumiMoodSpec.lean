/- Lumi's Irritated and Sad faces on the loading screens (`LumiMoodFace.kt`).
   A poke cycles Happy → Irritated → Sad → Happy. Each mood eases in and out on the guide's own times. -/
namespace LumiMood

inductive Reaction | awe | happy | irritated | sad
  deriving DecidableEq

def poke : Reaction → Reaction
  | .awe => .happy
  | .happy => .irritated
  | .irritated => .sad
  | .sad => .happy

inductive Mood | irritated | sad
  deriving DecidableEq

/-- The mood a reaction eases toward. Every other mood eases out. -/
def target : Reaction → Option Mood
  | .irritated => some .irritated
  | .sad => some .sad
  | _ => none

/-- Happy drops both moods' lids and mouths at once, so they never cut its Delight arcs. The face's height eases. -/
def clears (r : Reaction) : Bool := r = .happy

/-- Irritated always starts with no other mood's lids or mouth. Only the height can still be easing back. -/
theorem irritatedStartsClear (r : Reaction) (h : target (poke r) = some .irritated) : clears r = true := by
  cases r <;> simp_all [poke, target, clears]

theorem sadFollowsIrritated (r : Reaction) (h : target (poke r) = some .sad) : r = .irritated := by
  cases r <;> simp_all [poke, target]

/-- Irritated keeps `held` of a whole face when Sad starts, and gives way as Sad arrives. `sad` is how far Sad has come
    since it took over. Weights are out of `one`, so products are out of `one * one`. Together the two never draw more
    than one whole face. -/
theorem handOver (one held sad : Nat) (h : held ≤ one) (s : sad ≤ one) :
    held * (one - sad) + sad * one ≤ one * one := by
  have a := Nat.mul_le_mul_right (one - sad) h
  have b : one * (one - sad) + one * sad = one * one := by
    rw [← Nat.mul_add, Nat.sub_add_cancel s]
  have c := Nat.mul_comm sad one
  omega

/-- A settled Irritated turns straight into Sad: no part of the resting smile shows on the way. -/
theorem noSmileBetween (one sad : Nat) (s : sad ≤ one) : one * (one - sad) + sad * one = one * one := by
  rw [Nat.mul_comm sad one, ← Nat.mul_add, Nat.sub_add_cancel s]

/-- Quick pokes can bring Sad back while `left` of its own height is still easing out. The height starts the hand-over
    exactly where it was (`held + left`) and ends on one whole Sad. -/
def height (one held left sad : Nat) : Nat := held * (one - sad) + (left * (one - sad) + one * sad)

theorem heightStartsWhereItWas (one held left : Nat) : height one held left 0 = (held + left) * one := by
  simp [height, Nat.add_mul]

theorem heightEndsOnSad (one held left : Nat) : height one held left one = one * one := by
  simp [height]

end LumiMood
