/- A delete or a hide in History, held back until its Undo message is gone (the phone's VeraStatsHeld.kt).

   A line that is deleted can't come back from the server. So the phone takes it off the page at once, but sends the
   delete only when the message has gone: it went by itself, the next message took its place, or the viewer left the
   page or the app. `push` is any of those three. Each change goes through this on its own. -/
namespace StatsHeld

inductive Phase
  | waiting   -- off the page, its message shows
  | sending   -- asked, no answer yet
  | saved     -- done; the page's rows are still from before it
  | undone    -- taken back
  | failed    -- the page said no, or didn't answer
  | settled   -- newer rows are there, without it
  deriving DecidableEq

inductive Event
  | undo | push | yes | no
  | rows      -- rows came that were asked for after the change was saved
  deriving DecidableEq

/-- The next phase, and whether the change is sent now -/
def step : Phase → Event → Phase × Bool
  | .waiting, .undo => (.undone, false)
  | .waiting, .push => (.sending, true)
  | .sending, .yes => (.saved, false)
  | .sending, .no => (.failed, false)
  | .saved, .rows => (.settled, false)
  | p, _ => (p, false)

/-- Where the change is after `events`, and how often it was sent -/
def run (p : Phase) : List Event → Phase × Nat
  | [] => (p, 0)
  | e :: rest =>
    let (q, sent) := step p e
    let (r, n) := run q rest
    (r, n + if sent then 1 else 0)

/-- Its rows are left out of what the page shows -/
def off : Phase → Bool
  | .waiting | .sending | .saved => true
  | _ => false

/-- Once it left `waiting` it isn't sent (again). -/
theorem sent_only_from_waiting (events : List Event) : ∀ p, p ≠ .waiting → (run p events).2 = 0 ∧ (run p events).1 ≠ .waiting := by
  induction events with
  | nil => intro p h; exact ⟨rfl, h⟩
  | cons e rest ih =>
    intro p h
    have hs : (step p e).2 = false ∧ (step p e).1 ≠ .waiting := by
      cases p <;> cases e <;> first | exact absurd rfl h | exact ⟨rfl, by decide⟩
    have := ih _ hs.2
    simp [run, hs.1, this]

/-- Whatever happens, it's sent once at most. -/
theorem sent_once (events : List Event) : (run .waiting events).2 ≤ 1 := by
  induction events with
  | nil => exact Nat.zero_le _
  | cons e rest ih =>
    cases e with
    | push => have := (sent_only_from_waiting rest .sending (by decide)).1; simp [run, step, this]
    | undo => have := (sent_only_from_waiting rest .undone (by decide)).1; simp [run, step, this]
    | yes | no | rows => simpa [run, step] using ih

/-- Undo while the message shows: it's never sent, and its rows are back for good. -/
theorem undone_never_sent (events : List Event) : run .waiting (.undo :: events) = (.undone, 0) := by
  have stays : ∀ l, run .undone l = (.undone, 0) := by
    intro l
    induction l with
    | nil => rfl
    | cons e rest ih => cases e <;> simp [run, step, ih]
  simp [run, step, stays]

/-- The message gone, the next one there or the page left: it's sent, and no Undo after that changes it. -/
theorem pushed_is_sent (events : List Event) : (run .waiting (.push :: events)).2 = 1 ∧ (run .waiting (.push :: events)).1 ≠ .undone := by
  have stays : ∀ l p, p ≠ .waiting → p ≠ .undone → (run p l).1 ≠ .undone := by
    intro l
    induction l with
    | nil => intro p _ h; exact h
    | cons e rest ih =>
      intro p h1 h2
      have : (step p e).1 ≠ .waiting ∧ (step p e).1 ≠ .undone := by
        cases p <;> cases e <;> first | exact absurd rfl h1 | exact absurd rfl h2 | exact ⟨by decide, by decide⟩
      simpa [run] using ih _ this.1 this.2
  have h := (sent_only_from_waiting events .sending (by decide)).1
  constructor
  · simp [run, step, h]
  · simpa [run, step] using stays events .sending (by decide) (by decide)

/-- Its rows only come back when it was taken back or refused, never in between (a list still from before it can't
    show a deleted title again for a moment). -/
theorem back_only_undone_or_failed (p : Phase) (e : Event) (h : off p = true) (g : off (step p e).1 = false) :
    (step p e).1 = .undone ∨ (step p e).1 = .failed ∨ ((step p e).1 = .settled ∧ e = .rows) := by
  cases p <;> cases e <;> simp_all [step, off]

end StatsHeld
