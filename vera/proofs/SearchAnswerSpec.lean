/-!
# Search answer state (typed results: main quest phase 2, audit #7 and #23)

Typed Search asks every search source (addon search catalogs and IMDb
suggestions) at once. This spec fixes which of five answers the results area
shows, and how Try again and getting back online move between them. The Kotlin
object `SearchAnswer` in `phone/ui/search/SearchAnswer.kt` mirrors it and
`SearchAnswerTest` checks the same cases.

* `loading`       — nothing to show yet and a source is still working.
* `results`       — titles to show (some sources may still be working).
* `empty`         — every source answered and none had a title ("Nothing called").
* `allFailed`     — no titles and every source failed ("Couldn't reach your addons").
* `partialFailed` — after Try again or getting back online, every source is
  done, at least one failed and at least one answered: the answer (titles or
  "Nothing called") shows with one muted line naming what didn't load, and its
  own Try again. Only after a recovery: many addons answer a search they find
  nothing for with an error, so on an ordinary search a few always fail and
  saying so would be noise.

`ask` counts searches. A new query, Try again and getting back online each
start a new ask, so an answer from an older ask is stale and ignored: the old
"failed" rows can never bring the error straight back. `recovering` marks an
ask started by Try again or by getting back online: the error fades out and
"Searching…" shows instead of the error.
-/

namespace SearchAnswer

/-- One source's state for the current ask. -/
inductive Src
  | loading
  | ready
  | err
deriving Repr, DecidableEq

inductive View
  | loading
  | results
  | empty
  | allFailed
  | partialFailed
deriving Repr, DecidableEq

structure State where
  ask : Nat
  recovering : Bool
  view : View
deriving Repr, DecidableEq

def anyLoading (srcs : List Src) : Bool := srcs.any (· == .loading)
def anyErr (srcs : List Src) : Bool := srcs.any (· == .err)
def allErr (srcs : List Src) : Bool := srcs.all (· == .err)

/-- What the sources' states and whether any title came back show; `rec`: this
ask is a recovery (Try again or back online). -/
def classify (srcs : List Src) (titles rec : Bool) : View :=
  if titles then
    (if rec && !anyLoading srcs && anyErr srcs then .partialFailed else .results)
  else if srcs.isEmpty then .empty
  else if allErr srcs then .allFailed
  else if anyLoading srcs then .loading
  else if rec && anyErr srcs then .partialFailed
  else .empty

/-- A view that offers Try again. -/
def failed (v : View) : Bool := v == .allFailed || v == .partialFailed

/-- A view that watches for the network to come back and retries by itself. -/
def watchesOnline (v : View) : Bool := v == .allFailed

/-- A new query (the words changed): a fresh ask, not a recovery. -/
def query (s : State) : State := { ask := s.ask + 1, recovering := false, view := .loading }

/-- Try again: only from a failed view, which starts a recovering ask. -/
def retry (s : State) : State :=
  if failed s.view then { ask := s.ask + 1, recovering := true, view := .loading } else s

/-- The phone got back online: the same as Try again, by itself. -/
def reconnect (s : State) : State := retry s

/-- The sources for ask `n` changed. Answers to an older ask are ignored. -/
def answer (s : State) (n : Nat) (srcs : List Src) (titles : Bool) : State :=
  if n = s.ask then { s with view := classify srcs titles s.recovering } else s

/-! ## What each view needs -/

/-- Titles never show the error screen, nor "Searching…". -/
theorem titles_show (srcs : List Src) (rec : Bool) :
    classify srcs true rec = .results ∨ classify srcs true rec = .partialFailed := by
  unfold classify
  cases h : (rec && !anyLoading srcs && anyErr srcs) <;> simp

/-- The error screen means no titles and every source failed, with at least one source. -/
theorem allFailed_means (srcs : List Src) (titles rec : Bool)
    (h : classify srcs titles rec = .allFailed) :
    titles = false ∧ srcs ≠ [] ∧ allErr srcs = true := by
  unfold classify at h
  cases titles with
  | true =>
    cases hp : (rec && !anyLoading srcs && anyErr srcs) <;> simp [hp] at h
  | false =>
    by_cases he : srcs.isEmpty = true
    · simp [he] at h
    · by_cases ha : allErr srcs = true
      · refine ⟨rfl, ?_, ha⟩
        intro hn; simp [hn] at he
      · by_cases hl : anyLoading srcs = true
        · simp [he, ha, hl] at h
        · cases hp : (rec && anyErr srcs) <;> simp [he, ha, hl, hp] at h

/-- One source that answered is enough to keep the error screen away. -/
theorem ready_never_allFailed (srcs : List Src) (titles rec : Bool)
    (h : Src.ready ∈ srcs) : classify srcs titles rec ≠ .allFailed := by
  intro hc
  have ⟨_, _, ha⟩ := allFailed_means srcs titles rec hc
  unfold allErr at ha
  have := List.all_eq_true.mp ha Src.ready h
  simp at this

/-- A source still working is never reported as missing. -/
theorem loading_never_partial (srcs : List Src) (titles rec : Bool)
    (hl : anyLoading srcs = true) : classify srcs titles rec ≠ .partialFailed := by
  unfold classify
  cases titles with
  | true => simp [hl]
  | false =>
    by_cases he : srcs.isEmpty = true
    · simp [he]
    · by_cases ha : allErr srcs = true
      · simp [he, ha]
      · simp [he, ha, hl]

