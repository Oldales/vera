/-!
# Subtitles that sync themselves (phone player)

`SyncRules.kt` follows these rules. Vera listens for speech in the sound the player has loaded and works out where in an
addon's subtitle file that sound belongs (`SyncMatch.kt`). What it hears is never certain, so this says what may happen with it:

* Only a timing it is sure of moves the subtitles, and only when that makes a difference someone could see.
* Once the viewer sets the timing with − or +, it stays theirs until they press Reset, turn Auto-sync on, or pick a file.
* A file the viewer picked is never swapped for another one. One that Vera picked is, for one that fits clearly better.
* "These subtitles don't match" is said at most once a file, only after enough sound, and never about one that fitted for
  a good part of it.

A timing is a speed and a shift: a file made for a video that ran 4% faster has every line that much too early or late.
Whatever it is, lines keep their order (`in_order`).
-/

namespace SubtitleSync

/-- The place in the subtitle file for a moment of the video: `num / den` of the moment `shift` later -/
structure Timing where
  num : Nat
  den : Nat
  shift : Int
deriving DecidableEq, Repr

/-- As the file says -/
def Timing.own : Timing := ⟨1, 1, 0⟩

def Timing.at (t : Timing) (video : Int) : Int := t.num * (video + t.shift) / t.den

/-- A later moment of the video is never an earlier place in the file: no line comes before the one it follows. -/
theorem in_order (t : Timing) (a b : Int) (h : a ≤ b) : t.at a ≤ t.at b := by
  unfold Timing.at
  apply Int.ediv_le_ediv_of_nonneg' <;> first
    | exact Int.natCast_nonneg _
    | exact Int.mul_le_mul_of_nonneg_left (by omega) (Int.natCast_nonneg _)
where
  Int.ediv_le_ediv_of_nonneg' {x y c : Int} (hc : 0 ≤ c) (hxy : x ≤ y) : x / c ≤ y / c := by
    rcases Int.lt_or_eq_of_le hc with h | h
    · exact Int.ediv_le_ediv h hxy
    · subst h; simp

theorem own_changes_nothing (v : Int) : Timing.own.at v = v := by simp [Timing.own, Timing.at]

structure State where
  /-- The file that shows -/
  file : Nat
  timing : Timing
  /-- What the viewer added with − and + -/
  nudge : Int
  /-- The timing is the viewer's: Vera leaves it alone -/
  held : Bool
  /-- The viewer picked this very file -/
  picked : Bool
  /-- It was said that this file doesn't match -/
  told : Bool
deriving DecidableEq, Repr

/-- What the listener makes of it: a timing, whether it's sure, and whether what shows now is off by more than can be seen -/
structure Guess where
  timing : Timing
  sure : Bool
  off : Bool

/-- 5-second pieces of sound: how many were heard, and at how many of them this file's timing was sure -/
structure Heard where
  pieces : Nat
  sure : Nat

/-- Ten minutes -/
def enough : Nat := 120
/-- A file of another episode was sure at up to 6 of them by chance; the right one at 14 or more (229 files, 2026-12-27) -/
def chance : Nat := 6

def Heard.wrong (h : Heard) : Bool := enough ≤ h.pieces && h.sure ≤ chance

inductive Event
  | guess (g : Guess)
  /-- Another file fits; `clearly`: by more than chance; `timing`: the one it has here -/
  | better (file : Nat) (clearly : Bool) (timing : Timing)
  | heard (h : Heard)
  /-- − or + -/
  | press (by_ : Int)
  /-- Reset -/
  | again
  /-- The file Vera chose can't be had after all: back to the one before it, at the timing that had -/
  | lost (file : Nat) (timing : Timing)
  /-- Auto-sync turned off and on again, with the player's own file `asked` -/
  | afresh (asked : Nat)
  | pick (file : Nat)

