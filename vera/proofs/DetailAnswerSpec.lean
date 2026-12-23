/-!
# Detail failure state (main quest phase 3, #24)

A title page asks two sources for the title's details: Stremio's core and
Vera's own addon fetch. Before this, a page whose sources both failed kept a
dead Play pill and spun forever. Now it shows "Couldn't reach your addons"
under the hero. This spec fixes when that shows; the Kotlin object
`DetailAnswer` in `phone/ui/detail/VeraDetailAnswer.kt` mirrors it and
`VeraDetailAnswerTest` checks the same cases.

* Each source is `asking`, `ready` or `failed`.
* `waited` — the page has waited `wait` ms since it opened (or since Try
  again) without an answer.

Try again clears Vera's own fetch back to `asking` (it is asked again) and
restarts the wait. The core may still report its old failure for a moment, so
a core failure alone does not count until the wait ran out: the page waits
for the fresh answer instead of flashing the failure straight back.

The second button under Try again plays the saved copy when this title is
saved on the phone, and opens Downloads otherwise.
-/

namespace DetailAnswer

/-- How long a page with one failed source waits for the other, in ms. -/
def wait : Nat := 15000

inductive Src where
  | asking
  | ready
  | failed
deriving Repr, DecidableEq

def Src.isReady : Src → Bool
  | .ready => true
  | _ => false

def Src.isFailed : Src → Bool
  | .failed => true
  | _ => false

/-- The failure block shows. -/
def shows (core own : Src) (waited : Bool) : Bool :=
  !(core.isReady || own.isReady) &&
    ((core.isFailed && own.isFailed) || (waited && (core.isFailed || own.isFailed)))

/-- Either source answering hides the failure, whatever the other says. -/
theorem core_ready_never_fails (own : Src) (w : Bool) :
    shows .ready own w = false := by
  simp [shows, Src.isReady]

theorem own_ready_never_fails (core : Src) (w : Bool) :
    shows core .ready w = false := by
  cases core <;> simp [shows, Src.isReady]

/-- Both sources failing shows it at once. -/
theorem both_failed_shows (w : Bool) :
    shows .failed .failed w = true := by
  simp [shows, Src.isReady, Src.isFailed]

/-- While nothing has failed the page keeps loading, however long it waits. -/
theorem asking_never_fails (w : Bool) :
    shows .asking .asking w = false := by
  simp [shows, Src.isReady, Src.isFailed]

/-- A failure from one source, before the wait ends, waits for the other
(this is the stale core failure right after Try again). -/
theorem one_failure_waits_core (s : Src) (h : s ≠ .failed) :
    shows .failed s false = false := by
  cases s <;> simp_all [shows, Src.isReady, Src.isFailed]

theorem one_failure_waits_own (s : Src) (h : s ≠ .failed) :
    shows s .failed false = false := by
  cases s <;> simp_all [shows, Src.isReady, Src.isFailed]

/-- After the wait one failure is enough, if nothing answered. -/
theorem waited_one_failure_shows (s : Src) (h : s ≠ .ready) :
    shows .failed s true = true ∧ shows s .failed true = true := by
  cases s <;> simp_all [shows, Src.isReady, Src.isFailed]

/-- Try again: our own source is asked again and the wait restarts, so the
block hides at once even though the core still says it failed. -/
theorem retry_hides_at_once :
    shows .failed .asking false = false := by
  simp [shows, Src.isReady, Src.isFailed]

/-- After Try again the page holds its failure layout (hero only, the block
faded out, no Play pill or action row) until the new answer is known: either
source ready, both failed again after being asked afresh, or the wait over.
`fresh` — a source has left its old failure since Try again. -/
def retryHolds (core own : Src) (fresh waited : Bool) : Bool :=
  !(core.isReady || own.isReady) && !waited &&
    !(fresh && core.isFailed && own.isFailed)

/-- What the page draws in the failure layout: the block's answer, or a retry
still in flight. -/
def failLayout (core own : Src) (retrying fresh waited : Bool) : Bool :=
  shows core own waited || (retrying && retryHolds core own fresh waited)

/-- A source answering ends the hold: the page loads at once. -/
theorem ready_ends_hold (s : Src) (f w : Bool) :
    retryHolds .ready s f w = false ∧ retryHolds s .ready f w = false := by
  cases s <;> simp [retryHolds, Src.isReady]

/-- While the sources are asked again, the page never flashes the loading
layout (Play, the action row): it stays in the failure layout. -/
theorem refetch_keeps_fail_layout (core own : Src)
    (hc : core ≠ .ready) (ho : own ≠ .ready) (f : Bool) :
    failLayout core own true f false = true := by
  cases core <;> cases own <;> cases f <;>
    simp_all [failLayout, retryHolds, shows, Src.isReady, Src.isFailed]

/-- Both failing again after a fresh ask ends the hold with the block back. -/
theorem fresh_double_failure_shows_block :
    retryHolds .failed .failed true false = false ∧
      shows .failed .failed false = true := by
  simp [retryHolds, shows, Src.isReady, Src.isFailed]

/-- Once a source is ready the page is never in the failure layout. -/
theorem ready_never_fail_layout (s : Src) (r f w : Bool) :
    failLayout .ready s r f w = false ∧ failLayout s .ready r f w = false := by
  cases s <;> simp [failLayout, retryHolds, shows, Src.isReady]

/-- Whether opening a title asks for its details: not when they're in place already. `stale`: what is in place was
saved on an earlier visit, and the newer answer never came. -/
def asks (same stale : Bool) (own : Src) : Bool :=
  !same || stale || !own.isReady

/-- A saved page isn't the end of it: opened again, or once the network is back, the title is asked for again. -/
theorem stale_asks_again (same : Bool) (own : Src) : asks same true own = true := by
  cases same <;> simp [asks]

theorem in_place_is_not_asked_again : asks true false .ready = false := by
  simp [asks, Src.isReady]

/-- A saved page stays up while it is asked for again, also when that fails: never the failure layout. -/
theorem stale_page_stays_up (core : Src) (r f w : Bool) : failLayout core .ready r f w = false :=
  (ready_never_fail_layout core r f w).2

inductive Second where
  | playDownloaded
  | downloads
deriving Repr, DecidableEq

/-- The second button: the saved copy when there is one, else Downloads. -/
def second (savedHere : Bool) : Second :=
  if savedHere then .playDownloaded else .downloads

theorem saved_plays : second true = .playDownloaded := rfl
theorem unsaved_opens_downloads : second false = .downloads := rfl

theorem second_is_downloads_iff (b : Bool) :
    second b = .downloads ↔ b = false := by
  cases b <;> simp [second]

end DetailAnswer
