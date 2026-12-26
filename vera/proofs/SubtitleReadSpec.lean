/-!
# Reading subtitle lines in time (phone and TV player)

`DelayedText.kt` follows these rules. Media3's subtitle renderer reads one line each time the player asks it to draw,
about a hundred a second. A fansub may write a sign once per frame, so right after a jump into such a scene the renderer
was still reading lines long over while the picture went on.

Before it draws, the renderer now reads on until it has a line that starts a while (`ahead`) after now, but no more than `n` lines in one
go: the thread that does this also keeps the sound and the picture going. While the video is stopped
it draws only about once a second and nothing waits for it, so `n` is as many as fit in a tenth of a second.

That while is there for the picture: the one on screen can be a frame later than the player's clock (after a jump, it's the
first one from there on), and signs are drawn a frame early.

A line is the time it starts, and they come in that order.
-/

namespace SubtitleRead

/-- `last`: the line read last (none yet after a jump); the list: those still to be read. What's left of it at `now` -/
def readOn (now : Int) : Nat → Option Int → List Int → List Int
  | 0, _, rest => rest
  | _, _, [] => []
  | n + 1, last, t :: rest =>
    if last.all (· ≤ now) then readOn now n (some t) rest else t :: rest

/-- Read last no later than any that's left -/
def InOrder (last : Option Int) (rest : List Int) : Prop :=
  rest.Pairwise (· ≤ ·) ∧ ∀ l, last = some l → ∀ t ∈ rest, l ≤ t

/-- Lines come in order, and none is skipped or read twice: what's left is the end of what there was. -/
theorem nothing_skipped (now : Int) (n : Nat) (last : Option Int) (rest : List Int) :
    readOn now n last rest <:+ rest := by
  induction n generalizing last rest with
  | zero => simp [readOn]
  | succ n ih =>
    cases rest with
    | nil => simp [readOn]
    | cons t rest =>
      unfold readOn
      split
      · exact (ih (some t) rest).trans (List.suffix_cons t rest)
      · exact List.suffix_refl _

/-- Either every line that has started is read, or as many were as one go allows. -/
theorem in_time_or_full (now : Int) (n : Nat) (last : Option Int) (rest : List Int) (order : InOrder last rest) :
    (∀ t ∈ readOn now n last rest, now < t) ∨ (readOn now n last rest).length + n = rest.length := by
  induction n generalizing last rest with
  | zero => exact .inr rfl
  | succ n ih =>
    cases rest with
    | nil => simp [readOn]
    | cons t rest =>
      obtain ⟨sorted, after⟩ := order
      rw [List.pairwise_cons] at sorted
      unfold readOn
      split
      · have next : InOrder (some t) rest := ⟨sorted.2, by rintro l e u m; cases e; exact sorted.1 u m⟩
        rcases ih (some t) rest next with h | h
        · exact .inl h
        · right; simp only [List.length_cons]; omega
      · next no =>
        left
        cases last with
        | none => simp at no
        | some l =>
          have late : now < l := by simpa using no
          intro u m
          exact Int.lt_of_lt_of_le late (after l rfl u m)

/-- So with room for all that's due, nothing due is left out. -/
theorem in_time (now : Int) (n : Nat) (last : Option Int) (rest : List Int) (order : InOrder last rest)
    (room : (rest.filter (fun t => decide (t ≤ now))).length ≤ n) : ∀ t ∈ readOn now n last rest, now < t := by
  rcases in_time_or_full now n last rest order with h | h
  · exact h
  · -- all `n` read, and what's left is as many as weren't due: were one of them due, all read before it were too
    obtain ⟨read, e⟩ := nothing_skipped now n last rest
    have len : read.length = n := by have := congrArg List.length e; simp only [List.length_append] at this; omega
    intro t m
    refine Int.not_le.1 fun due => ?_
    have sorted := order.1
    rw [← e] at sorted room
    have before : ∀ r ∈ read, r ≤ now := fun r mr =>
      Int.le_trans ((List.pairwise_append.1 sorted).2.2 r mr t m) due
    have all : read.filter (fun t => decide (t ≤ now)) = read := List.filter_eq_self.2 (by simpa using before)
    rw [List.filter_append, List.length_append, all] at room
    have : 0 < ((readOn now n last rest).filter (fun t => decide (t ≤ now))).length :=
      List.length_pos_of_mem (List.mem_filter.2 ⟨m, by simpa using due⟩)
    omega

/-- And so for any picture up to `ahead` later than the clock, every line that has started by then is read. -/
theorem in_time_for_the_picture (now ahead picture : Int) (n : Nat) (last : Option Int) (rest : List Int)
    (order : InOrder last rest) (near : picture ≤ now + ahead)
    (room : (rest.filter (fun t => decide (t ≤ now + ahead))).length ≤ n) :
    ∀ t ∈ readOn (now + ahead) n last rest, picture < t := fun t m =>
  Int.lt_of_le_of_lt near (in_time (now + ahead) n last rest order room t m)

/-- When it's in time already, it reads nothing more. -/
theorem rests (now : Int) (n : Nat) (l : Int) (rest : List Int) (late : now < l) : readOn now n (some l) rest = rest := by
  cases n <;> cases rest <;> simp [readOn]
  omega

/-! ## Examples -/

-- just after a jump: the lines that have started, and one to know it's enough
#guard readOn 30 64 none [10, 20, 30, 40, 50] = [50]
#guard readOn 30 64 (some 40) [50] = [50]
-- more than one go allows: the rest is for the next one
#guard readOn 30 2 none [10, 20, 30, 40, 50] = [30, 40, 50]
#guard readOn 30 2 (some 20) [30, 40, 50] = [50]

end SubtitleRead
