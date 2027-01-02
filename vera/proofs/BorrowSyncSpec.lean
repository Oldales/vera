/- Borrowed sound moved earlier or later while it plays, and the check of whether it's in time (phone player:
   BorrowTiming.kt, BorrowShift.kt, BorrowTrack.kt, BorrowSyncMatch.kt, BorrowSyncCheck.kt). All times are in milliseconds.
   The picture goes by the sound's clock, so moving the sound must never move the clock. The player counts the sound that
   comes out, so silence put in or sound left out between the decoder and the phone's speaker moves what is heard and not the
   clock. After a jump the sound is read from its new place instead, and nothing has to be put in or left out. -/
namespace BorrowSync

/-! ## 1. How far -/

/-- As far as a copy is looked for either way (`wideMs`) -/
def most : Int := 30000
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

/-- `BorrowSyncLog.mayWrite`: only a title the check found clean, that isn't marked 18+ either (`veraAdultAllowed`).
    `veraAdultTitle` says nothing of it: it's the title's own name, which every title has. -/
def mayWrite (cls : AdultClass) (adultAllowed : Bool) : Bool :=
  decide (cls = .clean) && !adultAllowed

theorem may_write_iff (cls : AdultClass) (allowed : Bool) :
    mayWrite cls allowed = true ↔ cls = .clean ∧ allowed = false := by
  cases cls <;> cases allowed <;> decide

theorem nothing_unless_clean {α : Type} (cls : AdultClass) (allowed : Bool) (line : α) (h : cls ≠ .clean) :
    written (!mayWrite cls allowed) line = none := by
  simp [written, mayWrite, h]

/-! ## 5. Whether it fits, before it's heard (phone: `BorrowFitRules`)

  Three places far apart are compared: near the start, in the middle and near the end. `none`: nothing stood out there. Three
  close together aren't enough: two episodes share their opening (Andor and Arcane passed for the episode before that way). -/

inductive Fit
  | fits (off : Int)   -- the copy has everything this much later
  | moves              -- the right film, but cut differently or at another speed
  | nowhere            -- none of it was found
  | unsure             -- found in one place or two, which isn't enough
  deriving DecidableEq

/-- Two places closer than this are the same shift, in milliseconds -/
def sameMs : Int := 100

def near (a b : Int) : Bool := decide (a - b ≤ sameMs) && decide (b - a ≤ sameMs)

def middle (a b c : Int) : Int :=
  if a ≤ b then (if b ≤ c then b else if a ≤ c then c else a) else (if a ≤ c then a else if b ≤ c then c else b)

def judge : Option Int → Option Int → Option Int → Fit
  | some a, some m, some z => if near a m && near m z && near a z then .fits (middle a m z) else .moves
  | some a, some m, none => if near a m then .unsure else .moves
  | some a, none, some z => if near a z then .unsure else .moves
  | none, some m, some z => if near m z then .unsure else .moves
  | none, none, none => .nowhere
  | _, _, _ => .unsure

