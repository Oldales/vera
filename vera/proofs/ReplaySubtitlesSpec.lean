/- The window follows media position. A file can arrive only for its own still-open replay. -/
namespace ReplaySubtitles

structure Window where
  returnAt : Nat
  ticket : Nat

structure State where
  window : Option Window := none
  serial : Nat := 0

def jump (s : State) (enabled casting subtitlesOn hasTrack : Bool) (fromMs toMs : Nat) : State :=
  if !enabled || casting || fromMs ≤ toMs then s
  else match s.window with
  | some w => { s with window := some { w with returnAt := max w.returnAt fromMs } }
  | none =>
    if subtitlesOn || !hasTrack then s
    else ⟨some ⟨fromMs, s.serial + 1⟩, s.serial + 1⟩

def clear (s : State) : State := { s with window := none }

/-- However far back the viewer goes, they show for no more of the video than this (`MOST_MS`). -/
def most : Nat := 120000

def position (s : State) (ms : Nat) : State :=
  match s.window with
  | none => s
  | some w =>
    if w.returnAt ≤ ms then clear s
    else { s with window := some { w with returnAt := min w.returnAt (ms + most) } }

def accepts (s : State) (ticket ms : Nat) : Bool :=
  match s.window with
  | none => false
  | some w => w.ticket == ticket && ms < w.returnAt

theorem alreadyOn (serial fromMs toMs : Nat) (enabled casting available : Bool) :
    (jump ⟨none, serial⟩ enabled casting true available fromMs toMs).window = none := by
  simp [jump]

theorem repeatsKeepFurthest (w : Window) (serial fromMs toMs : Nat) (prior : toMs < fromMs) :
    (jump ⟨some w, serial⟩ true false true false fromMs toMs).window =
      some { w with returnAt := max w.returnAt fromMs } := by
  simp [jump, Nat.not_le.mpr prior]

/-- A pause, or playing on, changes nothing before the place the viewer jumped from. -/
theorem pausedBelowReturn (w : Window) (serial ms : Nat) (below : ms < w.returnAt)
    (near : w.returnAt ≤ ms + most) :
    position ⟨some w, serial⟩ ms = ⟨some w, serial⟩ := by
  simp [position, Nat.not_le.mpr below, Nat.min_eq_left near]

/-- Wherever the video is, a replay still on ends ahead of it and within `most`. -/
theorem endsSoon (s : State) (ms : Nat) (w : Window) (on : (position s ms).window = some w) :
    ms < w.returnAt ∧ w.returnAt ≤ ms + most := by
  unfold position at on
  split at on
  · simp_all
  · split at on
    · simp [clear] at on
    · simp only [Option.some.injEq] at on
      subst on
      simp only [most]
      omega

/-- No position starts one. -/
theorem positionNeverStarts (serial ms : Nat) : (position ⟨none, serial⟩ ms).window = none := by
  simp [position]

theorem atOrPastReturn (w : Window) (serial ms ticket : Nat) (reached : w.returnAt ≤ ms) :
    (position ⟨some w, serial⟩ ms).window = none ∧
      accepts ⟨some w, serial⟩ ticket ms = false := by
  simp [position, clear, accepts, reached, Nat.not_lt.mpr reached]

theorem manualOrCloseDiscardsArrival (s : State) (ticket ms : Nat) :
    accepts (clear s) ticket ms = false := by rfl

theorem newWindowDiscardsOldArrival (serial fromMs toMs ms : Nat) (prior : toMs < fromMs) :
    accepts (jump (clear ⟨some ⟨fromMs, serial⟩, serial⟩) true false false true fromMs toMs)
      serial ms = false := by
  simp [accepts, jump, clear, Nat.not_le.mpr prior, Nat.succ_ne_self]

/-! ## Which subtitle

A subtitle has what it is and the language it is in, by its place in the viewer's list. -/

structure Sub where
  signs : Bool
  commentary : Bool
  /-- It shows without the video loading again -/
  ready : Bool
  lang : Option Nat

def fits (s : Sub) : Bool := !s.signs && !s.commentary && s.ready

/-- The one the viewer turned off (`last`), else one of the first language that has one that fits. -/
def choose (last : Option Sub) (all : List Sub) (langs : List Nat) : Option Sub :=
  match last with
  | some s => if fits s then some s else inLanguages
  | none => inLanguages
where inLanguages := langs.findSome? fun l => all.find? fun s => fits s && s.lang == some l

theorem inLanguagesFits (all : List Sub) (langs : List Nat) (s : Sub)
    (h : choose.inLanguages all langs = some s) : fits s = true ∧ ∃ l ∈ langs, s.lang = some l := by
  obtain ⟨l, hl, hs⟩ := List.exists_of_findSome?_eq_some h
  have := List.find?_some hs
  simp only [Bool.and_eq_true, beq_iff_eq] at this
  exact ⟨this.1, l, hl, this.2⟩

/-- Never signs only, a commentary, or one the video would load again for. -/
theorem chosenFits (last : Option Sub) (all : List Sub) (langs : List Nat) (s : Sub)
    (h : choose last all langs = some s) : fits s = true := by
  unfold choose at h
  split at h
  · split at h
    · simp_all
    · exact (inLanguagesFits all langs s h).1
  · exact (inLanguagesFits all langs s h).1

/-- With nothing turned off before, it is in one of the viewer's languages, or there is none. -/
theorem chosenLanguage (all : List Sub) (langs : List Nat) (s : Sub)
    (h : choose none all langs = some s) : ∃ l ∈ langs, s.lang = some l :=
  (inLanguagesFits all langs s h).2

/-! ## What the title remembers

`off kept`: subtitles are off, and `kept` is the one to turn on again. -/

inductive Saved where
  | on (sub : Nat)
  | off (kept : Option Nat)

def kept : Saved → Option Nat
  | .on s => some s
  | .off k => k

/-- The viewer turns them off while `shown` shows; `replayed`: a jump back had turned that one on. -/
def turnOff (before : Saved) (shown : Option Nat) (replayed : Bool) : Saved :=
  .off (if replayed then kept before else shown <|> kept before)

theorem offKeepsTheirs (before : Saved) (shown : Option Nat) :
    kept (turnOff before shown true) = kept before := by simp [turnOff, kept]

end ReplaySubtitles