def step (s : State) : Event → State
  | .guess g => if !s.held && g.sure && g.off then { s with timing := g.timing } else s
  | .better f clearly t =>
    if !s.held && !s.picked && clearly && f != s.file then { s with file := f, timing := t, told := false } else s
  | .heard h => if !s.held && h.wrong then { s with told := true } else s
  | .press d => { s with nudge := s.nudge + d, held := true }
  | .again => { s with nudge := 0, held := false }
  | .lost f t => if !s.held && !s.picked then { s with file := f, timing := t, told := false } else s
  | .afresh a => { file := a, timing := .own, nudge := 0, held := false, picked := s.picked && a == s.file, told := false }
  | .pick f => { file := f, timing := .own, nudge := 0, held := false, picked := true, told := false }

/-- Whether this event brings the message -/
def says (s : State) (e : Event) : Bool := !s.told && (step s e).told

/-- What isn't sure never moves the subtitles. -/
theorem unsure_stays (s : State) (g : Guess) (h : g.sure = false) : step s (.guess g) = s := by simp [step, h]

/-- What can't be seen doesn't either, so a line on screen isn't made to jump for nothing. -/
theorem unseen_stays (s : State) (g : Guess) (h : g.off = false) : step s (.guess g) = s := by simp [step, h]

/-- Vera's own doing: everything but the viewer's − and +, Reset and picks -/
def Event.veras : Event → Bool
  | .guess _ | .better .. | .heard _ | .lost .. => true
  | _ => false

/-- After − or +, nothing Vera hears changes anything. -/
theorem viewers_stays (s : State) (e : Event) (h : s.held = true) (v : e.veras = true) : step s e = s := by
  cases e <;> simp_all [step, Event.veras]

theorem viewers_stays_all (s : State) (es : List Event) (h : s.held = true) (v : ∀ e ∈ es, e.veras = true) :
    es.foldl step s = s := by
  induction es with
  | nil => rfl
  | cons e es ih =>
    rw [List.foldl_cons, viewers_stays s e h (v e (by simp))]
    exact ih fun x m => v x (by simp [m])

/-- A press moves the subtitles by just that much from where they are, whoever put them there. -/
theorem press_adds (s : State) (d : Int) :
    (step s (.press d)).timing = s.timing ∧ (step s (.press d)).file = s.file ∧ (step s (.press d)).nudge = s.nudge + d := by
  simp [step]

/-- Reset gives them back to Vera with nothing left of the viewer's, and keeps what it had found. -/
theorem again_listens (s : State) :
    (step s .again).held = false ∧ (step s .again).nudge = 0 ∧ (step s .again).timing = s.timing := by simp [step]

/-- A picked file stays, whatever Vera hears. -/
theorem picked_stays (s : State) (es : List Event) (h : s.picked = true) (v : ∀ e ∈ es, e.veras = true) :
    (es.foldl step s).file = s.file := by
  suffices ∀ es : List Event, ∀ s : State, s.picked = true → (∀ e ∈ es, e.veras = true) →
      (es.foldl step s).file = s.file ∧ (es.foldl step s).picked = true from (this es s h v).1
  intro es
  induction es with
  | nil => intro s h _; exact ⟨rfl, h⟩
  | cons e es ih =>
    intro s h v
    have one : (step s e).file = s.file ∧ (step s e).picked = true := by
      have := v e (by simp)
      cases e <;> simp_all [step, Event.veras] <;> split <;> simp_all
    have rest := ih (step s e) one.2 fun x m => v x (by simp [m])
    exact ⟨rest.1.trans one.1, rest.2⟩

/-- Turning Auto-sync off and on doesn't make a picked file one that Vera may swap. -/
theorem picked_through_the_switch (s : State) (es : List Event) (h : s.picked = true) (v : ∀ e ∈ es, e.veras = true) :
    (es.foldl step (step s (.afresh s.file))).file = s.file :=
  picked_stays (step s (.afresh s.file)) es (by simp [step, h]) v

/-- Vera itself never sets a file as picked by the viewer. -/
theorem vera_never_picks (s : State) (e : Event) (v : e.veras = true) : (step s e).picked = s.picked := by
  cases e <;> simp_all [step, Event.veras] <;> split <;> simp_all

