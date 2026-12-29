/- Borrowed sound moved earlier or later while it plays, and the check of whether it's in time (phone player:
   BorrowTiming.kt, BorrowShift.kt, BorrowTrack.kt, BorrowSyncMatch.kt, BorrowSyncCheck.kt). All times are in milliseconds.
   The picture goes by the sound's clock, so moving the sound must never move the clock. The player counts the sound that
   comes out, so silence put in or sound left out between the decoder and the phone's speaker moves what is heard and not the
   clock. After a jump the sound is read from its new place instead, and nothing has to be put in or left out. -/
namespace BorrowSync

/-! ## 1. How far -/

def most : Int := 5000
def clamp (x : Int) : Int := if x < -most then -most else if most < x then most else x

theorem clamp_within (x : Int) : -most ≤ clamp x ∧ clamp x ≤ most := by
  unfold clamp most; split <;> (try split) <;> omega

theorem clamp_id (x : Int) (h : -most ≤ x) (h' : x ≤ most) : clamp x = x := by
  unfold clamp; rw [ite_eq_right (by omega), ite_eq_right (by omega)]

/-- − and +. With 18+ turned off meanwhile, or another viewer, nothing changes. -/
def press (allowed : Bool) (now step : Int) : Int := if allowed then clamp (now + step) else now

theorem not_allowed_changes_nothing (now step : Int) : press false now step = now := rfl

theorem taps_stay_within (allowed : Bool) (steps : List Int) (now : Int) (h : -most ≤ now ∧ now ≤ most) :
    -most ≤ steps.foldl (press allowed) now ∧ steps.foldl (press allowed) now ≤ most := by
  induction steps generalizing now with
  | nil => exact h
  | cons s rest ih =>
    apply ih
    unfold press
    split
    · exact clamp_within _
    · exact h

/-! ## 2. When a sound is heard

  `want`: how much later than its file says the viewer wants it. `used`: how much later the player was told each sound is, which
  can only change when the player starts reading anew. `done`: what the shift has put in (silence) or left out since then. -/

structure Track where
  want : Int
  used : Int
  done : Int
  deriving DecidableEq

/-- The player starts reading at `place` of the video: a start, a jump, another track before it. -/
def go (want place : Int) : Track := { want, used := min want place, done := 0 }

/-- Where in the sound's file it reads then -/
def fileAt (t : Track) (place : Int) : Int := place - t.used

/-- When in the video a sound of the file is heard -/
def heard (t : Track) (file : Int) : Int := file + t.used + t.done

/-- What is heard at a moment of the video -/
def playing (t : Track) (video : Int) : Int := video - t.used - t.done

theorem playing_heard (t : Track) (file : Int) : playing t (heard t file) = file := by
  unfold playing heard; omega

theorem reads_inside_the_file (want place : Int) : 0 ≤ fileAt (go want place) place := by
  unfold fileAt go; simp only []; omega

/-- The first sound carries the video's own place, so the clock doesn't jump: also at 0:00 with the sound to be later. -/
theorem clock_never_jumps (want place : Int) : fileAt (go want place) place + (go want place).used = place := by
  unfold fileAt; omega

/-- What is still to be put in (or, below 0, left out) -/
def goal (t : Track) : Int := t.want - t.used
def settle (t : Track) : Track := { t with done := goal t }

/-- Once that's done every sound is heard when the viewer wants it. -/
theorem settled (t : Track) (file : Int) : heard (settle t) file = file + t.want := by
  unfold heard settle goal; simp only []; omega

/-- It's asked for with every bit of sound: nothing is put in twice. -/
theorem settled_once (t : Track) : settle (settle t) = settle t := rfl

/-- A jump after a change counts it once: the new reading has it, and the shift begins again at nothing. -/
theorem jump_counts_once (t : Track) (place file : Int) : heard (settle (go t.want place)) file = file + t.want :=
  settled (go t.want place) file

/-- The player's clock can also begin again without a jump: another decoder, another speed, an audio device that comes or goes. It
  goes by the times it's told then, so what was put in so far no longer counts, and it's put in again. -/
def anew (t : Track) : Track := { t with done := 0 }

theorem anew_is_as_told (t : Track) (file : Int) : heard (anew t) file = file + t.used := by
  unfold heard anew; simp only []; omega

theorem anew_counts_once (t : Track) (file : Int) : heard (settle (anew t)) file = file + t.want := settled (anew t) file

/-- After a jump there's nothing to put in, except before the sound's own beginning: then that much silence. -/
theorem nothing_left_after_a_jump (want place : Int) (h : want ≤ place) : goal (go want place) = 0 := by
  unfold goal go; simp only []; omega

theorem silence_before_the_beginning (want place : Int) (h : place < want) :
    goal (go want place) = want - place ∧ heard (settle (go want place)) 0 = want := by
  refine ⟨?_, ?_⟩
  · unfold goal go; simp only []; omega
  · rw [settled]; unfold go; simp only []; omega

/-! Earlier leaves out sound that has to be loaded: `left` is what's loaded after what the player reads next. With too little
  there, the sound stays where it was until there's more, and the video doesn't wait. -/

def reserve : Int := 2000

def step (t : Track) (left : Int) (ended : Bool) : Track :=
  if ended ∨ t.done ≤ goal t ∨ reserve ≤ left - (t.done - goal t) then settle t else t

theorem later_waits_for_nothing (t : Track) (left : Int) (ended : Bool) (h : t.done ≤ goal t) : step t left ended = settle t := by
  simp [step, h]

theorem earlier_leaves_enough (t : Track) (left : Int) (h : goal t < t.done) (hs : step t left false ≠ t) :
    reserve ≤ left - (t.done - (step t left false).done) := by
  unfold step at hs ⊢
  split at hs
  · rename_i c
    rw [ite_eq_left c]
    unfold settle
    simp only [Bool.false_eq_true, false_or] at c ⊢
    omega
  · exact absurd rfl hs

theorem else_it_stays (t : Track) (left : Int) (h : goal t < t.done) (hl : left - (t.done - goal t) < reserve) (file : Int) :
    heard (step t left false) file = heard t file := by
  have h1 : ¬ t.done ≤ goal t := by omega
  have h2 : ¬ reserve ≤ left - (t.done - goal t) := by omega
  simp [step, h1, h2]

/-- As loading goes on it gets there. -/
theorem it_gets_there (t : Track) (left : Int) (h : reserve + (t.done - goal t) ≤ left) (file : Int) :
    heard (step t left false) file = file + t.want := by
  have : step t left false = settle t := by
    unfold step; rw [ite_eq_left]; right; right; omega
  rw [this, settled]

/-! Later sound would go on after the picture's end and hold up the next episode, so what lies after it isn't played. -/

def plays (film want file : Int) : Bool := decide (want ≤ 0) || decide (file + want < film)

theorem ends_with_the_film (film file : Int) (t : Track) (hw : 0 < t.want) (h : plays film t.want file = true) :
    heard (settle t) file < film := by
  rw [settled]
  simp only [plays, Bool.or_eq_true, decide_eq_true_eq] at h
  omega

theorem untouched_without_it (film file : Int) : plays film 0 file = true := by simp [plays]

/-! ## 3. Whose it is

  It's kept for this viewer, video and language, with the two files it was set for: another copy is off by another amount, and most
  aren't off at all. -/

structure Pair where
  size : Nat   -- of the copy, in bytes
  track : Nat
  video : Nat  -- how long the video is
  deriving DecidableEq

def start (saved : Option (Int × Pair)) (now : Pair) : Int :=
  match saved with
  | some (offset, of) => if of = now then clamp offset else 0
  | none => 0

theorem same_files_go_on (offset : Int) (p : Pair) (h : -most ≤ offset ∧ offset ≤ most) : start (some (offset, p)) p = offset := by
  simp [start, clamp_id offset h.1 h.2]

theorem other_files_begin_anew (offset : Int) (p q : Pair) (h : p ≠ q) : start (some (offset, p)) q = 0 := by simp [start, h]

theorem start_within (saved : Option (Int × Pair)) (p : Pair) : -most ≤ start saved p ∧ start saved p ≤ most := by
  unfold start
  split
  · split
    · exact clamp_within _
    · unfold most; omega
  · unfold most; omega

/-! ## 4. Whether it's in time (only written down)

  Windows of 20 s are compared, at least a minute apart. One alone proves nothing: two films were found alike for one, and two
  episodes with the same opening are. `ok`: how clearly the windows stood out, all together. -/

structure Window where
  place : Int
  off : Int
  deriving DecidableEq

def length : Int := 20000
def close : Int := 30
def far : Int := 120000

def agree (a b : Window) : Bool := decide (a.off - b.off ≤ close) && decide (b.off - a.off ≤ close)
def cluster (all : List Window) (w : Window) : List Window := all.filter (agree w)
def wide (c : List Window) : Bool := c.any fun a => c.any fun b => decide (a.place + far ≤ b.place)
def accept (ok : List Window → Bool) (c : List Window) : Bool := decide (3 ≤ c.length) && wide c && ok c

/-- The largest group that agrees, the first of those -/
def largest (all : List Window) : List Window :=
  all.foldl (fun best w => if best.length < (cluster all w).length then cluster all w else best) []

def found (ok : List Window → Bool) (all : List Window) : Bool := accept ok (largest all)

theorem fold_from (all rest : List Window) (best : List Window) (h : ∀ x ∈ best, x ∈ all) :
    ∀ x ∈ rest.foldl (fun best w => if best.length < (cluster all w).length then cluster all w else best) best, x ∈ all := by
  induction rest generalizing best with
  | nil => exact h
  | cons w rest ih =>
    apply ih
    show ∀ x ∈ (if best.length < (cluster all w).length then cluster all w else best), x ∈ all
    split
    · intro x hx; exact (List.mem_filter.mp hx).1
    · exact h

theorem largest_from (all : List Window) : ∀ x ∈ largest all, x ∈ all := fold_from all all [] (by simp)

theorem never_two (ok : List Window → Bool) (all : List Window) (h : found ok all = true) : 3 ≤ (largest all).length := by
  simp only [found, accept, Bool.and_eq_true, decide_eq_true_eq] at h
  exact h.1.1

theorem one_window_never (ok : List Window → Bool) (w : Window) : found ok [w] = false := by
  cases h : found ok [w] with
  | false => rfl
  | true =>
    have h3 := never_two ok [w] h
    simp only [largest, List.foldl] at h3
    split at h3
    · have := List.length_filter_le (agree w) [w]
      simp only [cluster, List.length_singleton] at h3 this
      omega
    · simp at h3

/-- Everything within two minutes, such as an opening two episodes share, is never enough. -/
theorem a_shared_opening_never (ok : List Window → Bool) (all : List Window) (from_ : Int)
    (h : ∀ w ∈ all, from_ ≤ w.place ∧ w.place < from_ + far) : found ok all = false := by
  cases hf : found ok all with
  | false => rfl
  | true =>
    simp only [found, accept, wide, Bool.and_eq_true, List.any_eq_true, decide_eq_true_eq] at hf
    obtain ⟨⟨_, a, ha, b, hb, hab⟩, _⟩ := hf
    have h1 := h a (largest_from all a ha)
    have h2 := h b (largest_from all b hb)
    omega

/-- The same scene again after a jump back isn't a second window. -/
def apart (a b : Window) : Bool := decide (a.place + length ≤ b.place) || decide (b.place + length ≤ a.place)
def add (all : List Window) (w : Window) : List Window := if all.all (apart w) then w :: all else all

theorem never_twice (all : List Window) (w : Window) (h : all.Pairwise fun a b => apart a b = true) :
    (add all w).Pairwise fun a b => apart a b = true := by
  unfold add
  split
  · rename_i c
    exact List.pairwise_cons.mpr ⟨fun b hb => List.all_eq_true.mp c b hb, h⟩
  · exact h

/-- What is written down: nothing for a title marked 18+. -/
def written {α : Type} (adult : Bool) (line : α) : Option α := if adult then none else some line

theorem nothing_for_adult {α : Type} (line : α) : written true line = none := rfl

/-- What the 18+ check said of the title: `legacy` is an answer from before it said more, or none -/
inductive AdultClass | clean | adult | legacy deriving DecidableEq

/-- `BorrowSyncLog.mayWrite`: only a title the check found clean, that isn't marked 18+ either -/
def mayWrite (cls : AdultClass) (adultAllowed adultTitle : Bool) : Bool :=
  decide (cls = .clean) && !adultAllowed && !adultTitle

theorem may_write_iff (cls : AdultClass) (allowed titled : Bool) :
    mayWrite cls allowed titled = true ↔ cls = .clean ∧ allowed = false ∧ titled = false := by
  cases cls <;> cases allowed <;> cases titled <;> decide

theorem nothing_unless_clean {α : Type} (cls : AdultClass) (allowed titled : Bool) (line : α) (h : cls ≠ .clean) :
    written (!mayWrite cls allowed titled) line = none := by
  simp [written, mayWrite, h]

end BorrowSync
