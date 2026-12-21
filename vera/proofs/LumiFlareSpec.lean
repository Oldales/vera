/- Star landing in milliseconds. The star follows a quadratic drop, then
   stays on the moving crown. Positions below are relative to the wick. -/
namespace LumiFlare

def travel (ms : Nat) := min (ms - 2230) 640
def weight (ms : Nat) := travel ms * travel ms

theorem drop_progress {a b : Nat} (h : a ≤ b) : weight a ≤ weight b := by
  have le : travel a ≤ travel b := by unfold travel; omega
  exact Nat.mul_le_mul le le

theorem no_early_drop {ms : Nat} (h : ms ≤ 2230) : weight ms = 0 := by
  have z : travel ms = 0 := by unfold travel; omega
  simp [weight, z]

theorem seated_iff (ms : Nat) : weight ms = 640 * 640 ↔ ms ≥ 2870 := by
  by_cases h : ms ≥ 2870
  · have full : travel ms = 640 := by unfold travel; omega
    simp [weight, full, h]
  · have lt : travel ms ≤ 639 := by unfold travel; omega
    have small : weight ms ≤ 639 * 639 := Nat.mul_le_mul lt lt
    omega

-- Projected star radius and crown height may vary with tilt and fitted hats.
def centre (wick lift radius : Int) := wick - lift - radius - 4
theorem gap (wick lift radius : Int) :
    wick - lift - (centre wick lift radius + radius) = 4 := by
  unfold centre
  omega

end LumiFlare
