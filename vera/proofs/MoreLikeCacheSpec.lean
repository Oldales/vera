/-!
# More Like This: saved answers and the late AI order

A title page's More Like This and trailers are saved on the device, so opening
the title again is instant, and the row no longer waits for the AI order. This
spec fixes when a saved answer may be shown and what a background result may
change. `vera/reco/more-like/saved.js` (the store) and `more()` in
`vera/reco/more-like.js` mirror it.

* `key` — title, AI model, semantic and TVDB settings.
* `adult` — the answer was made with 18+ on (part of the key in the code).
* `tvdb` — fingerprint of the TVDB key.
* `at` / `day` — when it was saved (ms, and the local day).
* `aiLate` — the AI order was still to come, or failed.
-/

namespace MoreLikeCache

/-- How long a saved answer may be shown, in ms (7 days). -/
def maxAge : Nat := 7 * 86400000

structure Answer where
  id : Nat
  complete : Bool
deriving Repr, DecidableEq

structure Ask where
  key : Nat
  adult : Bool
  tvdb : Nat
  now : Nat
  day : Nat
deriving Repr, DecidableEq

structure Saved where
  key : Nat
  adult : Bool
  tvdb : Nat
  at_ : Nat
  day : Nat
  aiLate : Bool
  answer : Answer
deriving Repr, DecidableEq

/-- Only a complete answer is saved. -/
def save (q : Ask) (aiLate : Bool) (a : Answer) : Option Saved :=
  if a.complete then some ⟨q.key, q.adult, q.tvdb, q.now, q.day, aiLate, a⟩ else none

/-- A saved answer fits this ask. A clock set back (saved "later" than now) does not. -/
def fits (q : Ask) (s : Saved) : Bool :=
  s.key == q.key && s.adult == q.adult && s.tvdb == q.tvdb &&
    decide (s.at_ ≤ q.now) && decide (q.now - s.at_ ≤ maxAge)

def read (q : Ask) (s : Saved) : Option Answer :=
  if fits q s then some s.answer else none

/-- Shown at once, but asked again in the background for the next open. -/
def refreshes (q : Ask) (s : Saved) : Bool :=
  s.aiLate || s.day != q.day

theorem incomplete_never_saved (q : Ask) (l : Bool) (a : Answer) (h : a.complete = false) :
    save q l a = none := by
  simp [save, h]

/-- An answer made with 18+ on is never read with 18+ off, nor the other way round. -/
theorem adult_never_crosses (q : Ask) (s : Saved) (h : s.adult ≠ q.adult) :
    read q s = none := by
  simp [read, fits, h]

theorem other_title_never_read (q : Ask) (s : Saved) (h : s.key ≠ q.key) :
    read q s = none := by
  simp [read, fits, h]

theorem other_tvdb_never_read (q : Ask) (s : Saved) (h : s.tvdb ≠ q.tvdb) :
    read q s = none := by
  simp [read, fits, h]

theorem too_old_never_read (q : Ask) (s : Saved) (h : maxAge < q.now - s.at_) :
    read q s = none := by
  have : ¬ (q.now - s.at_ ≤ maxAge) := by omega
  simp [read, fits, this]

/-- What was just saved is read back, unchanged. -/
theorem saved_is_read (q : Ask) (l : Bool) (a : Answer) (h : a.complete = true) :
    (save q l a).bind (read q) = some a := by
  simp [save, h, read, fits]

/-! ## The slot a title has while the app runs -/

/-- What the next open gets, and whether it is asked again after a while. -/
structure Slot where
  next : Answer
  retry : Bool
deriving Repr, DecidableEq

/-- A background result (a refresh, or the AI order). `current` is false when the
slot was replaced or cleared meanwhile. -/
def land (current : Bool) (s : Slot) (r : Answer) : Slot :=
  if !current then s
  else if r.complete then ⟨r, false⟩
  else ⟨s.next, true⟩

/-- A page keeps the answer it was given; only the slot moves on. -/
structure View where
  shown : Answer
  slot : Slot
deriving Repr, DecidableEq

def openPage (s : Slot) : View := ⟨s.next, s⟩
def View.land (v : View) (current : Bool) (r : Answer) : View :=
  ⟨v.shown, MoreLikeCache.land current v.slot r⟩

theorem open_page_never_reshuffles (s : Slot) (c : Bool) (r : Answer) :
    ((openPage s).land c r).shown = s.next := by
  rfl

theorem next_open_gets_it (s : Slot) (r : Answer) (h : r.complete = true) :
    (openPage (land true s r)).shown = r := by
  simp [openPage, land, h]

/-- A failed background run keeps the answer there was, and tries again later. -/
theorem failure_keeps_answer (s : Slot) (r : Answer) (h : r.complete = false) :
    land true s r = ⟨s.next, true⟩ := by
  simp [land, h]

theorem replaced_slot_untouched (s : Slot) (r : Answer) : land false s r = s := by
  simp [land]

/-- The slot only ever holds complete answers. -/
theorem slot_stays_complete (c : Bool) (s : Slot) (r : Answer) (h : s.next.complete = true) :
    (land c s r).next.complete = true := by
  cases c <;> cases hr : r.complete <;> simp [land, h, hr]

end MoreLikeCache
