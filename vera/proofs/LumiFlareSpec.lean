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


/-! The star's own small bounce once it is down: up at 2995 ms, home again at 3370, never into the wick.
    `hop` is its height out of `375 * 375`, which stands for four times the peak (9.5 artwork units). -/

def bounce (ms : Nat) := min (ms - 2995) 375
def hop (ms : Nat) := bounce ms * (375 - bounce ms)

theorem no_hop_before {ms : Nat} (h : ms ≤ 2995) : hop ms = 0 := by
  have z : bounce ms = 0 := by unfold bounce; omega
  simp [hop, z]

theorem home_after {ms : Nat} (h : 3370 ≤ ms) : hop ms = 0 := by
  have f : bounce ms = 375 := by unfold bounce; omega
  simp [hop, f]

theorem up_between {ms : Nat} (a : 2995 < ms) (b : ms < 3370) : 0 < hop ms := by
  have p : 0 < bounce ms := by unfold bounce; omega
  have q : 0 < 375 - bounce ms := by unfold bounce; omega
  exact Nat.mul_pos p q

/-- It only bounces once the drop is over, so the two never pull the star apart. -/
theorem hops_only_when_down {ms : Nat} (h : 0 < hop ms) : weight ms = 640 * 640 := by
  apply (seated_iff ms).mpr
  by_cases early : ms ≤ 2995
  · rw [no_hop_before early] at h; omega
  · omega

/-- A bounce or a tap lifts the star off the wick by `up`. The gap is never smaller than at rest. -/
theorem never_sinks (wick lift radius up : Int) (h : 0 ≤ up) :
    4 ≤ wick - lift - ((centre wick lift radius - up) + radius) := by
  unfold centre
  omega

end LumiFlare
