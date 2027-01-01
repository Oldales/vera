/-
Where the credits start, by the ending two episodes of a show share (EndingTune.kt, EndingEar.kt, `veraUpNextAt` in PhoneHooks.kt).

Most shows play the same music under their credits. The phone keeps a small print of an episode's last minutes and compares the
next episode's with it, as its sound loads, before it plays. What both end with is where the credits are. It only says when the
Up Next card comes, and only when nobody else knows: it never marks anything watched and never skips.

Times are in steps of 1/16 s from where the prints begin, unless they say ms.
-/

/-- A stretch both episodes have: where it begins and ends in the one that plays and in the one before. -/
structure Stretch where
  start : Nat
  stop : Nat
  start' : Nat
  stop' : Nat
deriving Repr, DecidableEq

/-- What is known of an episode's end: `steps` long, and heard without a hole from `from_` on. -/
structure Print where
  steps : Nat
  from_ : Nat
deriving Repr, DecidableEq

def nearEnd : Nat := 240      -- 15 s
def before : Nat := 128       -- 8 s
def shortest : Nat := 240     -- 15 s

def endsBoth (now old : Print) (s : Stretch) : Bool :=
  decide (now.steps ≤ s.stop + nearEnd) && decide (old.steps ≤ s.stop' + nearEnd)

def long (s : Stretch) : Nat := s.stop - s.start

/-- The longest of those that end both. -/
def longest (now old : Print) : List Stretch → Option Stretch
  | [] => none
  | s :: rest =>
    match longest now old rest with
    | none => if endsBoth now old s then some s else none
    | some r => if endsBoth now old s && decide (long r < long s) then some s else some r

/-- It counts when it's long enough, and when there is something before it in both that differs: 8 s that were heard. -/
def counts (now old : Print) (s : Stretch) : Bool :=
  decide (shortest ≤ long s) && decide (now.from_ + before ≤ s.start) && decide (old.from_ + before ≤ s.start')

def sharedFrom (now old : Print) (all : List Stretch) : Option Nat :=
  match longest now old all with
  | some s => if counts now old s then some s.start else none
  | none => none

theorem longest_ends_both (now old : Print) : ∀ (all : List Stretch) (s : Stretch),
    longest now old all = some s → endsBoth now old s = true
  | [], s, h => by simp [longest] at h
  | x :: rest, s, h => by
    unfold longest at h
    split at h
    · split at h
      · simp_all
      · simp at h
    · rename_i r hr
      split at h
      · rename_i hx
        have : x = s := by simpa using h
        subst this
        simp at hx
        exact hx.1
      · have : r = s := by simpa using h
        subst this
        exact longest_ends_both now old rest r hr

/-- A tune in the middle of the story never counts, however alike: it has to last until 15 s before the end or later. -/
theorem a_tune_in_the_story_never_counts (now old : Print) (all : List Stretch) (a : Nat)
    (h : sharedFrom now old all = some a) : ∃ s : Stretch, s.start = a ∧ now.steps ≤ s.stop + nearEnd ∧ old.steps ≤ s.stop' + nearEnd ∧
      a + shortest ≤ s.stop := by
  unfold sharedFrom at h
  split at h
  · rename_i s hs
    split at h
    · rename_i hc
      have he := longest_ends_both now old all s hs
      simp only [endsBoth, Bool.and_eq_true, decide_eq_true_eq] at he
      simp only [counts, Bool.and_eq_true, decide_eq_true_eq] at hc
      have hl : long s = s.stop - s.start := rfl
      simp at h
      exact ⟨s, h, he.1, he.2, by have : shortest = 240 := rfl; omega⟩
    · simp at h
  · simp at h

/-- The same episode once more (seen again, or under another name) is alike from the first thing heard: that says nothing. -/
theorem the_same_episode_never_counts (now old : Print) (s : Stretch) (h : s.start ≤ now.from_ ∨ s.start' ≤ old.from_) :
    counts now old s = false := by
  cases hc : counts now old s with
  | false => rfl
  | true => simp only [counts, Bool.and_eq_true, decide_eq_true_eq] at hc; have : before = 128 := rfl; omega

/-- Also when it was heard only from a jump on: what's found is never where the hearing began. -/
theorem never_where_the_hearing_began (now old : Print) (all : List Stretch) (a : Nat)
    (h : sharedFrom now old all = some a) : now.from_ + before ≤ a := by
  unfold sharedFrom at h
  split at h
  · split at h
    · rename_i hc
      simp only [counts, Bool.and_eq_true, decide_eq_true_eq] at hc
      simp at h
      omega
    · simp at h
  · simp at h

/-! The card (`veraUpNextAt`), in ms. `online`: where the credits start by what Vera looked up; `heard`: by the sound;
`window`: how long before the end without either (0: the viewer turned the card off). -/

def credible (c duration : Nat) : Bool := decide (3 * duration < 5 * c) && decide (c + 5000 ≤ duration)

def inCredits (c duration countdownSec : Nat) : Nat := min (c + 10000) (max c (duration - (countdownSec + 2) * 1000))

def cardAt (online heard : Option Nat) (duration countdownSec window : Nat) : Option Nat :=
  match online with
  | some c => some (inCredits c duration countdownSec)
  | none =>
    if window = 0 then none
    else match heard with
      | some h => if credible h duration then some (inCredits h duration countdownSec) else some (duration - window)
      | none => some (duration - window)

/-- What was looked up always wins. -/
theorem looked_up_wins (c : Nat) (heard : Option Nat) (d n w : Nat) :
    cardAt (some c) heard d n w = cardAt (some c) none d n w := rfl

/-- Card turned off: hearing the credits doesn't bring it back. -/
theorem off_stays_off (heard : Option Nat) (d n : Nat) : cardAt none heard d n 0 = none := rfl

/-- Nothing heard: as before. -/
theorem nothing_heard_changes_nothing (d n w : Nat) (h : w ≠ 0) : cardAt none none d n w = some (d - w) := by
  simp [cardAt, h]

/-- The card never comes before the credits that were heard, nor later than 10 s into them. -/
theorem card_in_the_heard_credits (h d n w a : Nat) (hc : credible h d = true) (hw : w ≠ 0)
    (e : cardAt none (some h) d n w = some a) : h ≤ a ∧ a ≤ h + 10000 := by
  simp [cardAt, hw, hc, inCredits] at e; omega

/-- It's never in the first 60% of the video, whatever was heard, when the window is at most a third of it. -/
theorem never_in_the_first_part (heard : Option Nat) (d n w a : Nat) (hw : 3 * w ≤ d)
    (e : cardAt none heard d n w = some a) : 3 * d ≤ 5 * a := by
  unfold cardAt at e
  cases heard with
  | none =>
    by_cases h0 : w = 0
    · simp [h0] at e
    · simp [h0] at e; omega
  | some h =>
    by_cases h0 : w = 0
    · simp [h0] at e
    · by_cases hc : credible h d = true
      · simp [h0, hc, inCredits] at e
        simp [credible] at hc
        omega
      · simp [h0, hc] at e; omega

/-! What is kept (`EndingStore`): a few prints for each show, the newest, one for each episode. -/

def keep (most : Nat) (episode : Nat) (have_ : List Nat) : List Nat :=
  (episode :: have_.filter (· ≠ episode)).take most

theorem keeps_few (most e : Nat) (l : List Nat) : (keep most e l).length ≤ most := by
  simp [keep]; omega

theorem keeps_the_newest (most e : Nat) (l : List Nat) (h : 0 < most) : (keep most e l).head? = some e := by
  cases most with
  | zero => omega
  | succ n => simp [keep]

/-- An episode is compared with others only. -/
def others (episode : Nat) (have_ : List Nat) : List Nat := have_.filter (· ≠ episode)

theorem never_with_itself (e : Nat) (l : List Nat) : e ∉ others e l := by
  simp [others]