/-- Not said before ten minutes were heard, nor about a file that was sure more often than by chance, nor twice. -/
theorem says_only_when_wrong (s : State) (e : Event) (h : says s e = true) :
    ∃ x : Heard, e = .heard x ∧ enough ≤ x.pieces ∧ x.sure ≤ chance ∧ s.told = false ∧ s.held = false := by
  cases e with
  | heard x =>
    refine ⟨x, rfl, ?_⟩
    by_cases c : (!s.held && x.wrong) = true
    · simp only [says, step, c, ite_true, Bool.and_true, Bool.not_eq_true'] at h
      simp only [Heard.wrong, Bool.and_eq_true, Bool.not_eq_true', decide_eq_true_eq] at c
      exact ⟨c.2.1, c.2.2, h, c.1⟩
    · simp [says, step, c] at h
  | _ => simp only [says, step] at h <;> (try split at h) <;> simp_all

theorem says_once (s : State) (e : Event) (v : e.veras = true) (h : s.told = true) (same : (step s e).file = s.file)
    (real : ∀ f t, e = .lost f t → f ≠ s.file) :
    (step s e).told = true := by
  cases e with
  | better f c t =>
    simp only [step] at same ⊢
    split
    · next go => simp_all
    · exact h
  | lost f t =>
    simp only [step] at same ⊢
    split
    · next go => simp only [go, ite_true] at same; exact absurd same (real f t rfl)
    · exact h
  | _ => simp_all [step, Event.veras] <;> split <;> simp_all

/-- A new file starts with a clean slate. -/
theorem pick_starts_over (s : State) (f : Nat) :
    (step s (.pick f)).held = false ∧ (step s (.pick f)).told = false ∧ (step s (.pick f)).timing = .own := by simp [step]

/-! ## What is on screen

What the rules decide reaches the screen a moment later, and the viewer can press in between. `Shown` is the screen's side:
the file and timing Vera has put there, none while the player shows its own file by itself. -/

structure Shown where
  file : Nat
  timing : Timing
deriving DecidableEq, Repr

/-- What is on screen after an answer comes in; `asked`: the player's own file -/
def onScreen (asked : Nat) (now : Option Shown) (s : State) : Option Shown :=
  if s.held then now
  else if now.isNone && s.file == asked && s.timing == .own then none
  else some ⟨s.file, s.timing⟩

/-- After a press nothing that was still on its way gets on screen, also when Vera had put nothing there yet. -/
theorem held_screen_stays (asked : Nat) (now : Option Shown) (s : State) (h : s.held = true) : onScreen asked now s = now := by
  simp [onScreen, h]

theorem press_then_late (asked : Nat) (now : Option Shown) (s : State) (d : Int) (es : List Event) (v : ∀ e ∈ es, e.veras = true) :
    onScreen asked now (es.foldl step (step s (.press d))) = now := by
  have held : (step s (.press d)).held = true := by simp [step]
  rw [viewers_stays_all _ es held v]
  exact held_screen_stays asked now _ held

/-- Otherwise the screen has what was decided: also the timing a TV had, before anything was found. -/
theorem screen_follows (asked : Nat) (now : Option Shown) (s : State) (h : s.held = false) :
    (onScreen asked now s).getD ⟨asked, .own⟩ = ⟨s.file, s.timing⟩ := by
  simp only [onScreen, h, Bool.false_eq_true, ite_false]
  split
  · next c => simp only [Bool.and_eq_true, beq_iff_eq] at c; simp [c.1.2, c.2]
  · rfl

/-- So Reset right after a press brings back what Vera has found, with nothing of the viewer's left. -/
theorem reset_shows_found (asked : Nat) (now : Option Shown) (s : State) (d : Int) :
    (onScreen asked now (step (step s (.press d)) .again)).getD ⟨asked, .own⟩ = ⟨s.file, s.timing⟩ := by
  rw [screen_follows _ _ _ (by simp [step])]
  simp [step]

end SubtitleSync
