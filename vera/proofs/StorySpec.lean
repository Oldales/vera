/- The December story: which slide shows, and what a tap, a hold and Share do (the phone's VeraStory.kt, StoryPlace).

   A tap on the right goes on, one on the left goes back; past the last slide the story closes. A hold opens the menu
   with Share and Download, and letting go of that hold is no tap. While the menu is open or a picture is being made no
   tap moves the slide: the picture is of the slide that was held. -/
namespace Story

/-- [at] of `n` slides. `menu`: Share and Download are open. `making`: a picture of the slide [of] is on its way -/
structure State where
  at_ : Nat
  menu : Bool := false
  making : Option Nat := none
  closed : Bool := false
  deriving DecidableEq

inductive Event
  | next | back
  | hold
  | shut            -- the menu, without a choice
  | pick            -- Share or Download
  | made            -- the picture is there, or couldn't be made
  | slides (n : Nat) -- another answer: fewer or more slides
  deriving DecidableEq

def busy (s : State) : Bool := s.menu || s.making.isSome

def step (n : Nat) (s : State) : Event → State
  | .next => if busy s || s.closed then s else if s.at_ + 1 < n then { s with at_ := s.at_ + 1 } else { s with closed := true }
  | .back => if busy s || s.closed then s else { s with at_ := s.at_ - 1 }
  | .hold => if busy s || s.closed then s else { s with menu := true }
  | .shut => { s with menu := false }
  | .pick => if s.menu then { s with menu := false, making := some s.at_ } else s
  | .made => { s with making := none }
  | .slides m => { s with at_ := min s.at_ (m - 1) }

/-- The number of slides after an event -/
def count (n : Nat) : Event → Nat
  | .slides m => m
  | _ => n

/-- There is always a slide to show. -/
theorem in_range (n : Nat) (s : State) (e : Event) (h : s.at_ < n) (hm : 0 < count n e) : (step n s e).at_ < count n e := by
  cases e with
  | next => simp only [step, count]; split
            · exact h
            · split <;> simp_all
  | back => simp only [step, count]; split <;> simp_all <;> omega
  | hold => simp only [step, count]; split <;> simp_all
  | shut => simpa [step, count] using h
  | pick => simp only [step, count]; split <;> simp_all
  | made => simpa [step, count] using h
  | slides m => simp only [step, count] at *; omega

/-- The slide stays put while the menu is open or its picture is being made, whatever is tapped. -/
theorem held_slide_stays (n : Nat) (s : State) (e : Event) (h : busy s = true) (hs : ∀ m, e ≠ .slides m) :
    (step n s e).at_ = s.at_ ∧ (step n s e).closed = s.closed := by
  cases e with
  | next | back | hold => simp [step, h]
  | shut | made => simp [step]
  | pick => simp only [step]; split <;> simp
  | slides m => exact absurd rfl (hs m)

/-- The picture is of the slide that was held. -/
theorem picture_of_held (n : Nat) (s : State) (h : s.menu = true) : (step n s .pick).making = some s.at_ := by
  simp [step, h]

/-- The first slide has none before it: a tap on the left stays there, and doesn't close the story. -/
theorem first_stays (n : Nat) (s : State) (h : s.at_ = 0) : (step n s .back).at_ = 0 ∧ (step n s .back).closed = s.closed := by
  simp only [step]; split <;> simp [h]

/-- Only a tap on the right of the last slide closes it. -/
theorem closes_only_at_the_end (n : Nat) (s : State) (e : Event) (h : s.closed = false) (hc : (step n s e).closed = true) :
    e = .next ∧ n ≤ s.at_ + 1 := by
  cases e with
  | next =>
    simp only [step] at hc
    split at hc
    · simp_all
    · split at hc
      · simp_all
      · exact ⟨rfl, by omega⟩
  | back => simp only [step] at hc; split at hc <;> simp_all
  | hold => simp only [step] at hc; split at hc <;> simp_all
  | pick => simp only [step] at hc; split at hc <;> simp_all
  | shut | made => simp_all [step]
  | slides m => simp_all [step]

/-! The blocks (StoryBlocks). The whole story is played by `n` blocks, 80 to 160 of them, whatever the year had: `p` plays,
    ten or more. With fewer plays than blocks a play has several of them; with more, a block stands for a few plays that
    follow each other. -/

def blocks (p : Nat) : Nat := max 80 (min 160 p)

/-- The first play of block `i` -/
def first (n p i : Nat) : Nat := if n ≤ p then i * p / n else i % p

/-- A block always has a play. -/
theorem block_has_play (n p i : Nat) (hp : 0 < p) (hi : i < n) : first n p i < p := by
  unfold first
  split
  · exact (Nat.div_lt_iff_lt_mul (by omega)).2 (by rw [Nat.mul_comm p n]; exact Nat.mul_lt_mul_of_pos_right hi hp)
  · exact Nat.mod_lt _ hp

/-- With enough blocks every play has one. -/
theorem play_has_block (n p k : Nat) (h : p ≤ n) (hk : k < p) : ∃ i, i < n ∧ first n p i = k := by
  refine ⟨k, by omega, ?_⟩
  unfold first
  split
  · have : n = p := by omega
    subst this
    exact Nat.mul_div_cancel _ (by omega)
  · exact Nat.mod_eq_of_lt hk

/-- With more plays than blocks, block `i` has the plays from `first i` up to `first (i + 1)`: at least one, and together
    all of them, so their seconds add up to the year's. -/
theorem group_not_empty (n p i : Nat) (hn : 0 < n) (h : n ≤ p) : i * p / n < (i + 1) * p / n := by
  have : i * p / n + 1 ≤ (i + 1) * p / n := by
    rw [← Nat.add_div_right _ hn]
    exact Nat.div_le_div_right (by rw [Nat.succ_mul]; omega)
  omega

theorem groups_start_at_the_first (n p : Nat) : 0 * p / n = 0 := by simp

theorem groups_end_at_the_last (n p : Nat) (hn : 0 < n) : n * p / n = p := Nat.mul_div_cancel_left p hn

theorem blocks_between (p : Nat) : 80 ≤ blocks p ∧ blocks p ≤ 160 := by unfold blocks; omega

end Story
