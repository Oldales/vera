/- Where a jump in the video lands (VeraSeekMode.kt; the bar's finger: SeekLine.kt). A jump to an exact place has to decode
   everything since the keyframe before it, a second or more in a 4K file. One that may land on a keyframe near there shows a
   picture at once. So the viewer's own jumps may (±10 s, the bar, a slide, Skip intro), but never so far off that a press
   forward goes back. With no keyframe that near they are exact too (`VeraOwnText`).
   A watch party, the place a video starts at and seeks for subtitles stay exact.
   Times in milliseconds. A keyframe's place is `k`. -/
namespace Seek

/-! ## 1. How far off it may land -/

/-- From here on a jump may land on whichever keyframe is nearest. -/
def farMs : Nat := 60000

/-- Skip intro: no further off than this, or it would show much of the intro, or miss what comes after. -/
def partMs : Nat := 5000

/-- `none`: anywhere. `some 0`: exactly there. -/
abbrev Slack := Option Nat

def way (from_ to : Nat) : Nat := (to - from_) + (from_ - to)

def atMost : Slack → Nat → Nat
  | none, n => n
  | some m, n => min m n

/-- `length` 0: not known. `most`: the most it may be off, whatever the way (Skip intro). -/
def slack (from_ to length : Nat) (most : Slack) : Slack :=
  if 0 < length ∧ length ≤ to then some 0
  else if farMs ≤ way from_ to then most
  else some (atMost most (way from_ to / 2))

/-- Within the slack. Which place in there it is: section 2. -/
def lands (to k : Nat) (s : Slack) : Prop :=
  match s with
  | none => True
  | some m => to ≤ k + m ∧ k ≤ to + m

/-- A short jump always gets at least half the way there: forward never goes back, and back never goes forward. -/
theorem short_jump_gets_there (from_ to length k m : Nat) (most : Slack)
    (hs : slack from_ to length most = some m) (hf : way from_ to < farMs) (hl : lands to k (some m)) :
    (from_ < to → from_ < k) ∧ (to < from_ → k < from_) := by
  have hm : m ≤ way from_ to / 2 := by
    unfold slack at hs
    split at hs
    · cases hs; exact Nat.zero_le _
    · split at hs
      · omega
      · cases hs
        cases most with
        | none => exact Nat.le_refl _
        | some n => simp only [atMost]; omega
  simp only [lands] at hl
  unfold way at hm
  constructor <;> intro h <;> omega

/-- ±10 s may be 5 s off: that's the nearest keyframe in any file that has one every ten seconds. -/
theorem ten_seconds (from_ length : Nat) (h : length = 0 ∨ from_ + 10000 < length) :
    slack from_ (from_ + 10000) length none = some 5000 := by
  have hw : way from_ (from_ + 10000) = 10000 := by unfold way; omega
  have hn : ¬ (0 < length ∧ length ≤ from_ + 10000) := by omega
  unfold slack
  rw [hw, ite_eq_right hn]
  rfl

/-- Going to the end ends the video: it isn't pulled back to the last keyframe. -/
theorem the_end_is_the_end (from_ length : Nat) (most : Slack) (h : 0 < length) : slack from_ length length most = some 0 := by
  simp [slack, h]

theorem exact_is_exact (to k : Nat) (h : lands to k (some 0)) : k = to := by
  simp only [lands] at h; omega

/-- Skip intro is never further off than `partMs`. -/
theorem part_stays_near (from_ to length : Nat) : ∃ m, slack from_ to length (some partMs) = some m ∧ m ≤ partMs := by
  unfold slack
  split
  · exact ⟨0, rfl, Nat.zero_le _⟩
  · split
    · exact ⟨partMs, rfl, Nat.le_refl _⟩
    · exact ⟨_, rfl, by simp only [atMost]; omega⟩

/-! ## 2. On a keyframe, or exactly there

  Media3 (`SeekParameters.resolveSeekPositionUs`) takes the nearer of the two keyframes around the place, if it is within the
  slack. With neither, it goes to the earliest place the slack allows: no keyframe, so it decodes as long as an exact jump
  and is off for nothing. With keyframes 24 s apart, +10 s would be +5 s. Vera goes to the exact place then. -/

def off (a b : Int) : Int := if a ≤ b then b - a else a - b

/-- Media3's own choice. `a`, `b`: the keyframes before and after the place (the same one twice when it is on one, or past
    the last). For a video in parts (HLS, DASH) they are the starts of parts, and an HLS list without
    `EXT-X-INDEPENDENT-SEGMENTS` only has the one before, twice. -/
