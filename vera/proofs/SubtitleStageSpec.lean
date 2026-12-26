/-!
# Signs drawn by libass (phone and TV player)

`VeraSignStage.kt`, `VeraDrawings.kt`, `VeraFramePace.kt` and `VeraSubtitleSigns.kt` follow these rules. libass draws a file's signs for each frame of the video, a
little before that frame shows. Three things are ours:

* which drawing is on screen: the one of the frame on screen, never one that's early;
* which lines libass still has: those that are over go, and that never changes a drawing to come;
* how thick a plain outline may be: a part of the text's size.

Times are milliseconds.
-/

namespace SubtitleStage

/-! ## The drawing on screen -/

/-- A drawing and the moment its frame shows -/
structure Drawn where
  id : Nat
  shows : Int
  deriving DecidableEq, Repr

/-- What's on screen at `now`, and what's still waiting. They come in the order they show. -/
def step (now : Int) (current : Option Drawn) : List Drawn → Option Drawn × List Drawn
  | [] => (current, [])
  | d :: rest => if d.shows ≤ now then step now (some d) rest else (current, d :: rest)

/-- Nothing shows before its frame does. -/
theorem never_early (now : Int) (current : Option Drawn) (waiting : List Drawn)
    (h : ∀ d, current = some d → d.shows ≤ now) :
    ∀ d, (step now current waiting).1 = some d → d.shows ≤ now := by
  induction waiting generalizing current with
  | nil => simpa [step] using h
  | cons x rest ih =>
    unfold step; split
    · next le => exact ih (some x) (by rintro d e; cases e; exact le)
    · exact h

/-- Whatever still waits is for later: no drawing is held back. -/
theorem never_late (now : Int) (current : Option Drawn) (waiting : List Drawn)
    (order : waiting.Pairwise (·.shows ≤ ·.shows)) : ∀ d ∈ (step now current waiting).2, now < d.shows := by
  induction waiting generalizing current with
  | nil => simp [step]
  | cons x rest ih =>
    rw [List.pairwise_cons] at order
    unfold step; split
    · exact ih (some x) order.2
    · next gt =>
      intro d m
      rcases List.mem_cons.1 m with e | m
      · subst e; omega
      · have := order.1 d m; omega

/-- With nothing new to show, the one on screen stays. -/
theorem stays (now : Int) (current : Option Drawn) : step now current [] = (current, []) := rfl

/-! ## The lines libass has -/

structure Line where
  start : Int
  stop : Int
  deriving DecidableEq, Repr

/-- As libass counts: shows from its start until just before its end -/
def Line.showsAt (l : Line) (t : Int) : Bool := decide (l.start ≤ t ∧ t < l.stop)

/-- A drawing made for `t` is right for `u` too when no line starts or ends after the one and by the other
(`VeraFramePace.right`): it has the same lines. -/
theorem same_lines (t u : Int) (lines : List Line)
    (starts : ∀ l ∈ lines, ¬(min t u < l.start ∧ l.start ≤ max t u))
    (stops : ∀ l ∈ lines, ¬(min t u < l.stop ∧ l.stop ≤ max t u)) :
    lines.filter (·.showsAt t) = lines.filter (·.showsAt u) := by
  apply List.filter_congr
  intro l m
  have a := starts l m
  have b := stops l m
  simp only [Line.showsAt, decide_eq_decide]
  omega

/-- The lines that aren't over at `now` -/
def keep (now : Int) (lines : List Line) : List Line := lines.filter (fun l => decide (now < l.stop))

/-- From then on every drawing is the same, with the lines in the same order. -/
theorem keep_same (now t : Int) (later : now ≤ t) (lines : List Line) :
    (keep now lines).filter (·.showsAt t) = lines.filter (·.showsAt t) := by
  unfold keep
  rw [List.filter_filter]
  congr 1
  funext l
  simp only [Line.showsAt]
  by_cases h : l.start ≤ t ∧ t < l.stop
  · have : now < l.stop := by omega
    simp [h, this]
  · simp [h]

/-! ## The outline -/

/-- An outline `border` wide on text `size` high, in thousandths of `most` -/
def tidy (most size border : Nat) : Nat := min border (most * size / 1000)

/-- It never gets thicker, … -/
theorem tidy_thinner (most size border : Nat) : tidy most size border ≤ border := Nat.min_le_left ..

/-- … a thin one stays as the file has it, … -/
theorem tidy_same (most size border : Nat) (thin : border ≤ most * size / 1000) : tidy most size border = border :=
  Nat.min_eq_left thin

/-- … and doing it twice changes nothing more. -/
theorem tidy_twice (most size border : Nat) : tidy most size (tidy most size border) = tidy most size border := by
  unfold tidy; omega

/-! ## Examples -/

#guard step 100 none [⟨1, 60⟩, ⟨2, 100⟩, ⟨3, 142⟩] = (some ⟨2, 100⟩, [⟨3, 142⟩])
#guard step 100 (some ⟨1, 60⟩) [⟨3, 142⟩] = (some ⟨1, 60⟩, [⟨3, 142⟩])
#guard keep 100 [⟨0, 100⟩, ⟨0, 101⟩, ⟨200, 300⟩] = [⟨0, 101⟩, ⟨200, 300⟩]
-- a label 8 high with an outline of 3 (in tenths here): the file's is almost half its height
#guard tidy 100 80 30 = 8
#guard tidy 100 160 10 = 10

end SubtitleStage