/-- The muted line means a recovery, something failed, and nothing is still working. -/
theorem partial_means (srcs : List Src) (titles rec : Bool)
    (h : classify srcs titles rec = .partialFailed) :
    rec = true ∧ anyErr srcs = true ∧ anyLoading srcs = false := by
  unfold classify at h
  cases titles with
  | true =>
    cases rec <;> cases hl : anyLoading srcs <;> cases hr : anyErr srcs <;> simp [hl, hr] at h ⊢
  | false =>
    by_cases he : srcs.isEmpty = true
    · simp [he] at h
    · by_cases ha : allErr srcs = true
      · simp [he, ha] at h
      · cases rec <;> cases hl : anyLoading srcs <;> cases hr : anyErr srcs <;> simp [he, ha, hl, hr] at h ⊢

/-- On an ordinary search, sources that failed while others answered stay quiet. -/
theorem ordinary_search_quiet (srcs : List Src) (titles : Bool) :
    classify srcs titles false ≠ .partialFailed := by
  intro h
  have ⟨hr, _, _⟩ := partial_means srcs titles false h
  cases hr

/-- No sources at all is an empty answer, not an error. -/
theorem no_sources_empty (rec : Bool) : classify [] false rec = .empty := by
  simp [classify]

/-! ## Transitions -/

/-- Try again from the error screen starts a recovering ask showing "Searching…". -/
theorem retry_from_error (a : Nat) (r : Bool) :
    retry ⟨a, r, .allFailed⟩ = ⟨a + 1, true, .loading⟩ := by
  simp [retry, failed]

/-- Try again from the muted line does the same. -/
theorem retry_from_partial (a : Nat) (r : Bool) :
    retry ⟨a, r, .partialFailed⟩ = ⟨a + 1, true, .loading⟩ := by
  simp [retry, failed]

/-- Try again does nothing unless something failed. -/
theorem retry_needs_failure (s : State) (h : failed s.view = false) : retry s = s := by
  simp [retry, h]

/-- Getting back online with nothing failed changes nothing. -/
theorem reconnect_quiet (s : State) (h : failed s.view = false) : reconnect s = s := by
  simp [reconnect, retry, h]

/-- Getting back online on the error screen retries by itself. -/
theorem reconnect_retries (a : Nat) (r : Bool) :
    reconnect ⟨a, r, .allFailed⟩ = ⟨a + 1, true, .loading⟩ := by
  simp [reconnect, retry, failed]

/-- Auto-retry watches for connectivity iff the view is `allFailed` (decided from
`sources`, so a late or AI row still loading never blocks it). -/
theorem watchesOnline_iff (v : View) : watchesOnline v = true ↔ v = .allFailed := by
  cases v <;> decide

/-- Any view that watches for reconnect is a failed view and actually retries on reconnect. -/
theorem watchesOnline_reconnects (s : State) (h : watchesOnline s.view = true) :
    reconnect s = ⟨s.ask + 1, true, .loading⟩ := by
  have hv : s.view = .allFailed := (watchesOnline_iff s.view).mp h
  cases s with
  | mk a r v =>
    simp at hv
    subst hv
    exact reconnect_retries a r

/-- After Try again, the old ask's failed answer is stale: it can't bring the error back. -/
theorem stale_failure_ignored (s : State) (srcs : List Src) (t : Bool)
    (h : failed s.view = true) :
    answer (retry s) s.ask srcs t = retry s := by
  simp [answer, retry, h]

/-- A new query's state never inherits the old one's recovery or view. -/
theorem query_fresh (s : State) :
    (query s).recovering = false ∧ (query s).view = .loading ∧ (query s).ask = s.ask + 1 := by
  simp [query]

/-- An answer to the current ask shows exactly what its sources say. -/
theorem answer_current (s : State) (srcs : List Src) (t : Bool) :
    (answer s s.ask srcs t).view = classify srcs t s.recovering := by
  simp [answer]

/-- Answers never change the ask or the recovery mark. -/
theorem answer_keeps (s : State) (n : Nat) (srcs : List Src) (t : Bool) :
    (answer s n srcs t).ask = s.ask ∧ (answer s n srcs t).recovering = s.recovering := by
  unfold answer
  by_cases h : n = s.ask <;> simp [h]

/-- A recovery that every source answers ends in results, not the error. -/
theorem recovery_succeeds (s : State) (srcs : List Src) (t : Bool)
    (h : failed s.view = true) (hr : Src.ready ∈ srcs) :
    (answer (retry s) (s.ask + 1) srcs t).view ≠ .allFailed := by
  have hk : (retry s).ask = s.ask + 1 := by simp [retry, h]
  have := answer_current (retry s) srcs t
  rw [hk] at this
  rw [this]
  exact ready_never_allFailed srcs t _ hr

/-- After a recovery, a source that still fails beside one that answered shows the muted line. -/
theorem recovery_names_missing :
    classify [.ready, .err] true true = .partialFailed ∧ classify [.ready, .err] false true = .partialFailed := by
  decide

/-- The same sources on an ordinary search just show the answer. -/
theorem ordinary_same_sources :
    classify [.ready, .err] true false = .results ∧ classify [.ready, .err] false false = .empty := by
  decide

end SearchAnswer
