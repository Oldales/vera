/-!
# One screen fading into the next with Remove animations on (phone)

`CalmFade` in `VeraCalmFade.kt` follows these rules. The clock is in milliseconds and the fade lasts 120 of them:

* every fade ends, however slow or fast the frames come, so what the old screen drew is let go;
* the old screen never comes back while it goes;
* the frame that composes the new screen, which can take long, uses up at most 32 ms of it;
* a title page that flies has its own fade, and the same screen again is no change;
* a screen that is laid out anew as it goes (the tabs' rail, on the phone's side) is cut: it would move;
* the tab bar starts from what showed of it, also when a fade is cut short, and ends where it stays.
-/

namespace CalmFade

def length : Nat := 120
def longestFrame : Nat := 32

def after (clock ms : Nat) : Nat := clock + min longestFrame ms

/-- How much of the old screen shows, in 120ths -/
def left (clock : Nat) : Nat := length - clock

def run (clock : Nat) (frames : List Nat) : Nat := frames.foldl after clock

theorem never_comes_back (clock ms : Nat) : left (after clock ms) ≤ left clock := by
  unfold left after; omega

/-- One slow frame leaves most of the fade to see. -/
theorem slow_frame_keeps_most (ms : Nat) : 88 ≤ left (after 0 ms) := by
  unfold left after length longestFrame; omega

theorem run_grows (frames : List Nat) (clock : Nat) (h : ∀ ms ∈ frames, 1 ≤ ms) :
    clock + frames.length ≤ run clock frames := by
  induction frames generalizing clock with
  | nil => simp [run]
  | cons ms rest ih =>
    have h1 : 1 ≤ ms := h ms (by simp)
    have h2 := ih (after clock ms) (fun m hm => h m (by simp [hm]))
    have h3 : clock + 1 ≤ after clock ms := by unfold after longestFrame; omega
    simp only [run, List.foldl_cons, List.length_cons] at *
    omega

/-- Frames are at least a millisecond apart: after 120 of them at the latest nothing of the old screen is left. -/
theorem always_ends (frames : List Nat) (h : ∀ ms ∈ frames, 1 ≤ ms) (n : length ≤ frames.length) :
    left (run 0 frames) = 0 := by
  have := run_grows frames 0 h
  unfold left; omega

/-! ## Which change of screen fades -/

def fades (sameScreen grows flying refits : Bool) : Bool := !sameScreen && !grows && !flying && !refits

theorem flying_page_has_its_own (s g r : Bool) : fades s g true r = false := by cases s <;> cases g <;> cases r <;> rfl
theorem growing_page_has_its_own (s f r : Bool) : fades s true f r = false := by cases s <;> cases f <;> cases r <;> rfl
theorem same_screen_stays (g f r : Bool) : fades true g f r = false := by cases g <;> cases f <;> cases r <;> rfl
theorem refitted_screen_is_cut (s g f : Bool) : fades s g f true = false := by cases s <;> cases g <;> cases f <;> rfl
theorem every_other_fades : fades false false false false = true := rfl

/-! ## The tab bar, in 120ths of 120ths: [was] of it showed on the old screen, the new one [has] it or not -/

def bar (was : Nat) (has : Bool) (left : Nat) : Nat :=
  if has then length * length - (length - was) * left else was * left

theorem bar_ends_in_full (was : Nat) : bar was true 0 = length * length := by simp [bar]
theorem bar_ends_gone (was : Nat) : bar was false 0 = 0 := by simp [bar]
theorem bar_starts_as_it_was (was : Nat) (has : Bool) (h : was ≤ length) : bar was has length = was * length := by
  unfold length at h
  cases has <;> simp [bar, length] <;> omega
theorem bar_that_stays_is_whole (left : Nat) : bar length true left = length * length := by simp [bar]

/-! ## Two changes in one go (Profile, then Settings) -/

/-- [fresh]: nothing was drawn since the last screen was left. It returns whether what is drawn now is kept. -/
def takes (on fresh : Bool) : Bool := on && !fresh

theorem one_screen_kept_for_one_go (on : Bool) : takes on true = false := by cases on <;> rfl
theorem motion_on_keeps_none (fresh : Bool) : takes false fresh = false := rfl

end CalmFade