/-- It only fits with all three places found, and then it's no further off in any of them. -/
theorem fits_everywhere (a m z : Option Int) (off : Int) (h : judge a m z = .fits off) :
    ∃ x y w, a = some x ∧ m = some y ∧ z = some w ∧ near off x = true ∧ near off y = true ∧ near off w = true := by
  unfold judge at h
  split at h <;> (try split at h) <;> try cases h
  rename_i x y w hn
  refine ⟨x, y, w, rfl, rfl, rfl, ?_⟩
  simp only [near, Bool.and_eq_true, decide_eq_true_eq] at *
  unfold middle
  have : (0 : Int) ≤ sameMs := by decide
  refine ⟨⟨?_, ?_⟩, ⟨?_, ?_⟩, ⟨?_, ?_⟩⟩ <;> (repeat' split) <;> omega

/-- An episode with the same opening agrees near the start only. -/
theorem a_shared_opening_never_fits (a : Option Int) (off : Int) : judge a none none ≠ .fits off := by
  cases a <;> simp [judge]

/-- What is cut out or put in (adverts, a logo) adds up in one direction. With both ends alike there's none in between, so the
    whole of it is in time and not just the three places. -/
theorem in_time_between (shift : Int → Int) (up : ∀ s t, s ≤ t → shift s ≤ shift t) (a m z off : Int)
    (h : judge (some (shift a)) (some (shift m)) (some (shift z)) = .fits off) (t : Int) (h1 : a ≤ t) (h2 : t ≤ z) :
    shift t - off ≤ sameMs ∧ off - shift t ≤ sameMs := by
  obtain ⟨x, y, w, hx, _, hw, nx, _, nw⟩ := fits_everywhere _ _ _ off h
  cases hx; cases hw
  have := up a t h1
  have := up t z h2
  simp only [near, Bool.and_eq_true, decide_eq_true_eq] at nx nw
  omega

theorem in_time_between_down (shift : Int → Int) (down : ∀ s t, s ≤ t → shift t ≤ shift s) (a m z off : Int)
    (h : judge (some (shift a)) (some (shift m)) (some (shift z)) = .fits off) (t : Int) (h1 : a ≤ t) (h2 : t ≤ z) :
    shift t - off ≤ sameMs ∧ off - shift t ≤ sameMs := by
  obtain ⟨x, y, w, hx, _, hw, nx, _, nw⟩ := fits_everywhere _ _ _ off h
  cases hx; cases hw
  have := down a t h1
  have := down t z h2
  simp only [near, Bool.and_eq_true, decide_eq_true_eq] at nx nw
  omega

/-- A copy that was looked at. [both]: the compared tracks are in one language, so nothing found means it's something else; a dub
    alone can be too much talk to tell. [anyway]: the viewer said to play it although that isn't known. [heardAll]: every place could
    be read and had sound in it. -/
structure Looked where
  fit : Fit
  both : Bool
  heardAll : Bool
  anyway : Bool
  deriving DecidableEq

/-- It's another film or episode: never played, nor offered as a stream to switch to -/
def another (c : Looked) : Bool := decide (c.fit = .nowhere) && c.both && c.heardAll

def knownNot (c : Looked) : Bool := another c || decide (c.fit = .moves)

def asks (c : Looked) : Bool :=
  !knownNot c && (decide (c.fit = .unsure) || decide (c.fit = .nowhere))

def isPlayed (c : Looked) : Bool :=
  match c.fit with
  | .fits _ => true
  | _ => asks c && c.anyway

theorem never_unchecked (c : Looked) (h : isPlayed c = true) : (∃ off, c.fit = .fits off) ∨ c.anyway = true := by
  unfold isPlayed at h
  split at h
  · rename_i off e; exact .inl ⟨off, e⟩
  · simp only [Bool.and_eq_true] at h; exact .inr h.2

theorem another_never_plays (c : Looked) (h : another c = true) : isPlayed c = false := by
  have hf : c.fit = .nowhere := by
    simp only [another, Bool.and_eq_true, decide_eq_true_eq] at h; exact h.1.1
  simp [isPlayed, hf, asks, knownNot, h]

theorem cut_never_plays (c : Looked) (h : c.fit = .moves) : isPlayed c = false := by simp [isPlayed, h, asks, knownNot]

/-- The viewer is only asked about what isn't known. -/
theorem asks_only_without_an_answer (c : Looked) (h : asks c = true) : knownNot c = false ∧ ∀ off, c.fit ≠ .fits off := by
  simp only [asks, Bool.and_eq_true, Bool.not_eq_true', Bool.or_eq_true, decide_eq_true_eq] at h
  refine ⟨h.1, fun off e => ?_⟩
  rcases h.2 with h | h <;> rw [e] at h <;> cases h

inductive Outcome | play (at_ : Nat) | ask (at_ : Nat) | switch | stay deriving DecidableEq

/-- The first that fits, in the pool's order. Only when none does is the viewer asked about one that isn't known, and only without
    one of those about another stream. -/
def outcome (l : List Looked) (link : Bool) : Outcome :=
  match l.findIdx? isPlayed with
  | some i => .play i
  | none => match l.findIdx? asks with
    | some i => .ask i
    | none => if link then .switch else .stay

theorem one_that_fits_is_played (l : List Looked) (link : Bool) (c : Looked) (hc : c ∈ l) (off : Int) (h : c.fit = .fits off) :
    ∃ i, outcome l link = .play i := by
  have hp : isPlayed c = true := by simp [isPlayed, h]
  unfold outcome
  cases hf : l.findIdx? isPlayed with
  | some i => exact ⟨i, rfl⟩
  | none => have := List.findIdx?_eq_none_iff.mp hf c hc; simp [hp] at this

/-! The spare has the first one's place in the player, so it's held to the same: until it was compared it isn't one. One that is
  the same file on another host has its answer already. -/

/-- [known]: what was found of this file before. [looked]: what comparing it says, once that's done -/
def spareReady (known looked : Option Fit) : Bool := match known <|> looked with | some (.fits _) => true | _ => false

theorem spare_was_compared (known looked : Option Fit) (h : spareReady known looked = true) :
    ∃ off, known = some (.fits off) ∨ looked = some (.fits off) := by
  unfold spareReady at h
  cases known <;> cases looked <;> simp at h <;> split at h <;> simp_all

/-- Giving up the picture comes last. -/
theorem switch_is_last (l : List Looked) (link : Bool) (h : outcome l link = .switch) : ∀ c ∈ l, isPlayed c = false ∧ asks c = false := by
  unfold outcome at h
  split at h
  · cases h
  · rename_i hp
    split at h
    · cases h
    · rename_i ha
      exact fun c hc => ⟨List.findIdx?_eq_none_iff.mp hp c hc, List.findIdx?_eq_none_iff.mp ha c hc⟩

/-- What was found and what the viewer sets are two numbers: the menu only shows and saves theirs, and a reset takes only theirs away. -/
structure Placed where
  found : Int     -- the copy has it this much later
  viewer : Int    -- they want it this much later than that
  deriving DecidableEq

def later (p : Placed) : Int := p.viewer - p.found
def nudge (p : Placed) (viewer : Int) : Placed := { p with viewer }

/-- The sound of the video's moment `t` is at `t + found` in the copy, and is heard at `t` when the viewer moved nothing. -/
theorem in_place (found t : Int) : (t + found) + later { found, viewer := 0 } = t := by simp [later]; omega

theorem reset_keeps_what_was_found (p : Placed) (v : Int) : later (nudge (nudge p v) 0) = -p.found := by simp [later, nudge]

/-! How much is read. The narrow look is at all three places at once; a wide one only when nothing stood out, the lengths say
  that it's shifted, or the third place isn't near the other two, and then two of them at the most. -/

def narrowMs : Nat := 2000
def wideMs : Nat := 30000
def pieceMs (both : Bool) : Nat := if both then 5000 else 15000
def lookMs (reach piece : Nat) : Nat := 2 * reach + piece

/-- Three narrow looks, each once more a bit further on, and before that, with another length or nothing found (or after it, for the third place), up to two wide ones -/
def mostMs (both : Bool) : Nat := 3 * lookMs narrowMs (pieceMs both) + 2 * lookMs wideMs (pieceMs both) + 6 * lookMs narrowMs (pieceMs both)

theorem same_length_is_cheap : 3 * lookMs narrowMs (pieceMs true) = 27000 := rfl
theorem never_more_than (both : Bool) : mostMs both ≤ 321000 := by cases both <;> decide

/-! ## 6. Listening on (phone: `BorrowListen`)

  What three places couldn't tell, more of them may. The video goes on with its own sound meanwhile. A place alone says nothing,
  as a chance likeness is one place: only shifts that a second place has too are counted. And they have to be found near the start,
  in the middle and near the end, as in section 5, so an opening two episodes share is still not enough however often it's heard. -/

structure Hit where
  place : Nat
  third : Nat      -- 0: near the start, 1: in the middle, 2: near the end
  off : Int
  deriving DecidableEq

def backed (hs : List Hit) (h : Hit) : Bool := hs.any fun g => decide (g.place ≠ h.place) && near g.off h.off
def counted (hs : List Hit) : List Hit := hs.filter (backed hs)
def covers (hs : List Hit) : Bool := hs.any (·.third = 0) && hs.any (·.third = 1) && hs.any (·.third = 2)
def alike (hs : List Hit) : Bool := hs.all fun a => hs.all fun b => near a.off b.off

inductive Heard | fits | moves | on deriving DecidableEq

def verdict (hs : List Hit) : Heard :=
  if covers (counted hs) then (if alike (counted hs) then .fits else .moves) else .on

/-- It's held to what section 5 asks: three places far apart that agree. -/
theorem listening_asks_no_less (hs : List Hit) (h : verdict hs = .fits) :
    ∃ a ∈ hs, ∃ m ∈ hs, ∃ z ∈ hs, a.third = 0 ∧ m.third = 1 ∧ z.third = 2 ∧
      judge (some a.off) (some m.off) (some z.off) = .fits (middle a.off m.off z.off) := by
  unfold verdict at h
  split at h
  · rename_i hc
    split at h
    · rename_i ha
      simp only [covers, Bool.and_eq_true, List.any_eq_true, decide_eq_true_eq] at hc
      obtain ⟨⟨⟨a, ha', h0⟩, ⟨m, hm', h1⟩⟩, ⟨z, hz', h2⟩⟩ := hc
      simp only [alike, List.all_eq_true] at ha
      have am := ha a ha' m hm'
      have mz := ha m hm' z hz'
      have az := ha a ha' z hz'
      exact ⟨a, (List.mem_filter.mp ha').1, m, (List.mem_filter.mp hm').1, z, (List.mem_filter.mp hz').1, h0, h1, h2,
        by simp [judge, am, mz, az]⟩
    · cases h
  · cases h

/-- Places in one part of the video never decide anything, however many: an opening, or the credits. -/
theorem one_part_never_decides (hs : List Hit) (k : Nat) (h : ∀ x ∈ hs, x.third = k) : verdict hs = .on := by
  have hc : covers (counted hs) = false := by
    cases hv : covers (counted hs) with
    | false => rfl
    | true =>
      simp only [covers, Bool.and_eq_true, List.any_eq_true, decide_eq_true_eq] at hv
      obtain ⟨⟨⟨a, ha, h0⟩, ⟨m, hm, h1⟩⟩, _⟩ := hv
      have := h a (List.mem_filter.mp ha).1
      have := h m (List.mem_filter.mp hm).1
      omega
  simp [verdict, hc]

/-- A likeness that no other place has isn't counted, so it can't stand in the way either. -/
theorem chance_isnt_counted (hs : List Hit) (h : Hit) (hn : backed hs h = false) : h ∉ counted hs := by
  intro hm; have := (List.mem_filter.mp hm).2; simp [hn] at this

/-- It ends: after so many places the viewer is asked, as before. On data that's counted it's fewer. -/
def mostPlaces (free : Bool) : Nat := if free then 15 else 5
def goesOn (free : Bool) (looked : Nat) (hs : List Hit) : Bool := decide (verdict hs = .on) && decide (looked < mostPlaces free)

theorem it_ends (free : Bool) (looked : Nat) (hs : List Hit) (h : mostPlaces free ≤ looked) : goesOn free looked hs = false := by
  simp [goesOn]; omega

/-! Whether a copy is in pieces takes a few dozen looks of its own to find out, in which nothing else is found. So it's only asked once two places
  disagree, or when listening ends without an answer: a copy that only needs a shift never waits for it. -/

def disagree (hs : List Hit) : Bool := hs.any fun a => hs.any fun b => !near a.off b.off

/-- `tried`: it was, for this copy. `ended`: listening has come to its end, or has just enough time left for this. -/
def asksPieces (hs : List Hit) (tried ended : Bool) : Bool := !tried && !hs.isEmpty && (disagree hs || ended)

theorem one_shift_doesnt_wait (hs : List Hit) (tried : Bool) (h : alike hs = true) : asksPieces hs tried false = false := by
  have : disagree hs = false := by
    simp only [alike, List.all_eq_true] at h
    simp only [disagree, List.any_eq_false]
    intro a ha hb
    simp only [List.any_eq_true] at hb
    obtain ⟨b, hb, hn⟩ := hb
    simp [h a ha b hb] at hn
  simp [asksPieces, this]

/-- None that was found anywhere is given up without it: what was found to be in pieces before still is. -/
theorem not_given_up_untried (hs : List Hit) (h : hs ≠ []) : asksPieces hs false true = true := by
  cases hs <;> simp_all [asksPieces]

theorem only_once (hs : List Hit) (ended : Bool) : asksPieces hs true ended = false := rfl

/-- What listening found can all be in one part. So it's only taken to be in pieces when shifts that are backed cover the whole video, as for `verdict`. -/
def mayBePieces (hs : List Hit) : Bool := covers (counted hs)

/-- An opening that two episodes share is never a copy in pieces, however often it was heard, nor with the same credits. -/
theorem one_part_is_never_pieces (hs : List Hit) (k : Nat) (hk : k ≤ 2) (h : ∀ x ∈ hs, x.third ≠ k) : mayBePieces hs = false := by
  cases hv : mayBePieces hs with
  | false => rfl
  | true =>
    simp only [mayBePieces, covers, Bool.and_eq_true, List.any_eq_true, decide_eq_true_eq] at hv
    obtain ⟨⟨⟨a, ha, h0⟩, ⟨m, hm, h1⟩⟩, ⟨z, hz, h2⟩⟩ := hv
    have := h a (List.mem_filter.mp ha).1
    have := h m (List.mem_filter.mp hm).1
    have := h z (List.mem_filter.mp hz).1
    omega

theorem nothing_to_go_on_from (tried ended : Bool) : asksPieces [] tried ended = false := by simp [asksPieces]

/-- What was found takes the place of what the viewer set by ear while it wasn't known: the two don't add up. -/
def landed (_ : Placed) (found : Int) : Placed := { found, viewer := 0 }

theorem lands_in_place (p : Placed) (found t : Int) : (t + found) + later (landed p found) = t := in_place found t

/-! *Play anyway* is for a copy that may still be the right one. What was found to be another episode meanwhile isn't offered any
  more, whichever was offered first, and one that is known to be cut only when there's no other. All have one time together. -/

inductive Kind | maybe | cut | another
  deriving DecidableEq

def firstOf (k : Kind) : List Kind → Option Nat
  | [] => none
  | x :: rest => if x = k then some 0 else (firstOf k rest).map (· + 1)

def offers (l : List Kind) : Option Nat := match firstOf .maybe l with
  | some n => some n
  | none => firstOf .cut l

theorem firstOf_is (k : Kind) : ∀ (l : List Kind) (n : Nat), firstOf k l = some n → l[n]? = some k
  | [], n, h => by simp [firstOf] at h
  | x :: rest, n, h => by
    unfold firstOf at h
    split at h
    · next hx => cases h; simp [hx]
    · simp only [Option.map_eq_some_iff] at h
      obtain ⟨m, hm, rfl⟩ := h
      simpa using firstOf_is k rest m hm

theorem never_another (l : List Kind) (n : Nat) (h : offers l = some n) : l[n]? = some .maybe ∨ l[n]? = some .cut := by
  unfold offers at h
  split at h
  · next m hm => cases h; exact .inl (firstOf_is _ _ _ hm)
  · exact .inr (firstOf_is _ _ _ h)

theorem a_cut_one_waits (l : List Kind) (n : Nat) (h : firstOf .maybe l = some n) : offers l = some n := by simp [offers, h]

/-- When the listening ends, for a copy begun with at `now`, with all of them begun at `began` -/
def endsAt (began now most : Nat) : Nat := max now (began + most)

theorem one_time_for_all (began now most : Nat) (h : now ≤ began + most) : endsAt began now most = began + most := Nat.max_eq_right h

/-! ## 7. Hearing only the checked stretch during a manual pick.
  One of the two places must be in the middle third. A shared opening (even together with
  shared credits) cannot open the mixer. Only the regular verdict can remove the bounds. -/

def corroborates (here other : Hit) : Bool :=
  decide (here.third ≠ other.third) && (here.third == 1 || other.third == 1) &&
    decide (here.place + 15000 ≤ other.place ∨ other.place + 15000 ≤ here.place) &&
    near here.off other.off

theorem shared_titles_insufficient (a b : Hit) (ha : a.third ≠ 1) (hb : b.third ≠ 1) :
    corroborates a b = false := by simp [corroborates, ha, hb]

theorem independent_match (a b : Hit) (h : corroborates a b) :
    a.third ≠ b.third ∧ (a.place + 15000 ≤ b.place ∨ b.place + 15000 ≤ a.place) ∧
    near a.off b.off = true := by
  simp only [corroborates, Bool.and_eq_true, decide_eq_true_eq] at h
  exact ⟨h.1.1.1, h.1.2, h.2⟩

/-- The mixer checks whole output buffers, in frames, including after a seek. -/
def within (lo hi first count : Int) : Bool := decide (lo ≤ first ∧ first + count ≤ hi)

theorem only_checked_frames (lo hi first count i : Int) (h : within lo hi first count)
    (h₁ : first ≤ i) (h₂ : i < first + count) : lo ≤ i ∧ i < hi := by
  simp [within] at h
  omega

theorem past_end_is_own (lo hi first count : Int) (h : hi < first + count) :
    within lo hi first count = false := by simp [within]; omega

/-- The fixed observations and the optional local observation arrive one at a time. -/
inductive Observation where
  | fixed (slot : Fin 3) (hit : Hit)
  | nearby (hit : Hit)

structure Checks where
  slots : Fin 3 → Option Int
  hits : List Hit
  preview : Option Hit

def observe (s : Checks) : Observation → Checks
  | .fixed i h => { s with slots := fun j => if j = i then some h.off else s.slots j, hits := h :: s.hits }
  | .nearby h => { s with preview := some h }

def fixedOnly : Observation → Bool
  | .fixed .. => true
  | .nearby .. => false

/-- Removing all local looks, wherever interleaved, preserves both the verdict inputs and the cut search. -/
theorem same_evidence (xs : List Observation) (s t : Checks) (a : s.slots = t.slots) (b : s.hits = t.hits) :
    (xs.foldl observe s).slots = ((xs.filter fixedOnly).foldl observe t).slots ∧
    (xs.foldl observe s).hits = ((xs.filter fixedOnly).foldl observe t).hits := by
  induction xs generalizing s t with
  | nil => exact ⟨a, b⟩
  | cons x xs ih =>
    cases x with
    | fixed i h =>
      simp only [List.filter_cons, fixedOnly, ite_true, List.foldl_cons]
      apply ih <;> simp [observe, a, b]
    | nearby h =>
      simp only [List.filter_cons, fixedOnly, Bool.false_eq_true, ite_false, List.foldl_cons]
      exact ih _ _ a b

/-- The local sample is extra. It never fills in a missing fixed check, even on a perfect match. -/
def withPreview (here other : Hit) (now : Nat) (free buffered budget : Bool)
    (first mid last : Option Int) : Bool × Fit :=
  (free && buffered && budget && corroborates here other &&
    decide (here.place ≤ now ∧ now + 5500 ≤ here.place + 15000), judge first mid last)

theorem still_needs_all_three (here other : Hit) (now : Nat) (free buffered budget : Bool)
    (a m z : Option Int) (off : Int)
    (h : (withPreview here other now free buffered budget a m z).2 = .fits off) :
    ∃ x y w, a = some x ∧ m = some y ∧ z = some w ∧ near off x = true ∧ near off y = true ∧ near off w = true :=
  fits_everywhere a m z off h

theorem no_short_preview (here other : Hit) (now : Nat) (free buffered budget : Bool)
    (a m z : Option Int) (h : (withPreview here other now free buffered budget a m z).1) :
    free ∧ buffered ∧ budget ∧ now + 5500 ≤ here.place + 15000 := by
  simp only [withPreview, Bool.and_eq_true, decide_eq_true_eq] at h
  exact ⟨h.1.1.1.1, h.1.1.1.2, h.1.1.2, h.2.2⟩
/-! ## 8. While the regular check runs, hear only contiguous stretches already checked.
  Each new measurement uses the original playback map, so the allowed error cannot accumulate. -/

structure Extension where
  start : Nat
  now : Nat
  current : Bool
  renderedFade : Bool
  /-- The same five seconds of each track in video time, excluding the search margins. -/
  filmQuiet : Bool
  copyQuiet : Bool
  /-- The film's same five seconds, out of the longer recording: that one can be of another track. -/
  longFilmQuiet : Bool
  /-- Measured offset at a start and length. Missing samples give no offset yet. -/
  measure : Nat → Nat → Option Int

def Extension.residual (e : Extension) : Option Int :=
  if e.filmQuiet != e.copyQuiet then none
  else if e.filmQuiet then (if e.longFilmQuiet then e.measure e.start 10000 else none)
  else e.measure e.start 5000

/-- One preview owns the pending check. Each key names one boundary and preferred track.
    Remember only the length to request, never a match or any samples. -/
structure CheckKey where
  start : Nat
  track : Option Nat
  deriving DecidableEq

def retryLength (pending : Option CheckKey) (key : CheckKey) : Nat :=
  if pending = some key then 10000 else 5000

theorem retries_stay_long (key : CheckKey) : retryLength (some key) key = 10000 := by
  simp [retryLength]

theorem fresh_check_on_change (old key : CheckKey)
    (h : old.start ≠ key.start ∨ old.track ≠ key.track) :
    retryLength (some old) key = 5000 := by
  have ne : old ≠ key := by intro eq; subst old; simp at h
  simp [retryLength, ne]

def admits (lo hi : Nat) (e : Extension) : Bool :=
  (e.current && !e.renderedFade) && decide (e.start = hi ∧ lo ≤ e.now ∧ e.now < hi) &&
    match e.residual with
    | none => false
    | some d => near d 0

def advance (lo hi : Nat) (e : Extension) : Nat :=
  if admits lo hi e then hi + 5000 else hi

theorem one_quiet_side_stops (lo hi : Nat) (e : Extension) (h : e.filmQuiet ≠ e.copyQuiet) :
    advance lo hi e = hi := by
  simp [advance, admits, Extension.residual, h]

/-- A longer recording with sound there says nothing about a quiet copy, whatever it measures. -/
theorem longer_recording_still_quiet (lo hi : Nat) (e : Extension)
    (quiet : e.filmQuiet ∧ e.copyQuiet) (other : e.longFilmQuiet = false) :
    advance lo hi e = hi := by
  simp [advance, admits, Extension.residual, quiet.1, quiet.2, other]

theorem waiting_does_not_extend (lo hi : Nat) (e : Extension)
    (quiet : e.filmQuiet ∧ e.copyQuiet) (missing : e.measure e.start 10000 = none) :
    advance lo hi e = hi := by
  simp [advance, admits, Extension.residual, quiet.1, quiet.2, missing]

/-- The speaker may already have the fade even while the player clock is behind it. -/
theorem no_reopen_after_fade (lo hi : Nat) (e : Extension) (h : e.renderedFade) :
    advance lo hi e = hi := by
  simp [advance, admits, h]

theorem extension_checked (lo hi : Nat) (e : Extension) (h : hi < advance lo hi e) :
    e.current ∧ e.start = hi ∧ lo ≤ e.now ∧ e.now < hi ∧
    ∃ d, e.residual = some d ∧ -100 ≤ d ∧ d ≤ 100 := by
  unfold advance at h
  split at h
  · rename_i he
    simp only [admits, Bool.and_eq_true, decide_eq_true_eq] at he
    obtain ⟨⟨⟨a, _⟩, b, c, f⟩, g⟩ := he
    refine ⟨a, b, c, f, ?_⟩
    cases hd : e.residual with
    | none => simp [hd] at g
    | some d =>
      simp [hd, near, sameMs] at g
      exact ⟨d, rfl, by omega, by omega⟩
  · omega

theorem quiet_needs_match (lo hi : Nat) (e : Extension) (h : hi < advance lo hi e)
    (quiet : e.filmQuiet ∨ e.copyQuiet) :
    e.filmQuiet ∧ e.copyQuiet ∧ e.longFilmQuiet ∧ ∃ d, e.measure hi 10000 = some d ∧ -100 ≤ d ∧ d ≤ 100 := by
  obtain ⟨_, eq, _, _, d, matched, bounds⟩ := extension_checked lo hi e h
  cases a : e.filmQuiet <;> cases b : e.copyQuiet <;>
    simp [Extension.residual, a, b, eq] at quiet matched ⊢
  exact ⟨matched.1, d, matched.2, bounds⟩

/-- Every millisecond added, even over many checks, belongs to an accepted measurement. -/
theorem no_unchecked_gap (lo hi t : Nat) (xs : List Extension)
    (h : hi ≤ t) (ht : t < xs.foldl (advance lo) hi) :
    ∃ e ∈ xs, admits lo e.start e ∧ e.start ≤ t ∧ t < e.start + 5000 := by
  induction xs generalizing hi with
  | nil => simp only [List.foldl_nil] at ht; omega
  | cons e xs ih =>
    simp only [List.foldl_cons] at ht
    by_cases before : t < advance lo hi e
    · have eq := (extension_checked lo hi e (by omega)).2.1
      refine ⟨e, List.mem_cons_self, ?_⟩
      rw [eq]
      unfold advance at before
      split at before
      · exact ⟨by assumption, h, before⟩
      · omega
    · obtain ⟨f, hf, ok⟩ := ih _ (by omega) ht
      exact ⟨f, List.mem_cons_of_mem _ hf, ok⟩

end BorrowSync
