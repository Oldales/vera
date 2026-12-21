/- Spiral, in fixed-point artwork units before rotation. Coordinates grow down.
   The scaled drop measures the moving belly relative to its resting base. -/
namespace LumiSpiral

def origin (clearance scaledDrop : Int) := -clearance - scaledDrop

theorem foot_path (clearance scaledDrop : Int) :
    origin clearance scaledDrop + scaledDrop = -clearance := by
  unfold origin
  omega

theorem grounded (scaledDrop : Int) :
    origin 0 scaledDrop + scaledDrop = 0 := by
  rw [foot_path]
  rfl

theorem stays_above_floor (clearance scaledDrop : Int) (h : 0 ≤ clearance) :
    origin clearance scaledDrop + scaledDrop ≤ 0 := by
  rw [foot_path]
  omega

end LumiSpiral
