/- Peek and Catch. Positions are projected into the stage, with y down.
   Offset includes the current star radius and its rotation. -/
namespace LumiPeek

def mix (a b weight : Int) := a * (1000 - weight) + b * weight
def seat (wick offset gap : Int) := wick - offset - gap

theorem caught (spark wick offset gap : Int) :
    mix spark (seat wick offset gap) 1000 + 1000 * offset = 1000 * (wick - gap) := by
  unfold mix seat
  omega

theorem hidden_on_replay (alpha : Int) : mix alpha 0 1000 = 0 := by
  simp [mix]

end LumiPeek
