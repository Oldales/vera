-- One automatic prompt per visit. An explicit Mark Watched can reopen it.
namespace RatingBar

inductive Choice where
  | like | dislike
  deriving DecidableEq

inductive Phase where
  | closed | asking | confirming (choice : Choice)
  deriving DecidableEq

def start (allowed finished : Bool) (saved : Option Choice) (ignored : Nat) : Phase :=
  if allowed && finished && saved.isNone && ignored < 3 then .asking else .closed

def tap (phase : Phase) (choice : Choice) : Phase :=
  match phase with
  | .closed => .closed
  | .asking => .confirming choice
  | .confirming old => if old == choice then .asking else phase

def close (_ : Phase) : Phase := .closed

def recordIgnore (phase : Phase) (interacted : Bool) : Bool :=
  phase == .asking && !interacted

-- Manual prompts can edit a prior rating. The read must complete before either thumb is enabled.
inductive Prompt where
  | waiting | automatic | pending | manual | closing | closed
  deriving DecidableEq

-- The old thumb area absorbs taps for 400 ms while Play expands underneath.
def dismiss (p : Prompt) : Prompt :=
  match p with
  | .automatic | .manual | .closing => .closing
  | _ => .closed

def finishClose (p : Prompt) : Prompt :=
  if p == .closing then .closed else p

theorem dismiss_protects_thumbs (p : Prompt) (h : p = .automatic ∨ p = .manual) :
    dismiss p = .closing := by rcases h with rfl | rfl <;> rfl

theorem scroll_keeps_guard : dismiss .closing = .closing := rfl
theorem guard_expires : finishClose .closing = .closed := rfl
theorem late_timer_harmless (p : Prompt) (h : p ≠ .closing) :
    finishClose p = p := by simp [finishClose, h]

def mark (_ : Prompt) (watched : Bool) : Prompt :=
  if watched then .pending else .closed

def reveal (p : Prompt) (loaded busy : Bool) : Prompt :=
  if p == .pending && loaded && !busy then .manual else p

def offer (p : Prompt) (eligible : Bool) : Prompt :=
  if p == .waiting && eligible then .automatic else p

def ignore (p : Prompt) (interacted : Bool) : Bool :=
  p == .automatic && !interacted

theorem explicit_mark_reopens (p eligible) :
    reveal (offer (mark p true) eligible) true false = .manual := by
  cases eligible <;> rfl

theorem unmark_suppresses_history (p eligible l b) :
    reveal (offer (mark p false) eligible) l b = .closed := by rfl

theorem pending_waits_for_read (b) : reveal .pending false b = .pending := by rfl
theorem pending_waits_for_write (l) : reveal .pending l true = .pending := by cases l <;> rfl
theorem dismissal_cancels_reveal (l b) : reveal .closed l b = .closed := by rfl
theorem manual_never_ignored (i) : ignore .manual i = false := by rfl

theorem rated_never_asks (a f c n) : start a f (some c) n = .closed := by
  simp [start]

theorem ineligible_never_asks (f s n) : start false f s n = .closed := by
  simp [start]

theorem unfinished_never_asks (a s n) : start a false s n = .closed := by
  simp [start]

theorem capped (a f s n) (h : 3 ≤ n) : start a f s n = .closed := by
  simp [start, Nat.not_lt.mpr h]

theorem can_ask (n) (h : n < 3) : start true true none n = .asking := by
  simp [start, h]

theorem undo (c) : tap (tap .asking c) c = .asking := by
  cases c <;> rfl

theorem hidden_choice_inert (c d) (h : c ≠ d) :
    tap (.confirming c) d = .confirming c := by
  cases c <;> cases d <;> first | rfl | contradiction

theorem closed_inert (p c) : tap (close p) c = .closed := rfl

theorem confirmation_never_ignored (c i) : recordIgnore (.confirming c) i = false := rfl

theorem undo_never_ignored (c) : recordIgnore (tap (tap .asking c) c) true = false := by
  simp [recordIgnore]

/-! ## The bar next to the watch diary (vera/stats/opinions.js) -/

/-- What the bar does with an answer: the thumb tapped, and the signal it sends to `titleRating`. -/
inductive BarEvent where
  | openWith (allowed finished : Bool) | tapped (c : Choice) | closed (interacted : Bool)
  deriving DecidableEq

