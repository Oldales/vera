namespace PhonePress

-- An early release can arrive before the first scale frame. Only a clean tap
-- gets the short catch-up animation. A drag or cancellation just settles.
def catchUp (tap enabled calm : Bool) (depth target : Nat) : Bool :=
  tap && enabled && !calm && decide (depth < target)

theorem cancellation (e c d t) : catchUp false e c d t = false := rfl
theorem disabled (p c d t) : catchUp p false c d t = false := by cases p <;> rfl
theorem reduced (p e d t) : catchUp p e true d t = false := by cases p <;> cases e <;> rfl
theorem no_double_press (p e c d t) (h : t ≤ d) : catchUp p e c d t = false := by
  simp [catchUp, Nat.not_lt.mpr h]
theorem fast_tap (d t) (h : d < t) : catchUp true true false d t = true := by
  simp [catchUp, h]

end PhonePress
