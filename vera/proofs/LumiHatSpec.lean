/- Sheet 10. Work in fixed-point artwork units after projecting the hat.
   The renderer supplies the scaled height and tilt projection. -/
namespace LumiHat

def correction (height adjusted : Int) := adjusted - height
def lift (base height adjusted : Int) := base + correction height adjusted

theorem constant_gap (wick base height adjusted radius : Int) :
    (wick - lift base height adjusted - radius - 4) + radius + 4 =
      (wick - base) - (adjusted - height) := by
  unfold lift correction
  omega

theorem rest (base height : Int) : lift base height height = base := by
  unfold lift correction
  omega

-- The anchor contributes nothing to the free orbit, even with a fitted crown.
def blend (anchor orbit release : Int) := anchor * (1000 - release) + orbit * release
theorem free_flight (bare fitted orbit : Int) :
    blend bare orbit 1000 = blend fitted orbit 1000 := by simp [blend]

end LumiHat