/-- What the bar reads and writes: its phase, the reco signal's answer, the ignored count, and whether the last save
worked (a full disk refuses it). -/
structure Bar where
  phase : Phase := .closed
  saved : Option Choice := none
  ignored : Nat := 0
  deriving DecidableEq

/-- One event on the bar. `saves` is whether the reco signal could be stored. A refused save leaves the answer. -/
def barStep (saves : Bool) (b : Bar) : BarEvent → Bar
  | .openWith allowed finished => { b with phase := start allowed finished b.saved b.ignored }
  | .tapped c =>
    let next := tap b.phase c
    if !saves || next == b.phase then b
    else { b with phase := next, saved := match next with | .confirming d => some d | _ => none }
  | .closed interacted =>
    { b with phase := close b.phase, ignored := if recordIgnore b.phase interacted then b.ignored + 1 else b.ignored }

/-- What the diary's listener is told: the answer now standing, only when a tap was saved. -/
def told (saves : Bool) (b : Bar) : BarEvent → Option (Option Choice)
  | .tapped c => if !saves || tap b.phase c == b.phase then none else some (barStep saves b (.tapped c)).saved
  | _ => none

/-- The bar with a diary behind it. `diary` is any listener at all: stats off, storage full, anything. It gets what
the bar reports, and the bar never reads it back. -/
def withDiary {D : Type} (diary : D → Option Choice → D) (s : Bar × D) (e : Bool × BarEvent) : Bar × D :=
  (barStep e.1 s.1 e.2, match told e.1 s.1 e.2 with | some answer => diary s.2 answer | none => s.2)

/-- Whatever the diary does with the answers, the bar goes through the same states as without it. -/
theorem bar_unchanged {D : Type} (diary : D → Option Choice → D) (events : List (Bool × BarEvent)) (b : Bar) (d : D) :
    (events.foldl (withDiary diary) (b, d)).1 = events.foldl (fun b e => barStep e.1 b e.2) b := by
  induction events generalizing b d with
  | nil => rfl
  | cons e es ih => exact ih _ _

/-- So what is already in the diary (an opinion older than the 60 days reco remembers) can't open or close it. -/
theorem diary_never_moves_the_bar {D E : Type} (f : D → Option Choice → D) (g : E → Option Choice → E)
    (events : List (Bool × BarEvent)) (b : Bar) (d : D) (e : E) :
    (events.foldl (withDiary f) (b, d)).1 = (events.foldl (withDiary g) (b, e)).1 := by
  rw [bar_unchanged, bar_unchanged]

/-- A diary that keeps what it was told has the bar's answer after every event that began with the two alike. -/
theorem diary_follows_the_bar (events : List (Bool × BarEvent)) (b : Bar) :
    let s := events.foldl (withDiary fun _ answer => answer) (b, b.saved)
    s.2 = s.1.saved := by
  suffices ∀ (es : List (Bool × BarEvent)) (s : Bar × Option Choice), s.2 = s.1.saved →
      (es.foldl (withDiary fun _ answer => answer) s).2 = (es.foldl (withDiary fun _ answer => answer) s).1.saved from
    this events _ rfl
  intro es
  induction es with
  | nil => intro s h; exact h
  | cons e es ih =>
    intro s h
    apply ih
    obtain ⟨saves, e⟩ := e
    cases e with
    | openWith a f => exact h
    | closed i => exact h
    | tapped c =>
      simp only [withDiary, told]
      split
      · rename_i answer heq
        split at heq
        · exact absurd heq (by simp)
        · exact (Option.some.inj heq).symm
      · rename_i heq
        split at heq
        · rename_i hsame; simp only [barStep, hsame, ite_true]; exact h
        · exact absurd heq (by simp)

/-- Showing the bar, closing it or letting it go by tells the diary nothing. -/
theorem only_taps_are_told (saves : Bool) (b : Bar) (a f i : Bool) :
    told saves b (.openWith a f) = none ∧ told saves b (.closed i) = none := ⟨rfl, rfl⟩

-- like, then the same thumb again: told "like", then "nothing", and no diary call for the inert other thumb
example : told true { phase := .asking } (.tapped .like) = some (some .like) := by decide
example : told true { phase := .confirming .like, saved := some .like } (.tapped .like) = some none := by decide
example : told true { phase := .confirming .like, saved := some .like } (.tapped .dislike) = none := by decide
example : told false { phase := .asking } (.tapped .like) = none := by decide

end RatingBar
