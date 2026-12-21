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

end RatingBar
