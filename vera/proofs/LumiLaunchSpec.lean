/- Soft Landing. The shared motion is sampled 40 ms ahead.
   Distances are fixed-point artwork units, measured downward from the base. -/
namespace LumiLaunch

def lift (t : Nat) : Nat := (t - 270) * (650 - t)

theorem launch_window (t : Nat) : 0 < lift t ↔ 310 < t + 40 ∧ t + 40 < 690 := by
  unfold lift
  by_cases h : 270 < t
  · rw [Nat.mul_pos_iff_of_pos_left (by omega)]
    omega
  · rw [Nat.sub_eq_zero_of_le (by omega : t ≤ 270), Nat.zero_mul]
    omega

def origin (clearance scaledDrop extra : Int) := -clearance - scaledDrop - extra

theorem belly_height (clearance scaledDrop extra : Int) :
    origin clearance scaledDrop extra + scaledDrop = -(clearance + extra) := by
  unfold origin
  omega

theorem contact (scaledDrop : Int) :
    origin 0 scaledDrop (lift 650) + scaledDrop = 0 := by
  rw [belly_height]
  rfl

end LumiLaunch