def media3 (to before after a b : Int) : Int :=
  if to - before ≤ a ∧ a ≤ to + after then
    if to - before ≤ b ∧ b ≤ to + after then
      if off a to ≤ off b to then a else b
    else a
  else if to - before ≤ b ∧ b ≤ to + after then b
  else to - before

/-- Media3's `Long.MAX_VALUE`: a slack without a limit -/
def farthest : Int := 9223372036854775807

/-- `SeekParameters.PREVIOUS_SYNC`: how Vera asks whether a place is a keyframe -/
def previous (to a b : Int) : Int := media3 to farthest 0 a b

/-- Where Vera's jump lands -/
def adjusted (to before after a b : Int) : Int :=
  if 0 < before ∧ before < farthest ∧ media3 to before after a b = to - before ∧ previous to a b ≠ to - before then to
  else media3 to before after a b

/-- Every jump with a slack lands on a keyframe within it, or exactly where it was asked. -/
theorem keyframe_or_exact (to before after a b : Int) (h : 0 < before) (h' : before < farthest) (hs : 0 ≤ after) :
    adjusted to before after a b = to ∨
      ((adjusted to before after a b = a ∨ adjusted to before after a b = b) ∧
        to - before ≤ adjusted to before after a b ∧ adjusted to before after a b ≤ to + after) := by
  unfold adjusted previous media3
  unfold farthest at *
  repeat' split
  all_goals omega

/-- No keyframe that near: exactly there. -/
theorem none_near_is_exact (to before after a b : Int) (h : 0 < before) (h' : before < farthest) (hs : 0 ≤ after)
    (ha : ¬ (to - before ≤ a ∧ a ≤ to + after)) (hb : ¬ (to - before ≤ b ∧ b ≤ to + after)) :
    adjusted to before after a b = to := by
  unfold adjusted previous media3
  unfold farthest at *
  repeat' split
  all_goals omega

/-- An HLS list that only tells of the part's start, further back than the slack: exactly there, where Media3 goes to the edge. -/
theorem only_one_before_is_exact (to before after a : Int) (h : 0 < before) (h' : before < farthest) (hs : 0 ≤ after)
    (ha : a < to - before) : media3 to before after a a = to - before ∧ adjusted to before after a a = to := by
  refine ⟨?_, none_near_is_exact to before after a a h h' hs (by omega) (by omega)⟩
  unfold media3
  repeat' split
  all_goals omega

/-- A keyframe that near is still taken, as Media3 chose it, also one right at the slack's edge. -/
theorem near_one_is_kept (to before after a b : Int) (h : 0 < before) (h' : before < farthest) (hs : 0 ≤ after)
    (hn : (to - before ≤ a ∧ a ≤ to + after) ∨ (to - before ≤ b ∧ b ≤ to + after)) :
    adjusted to before after a b = media3 to before after a b ∧
      (adjusted to before after a b = a ∨ adjusted to before after a b = b) := by
  unfold adjusted previous media3 off
  unfold farthest at *
  repeat' split
  all_goals omega

/-- Exact jumps, and those that may land anywhere, are Media3's own. -/
theorem others_are_media3s (to before after a b : Int) (h : before = 0 ∨ before = farthest) :
    adjusted to before after a b = media3 to before after a b := by
  unfold adjusted
  split
  · omega
  · rfl

/-- It is within the slack, as section 1 has it: so forward never goes back, and Skip intro stays near. -/
theorem lands_within (to m k : Nat) (a b : Int) (h : 0 < m) (h' : (m : Int) < farthest)
    (hk : (k : Int) = adjusted to m m a b) : lands to k (some m) := by
  have := keyframe_or_exact to m m a b (by omega) h' (by omega)
  simp only [lands]
  omega

/-- +10 s at 1:15 with keyframes at 1:12 and 1:36 is 1:25, where Media3 says 1:20. One at 1:20 is taken. -/
example : adjusted 85000 5000 5000 72000 96000 = 85000 ∧ media3 85000 5000 5000 72000 96000 = 80000 ∧
    adjusted 85000 5000 5000 80000 104000 = 80000 := by decide

/-! ## 3. Skip intro doesn't come back

  It can land a little before the intro's end. The button would be for the rest of a part that was just skipped. -/

/-- A part is over a second before its end, or, once it was skipped, from where that could land (`+ 500`: places are rounded). -/
def over (now end_ : Nat) (skipped : Bool) : Bool :=
  decide (end_ ≤ now + (if skipped then partMs + 500 else 1000))

theorem skipped_part_is_over (from_ end_ length k m : Nat)
    (hs : slack from_ end_ length (some partMs) = some m) (hl : lands end_ k (some m)) : over k end_ true = true := by
  obtain ⟨n, hn, hle⟩ := part_stays_near from_ end_ length
  rw [hs] at hn; cases hn
  simp only [lands] at hl
  simp only [over, ite_true, decide_eq_true_eq]
  omega

/-- Going back to the part's start brings the button back. -/
theorem button_comes_back (now end_ : Nat) (skipped : Bool) (h : now + 5500 < end_) : over now end_ skipped = false := by
  cases skipped <;> simp [over, partMs] <;> omega

/-! ## 4. The viewer's jump leaves nothing behind

  The player keeps how exact its jumps are. A jump of the viewer's sets it, jumps, and sets it back, in the order the player
  takes them, so every other jump (a watch party's, a subtitle's, a headset's) is exact without having to say so. -/

inductive Ask
  | slack (s : Slack)
  | seek (to : Nat)
  deriving DecidableEq

structure Player where
  now : Slack := some 0
  done : List (Nat × Slack) := []

def take (p : Player) : Ask → Player
  | .slack s => { p with now := s }
  | .seek to => { p with done := p.done ++ [(to, p.now)] }

def viewer (to : Nat) (s : Slack) : List Ask := [.slack s, .seek to, .slack (some 0)]

theorem viewer_jump (p : Player) (to : Nat) (s : Slack) :
    (viewer to s).foldl take p = { now := some 0, done := p.done ++ [(to, s)] } := rfl

theorem next_one_is_exact (p : Player) (to other : Nat) (s : Slack) :
    ((viewer to s ++ [Ask.seek other]).foldl take p).done = p.done ++ [(to, s), (other, some 0)] := by
  simp [viewer, take]

/-! ## 5. A finger on the bar

  Each move used to be a jump: the player threw away what it had loaded and asked for another part of the file, tens of times
  a second. The bar follows the finger; the video goes there once it lifts. -/

inductive Touch
  | down (at_ : Nat)
  | move (at_ : Nat)
  | up (at_ : Nat)
  | cancel
  deriving DecidableEq

/-- What the bar shows (`none`: where the video is), and where to jump now -/
def touch : Touch → Option Nat × Option Nat
  | .down a => (some a, none)
  | .move a => (some a, none)
  | .up a => (none, some a)
  | .cancel => (none, none)

theorem only_lifting_jumps (t : Touch) (a : Nat) (h : (touch t).2 = some a) : t = .up a := by
  cases t <;> simp_all [touch]

def jumps (l : List Touch) : List Nat := l.filterMap fun t => (touch t).2

theorem moves_never_jump (l : List Nat) : jumps (l.map .move) = [] := by
  induction l with
  | nil => rfl
  | cons a l ih => simp [jumps, touch]

theorem one_drag_one_jump (a b : Nat) (l : List Nat) : jumps (.down a :: (l.map .move ++ [.up b])) = [b] := by
  have h := moves_never_jump l
  unfold jumps at h ⊢
  rw [List.filterMap_cons, List.filterMap_append, h]
  rfl

/-- The bar follows the video again after the finger, however that ended. -/
theorem lets_go (t : Touch) (h : (∃ a, t = .up a) ∨ t = .cancel) : (touch t).1 = none := by
  rcases h with ⟨a, rfl⟩ | rfl <;> rfl

end Seek
