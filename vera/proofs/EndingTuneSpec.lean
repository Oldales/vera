/-
Where the credits start, by the ending two episodes of a show share (EndingTune.kt, EndingEar.kt, `veraUpNextAt` in PhoneHooks.kt).

Most shows play the same music under their credits. The phone keeps a small print of an episode's last minutes and compares the
next episode's with it, as its sound loads, before it plays. What both end with is where the credits are. It only says when the
Up Next card comes, and only when nobody else knows. The card does what it does at any other time: when its countdown runs out,
the next episode starts and this one is watched. Closing the player is another matter: there only the looked-up time counts.

Times are in steps of 1/16 s from where the prints begin, unless they say ms.
-/

/-- A stretch both episodes have: where it begins and ends in the one that plays and in the one before. -/
structure Stretch where
  start : Nat
  stop : Nat
  start' : Nat
  stop' : Nat
deriving Repr, DecidableEq

def nearEnd : Nat := 240      -- 15 s
def before : Nat := 128       -- 8 s
def shortest : Nat := 240     -- 15 s
def most : Nat := 1433        -- of the 32 signs of 8 s, 35 in 100: with fewer that differ it's alike

/-- `now` and `old`: how many steps the two prints have. -/
def endsBoth (now old : Nat) (s : Stretch) : Bool :=
  decide (now ≤ s.stop + nearEnd) && decide (old ≤ s.stop' + nearEnd)

def long (s : Stretch) : Nat := s.stop - s.start

/-- The longest of those that end both. -/
def longest (now old : Nat) : List Stretch → Option Stretch
  | [] => none
  | s :: rest =>
    match longest now old rest with
    | none => if endsBoth now old s then some s else none
    | some r => if endsBoth now old s && decide (long r < long s) then some s else some r

/-- A moment of both, going back from where the stretch begins: not heard in one of them, silent in one of them, or how many signs differ. -/
inductive Moment
  | unheard
  | quiet
  | loud (differ : Nat)
deriving Repr, DecidableEq

/-- How many signs differ in the `n` moments before the stretch where both have sound. Silence is passed over, a hole isn't. -/
def lookBack : Nat → Nat → List Moment → Option Nat
  | 0, sum, _ => some sum
  | _ + 1, _, [] => none
  | _ + 1, _, .unheard :: _ => none
  | n + 1, sum, .quiet :: rest => lookBack (n + 1) sum rest
  | n + 1, sum, .loud d :: rest => lookBack n (sum + d) rest

/-- What's before the stretch was heard in both, and it's something else. -/
def differs (back : List Moment) : Bool :=
  match lookBack before 0 back with
  | some sum => decide (most ≤ sum)
  | none => false

/-- It counts when it's long enough, and when what's before it differs. -/
def counts (back : Stretch → List Moment) (s : Stretch) : Bool :=
  decide (shortest ≤ long s) && differs (back s)

/-- `sharp` finds the edges of the stretch, by whatever it does: it has to last until near the end after that too. -/
def sharedFrom (now old : Nat) (sharp : Stretch → Stretch) (back : Stretch → List Moment) (all : List Stretch) : Option Nat :=
  match longest now old all with
  | some s => if endsBoth now old (sharp s) && counts back (sharp s) then some (sharp s).start else none
  | none => none

theorem longest_ends_both (now old : Nat) : ∀ (all : List Stretch) (s : Stretch),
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

/-- A tune in the middle of the story never counts, however alike and wherever its edges are found: it has to last until 15 s before
    the end or later, for 15 s, with something else before it. -/
theorem a_tune_in_the_story_never_counts (now old : Nat) (sharp : Stretch → Stretch) (back : Stretch → List Moment) (all : List Stretch)
    (a : Nat) (h : sharedFrom now old sharp back all = some a) : ∃ s : Stretch, s.start = a ∧ now ≤ s.stop + nearEnd ∧
      old ≤ s.stop' + nearEnd ∧ a + shortest ≤ s.stop ∧ differs (back s) = true := by
  unfold sharedFrom at h
  split at h
  · rename_i s hs
    split at h
    · rename_i hc
      simp only [endsBoth, counts, Bool.and_eq_true, decide_eq_true_eq] at hc
      have hl : long (sharp s) = (sharp s).stop - (sharp s).start := rfl
      simp at h
      exact ⟨sharp s, h, hc.1.1, hc.1.2, by have : shortest = 240 := rfl; omega, hc.2.2⟩
    · simp at h
  · simp at h

theorem alike_adds_nothing : ∀ (back : List Moment) (n sum r : Nat), (∀ d, Moment.loud d ∈ back → d = 0) →
    lookBack n sum back = some r → r = sum
  | _, 0, sum, r, _, e => by simp [lookBack] at e; exact e.symm
  | [], n + 1, _, _, _, e => by simp [lookBack] at e
  | .unheard :: _, n + 1, _, _, _, e => by simp [lookBack] at e
  | .quiet :: rest, n + 1, sum, r, h, e =>
    alike_adds_nothing rest (n + 1) sum r (fun d hd => h d (List.mem_cons_of_mem _ hd)) (by simpa [lookBack] using e)
  | .loud d :: rest, n + 1, sum, r, h, e => by
    have hd : d = 0 := h d List.mem_cons_self
    subst hd
    exact alike_adds_nothing rest n sum r (fun d hd => h d (List.mem_cons_of_mem _ hd)) (by simpa [lookBack] using e)

/-- The same episode once more (seen again, or under another name) says nothing, also after a silence: what's before is alike too. -/
theorem the_same_episode_never_counts (back : Stretch → List Moment) (s : Stretch) (h : ∀ d, Moment.loud d ∈ back s → d = 0) :
    counts back s = false := by
  have : differs (back s) = false := by
    unfold differs
    split
    · rename_i sum e
      have := alike_adds_nothing (back s) before 0 sum h e
      subst this
      decide
    · rfl
  simp [counts, this]

theorem enough_was_heard : ∀ (back : List Moment) (n sum r : Nat), lookBack n sum back = some r → n ≤ back.length
  | _, 0, _, _, _ => Nat.zero_le _
  | [], n + 1, _, _, e => by simp [lookBack] at e
  | .unheard :: _, n + 1, _, _, e => by simp [lookBack] at e
  | .quiet :: rest, n + 1, sum, r, e => by
    have := enough_was_heard rest (n + 1) sum r (by simpa [lookBack] using e)
    simp; omega
  | .loud d :: rest, n + 1, sum, r, e => by
    have := enough_was_heard rest n (sum + d) r (by simpa [lookBack] using e)
    simp; omega

/-- Also when it was heard only from a jump on: what's found is never within 8 s of where the hearing began. -/
theorem never_where_the_hearing_began (back : Stretch → List Moment) (s : Stretch) (h : (back s).length < before) : counts back s = false := by
  have : differs (back s) = false := by
    unfold differs
    split
    · rename_i sum e
      have := enough_was_heard (back s) before 0 sum e
      omega
    · rfl
  simp [counts, this]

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
