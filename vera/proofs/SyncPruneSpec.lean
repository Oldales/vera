/-
  Vera Sync Cron Gating & Per-Device Key Pruning Specification (Lean 4).
  Mirrors:
    - `vera/sync/worker/common.js` (`devicePrefixOf`, `runDailyCron`, pruning constants)
    - `vera/sync/worker/index.js` (`scheduled`, and pruning before the size check and before the `careful` try)
    - `vera/sync/worker/store.js` (`pruneDevices`: the PK-range predicate below, on the account's entries in memory)
    - `vera/reco/host.js` (fail-closed `isSynced`)
    - `vera/reco/watch.js` (two-phase lossless `watchMarks` compaction with `_boundMarks` no-loop check)

  Invariants proved:
  1. Cron gating (`runDailyCron`): on the hourly cron (`"0 * * * *"`), daily maintenance runs at exactly one
     UTC hour (`3`) per 24-hour day; manual/test triggers (`none`) and non-hourly crons always run daily maintenance.
  2. Activity backfill guard: once `account_activity` is non-empty, cron never scans the accounts, and any account
     without an `account_activity` row is never pruned as idle. The watch diary goes with the entries, never apart from them.
  3. Raw-string per-device SQL predicate fidelity: the exact SQLite PK-range + length + no-`_`-in-suffix predicate
     (`k >= prefix ∧ k < end ∧ length(k) > prefix.length ∧ ¬suffix.contains '_'`, with ASCII `'_'` = 95 → ``'`'`` = 96)
     matches `<kind>:<viewer>_<device>` iff `(kind, viewer)` matches and `device` is non-empty with no `_`;
     it strictly excludes underscore-prefixed sibling viewers (`v1` vs `v1_2`), other kinds, and empty-device keys (`v1_`).
  4. `forYouSignals:*` expiry + active-first ranking (`signalRankLt` used directly): active (non-null) rows strictly
     precede `'null'` tombstones; surviving count is bounded by `maxDevices`, every surviving row has `s ≥ cutoff`,
     and up to `maxDevices` fresh non-null rows ALWAYS survive regardless of newer tombstones or expired rows.
  5. `statsShare:*` and `watchMarks:*` server pruning: non-null rows are NEVER deleted regardless of age;
     recent `'null'` tombstones (`< tombstoneAge`) are preserved; only expired `'null'` tombstones are deleted.
  6. Quota safety: pruning before the size check (or before `careful` retry) never increases account bytes or rows.
  7. Two-phase lossless `watchMarks` compaction:
     - `isSynced` fails closed whenever signed out, sync disabled, in-flight (`busy`), unconfirmed account, dirty, or held.
     - If `_boundMarks` evicts a folded mark (`bounded = prev`), Phase 1 performs NO write (no sync loop) and Phase 2
       checks coverage against the persisted `stored` map so evicted marks are never cleared.
     - Clearing a stale key only when `isSynced` and covered by `stored` preserves the exact merged mark for every title,
       and stamping the clear at `oldT + 1` ensures any offline edit at `t' > oldT + 1` strictly wins under LWW.
-/

namespace Vera.SyncPrune

-- ---------------------------------------------------------------------------
-- 1. Cron gating & legacy activity backfill guard
-- ---------------------------------------------------------------------------

def hourlyCron : String := "0 * * * *"
def dailyUtcHour : Nat := 3

/-- Whether daily retention (logs, share long-TTL, idle accounts) runs on this cron invocation. -/
def runDailyCron (cron : Option String) (utcHour : Nat) : Bool :=
  match cron with
  | none => true
  | some c => c != hourlyCron || utcHour == dailyUtcHour

theorem hourly_skips_other_hours (h : Nat) (hne : h ≠ dailyUtcHour) :
    runDailyCron (some hourlyCron) h = false := by
  simp [runDailyCron, hne]

theorem hourly_runs_at_daily_hour :
    runDailyCron (some hourlyCron) dailyUtcHour = true := by
  simp [runDailyCron]

theorem daily_runs_once_per_day :
    ((List.range 24).filter (fun h => runDailyCron (some hourlyCron) h)).length = 1 := by
  decide

theorem manual_or_test_always_runs_daily (h : Nat) :
    runDailyCron none h = true := rfl

theorem custom_cron_always_runs_daily (c : String) (h : Nat) (hc : c ≠ hourlyCron) :
    runDailyCron (some c) h = true := by
  simp [runDailyCron, hc]

/-- Guarded backfill only scans `entries` when `account_activity` is completely empty. -/
def backfillScansEntries (activityCount : Nat) : Bool :=
  activityCount == 0

theorem nonempty_activity_never_scans_entries (n : Nat) (h : n > 0) :
    backfillScansEntries n = false := by
  simp [backfillScansEntries]
  omega

/-- Idle pruning deletes an account's entries iff it has an `account_activity` row with `lastSeen < cutoff`. -/
def isIdlePruned (lastSeen : Option Nat) (cutoff : Nat) : Bool :=
  match lastSeen with
  | none => false
  | some seen => decide (seen < cutoff)

theorem untracked_account_never_pruned (cutoff : Nat) :
    isIdlePruned none cutoff = false := rfl

theorem active_account_never_pruned (seen cutoff : Nat) (h : cutoff ≤ seen) :
    isIdlePruned (some seen) cutoff = false := by
  simp [isIdlePruned]
  omega

/-- What the daily clean-up leaves of a table that has an account's rows in it: the entries, and the watch diary's two. -/
def afterIdlePrune {R : Type} (account : R → String) (seen : String → Option Nat) (cutoff : Nat) (rows : List R) : List R :=
  rows.filter (fun r => !isIdlePruned (seen (account r)) cutoff)

/-- One batch clears them all by the same rule, before the visits it goes by: an account's diary goes when its entries go,
    and not before. So a device that comes back finds both or neither, and no part is left without its head. -/
theorem diary_goes_with_the_entries {R S : Type} (ofR : R → String) (ofS : S → String) (seen : String → Option Nat) (cutoff : Nat)
    (entries : List R) (diary : List S) (r : R) (s : S) (hr : r ∈ entries) (hs : s ∈ diary) (h : ofR r = ofS s) :
    r ∈ afterIdlePrune ofR seen cutoff entries ↔ s ∈ afterIdlePrune ofS seen cutoff diary := by
  simp [afterIdlePrune, hr, hs, h]

-- ---------------------------------------------------------------------------
-- 2. Raw-string per-device SQL predicate & viewer prefix isolation
-- ---------------------------------------------------------------------------

inductive DeviceKind where
  | forYouSignals
  | statsShare
  | watchMarks
  deriving DecidableEq, Repr

def DeviceKind.tag : DeviceKind → String
  | .forYouSignals => "forYouSignals:"
  | .statsShare => "statsShare:"
  | .watchMarks => "watchMarks:"

/-- Exact prefix and exclusive upper bound built by `devicePrefixOf`: `'_'` (95) → ``'`'`` (96). -/
def prefixOf (kind : DeviceKind) (viewer : String) : String :=
  kind.tag ++ viewer ++ "_"

def endOf (kind : DeviceKind) (viewer : String) : String :=
  kind.tag ++ viewer ++ "`"

/-- ASCII successor property backing the SQLite B-tree PK range `[prefix, end)`. -/
theorem underscore_lt_backtick : ('_').toNat + 1 = ('`').toNat := by decide

/-- Exact lexicographic `<` on `List Char` matching SQLite `BINARY` collation (unsigned codepoint order). -/
def lexLt : List Char → List Char → Bool
  | [], [] => false
  | [], _ :: _ => true
  | _ :: _, [] => false
  | a :: as, b :: bs => if a.toNat < b.toNat then true else if b.toNat < a.toNat then false else lexLt as bs

def lexLe (a b : List Char) : Bool := !lexLt b a

/-- Exact model of the SQLite WHERE predicate in `vera/sync/worker/index.js`:
    `k >= prefix AND k < end AND length(k) > prefix.length AND instr(substr(k, prefix.length + 1), '_') = 0`. -/
def sqlMatchesChars (p e k : List Char) : Bool :=
  lexLe p k && lexLt k e && decide (p.length < k.length) && !(k.drop p.length).contains '_'

def sqlMatches (kind : DeviceKind) (viewer key : String) : Bool :=
  sqlMatchesChars (prefixOf kind viewer).toList (endOf kind viewer).toList key.toList

private theorem char_eq_of_toNat {a b : Char} (h : a.toNat = b.toNat) : a = b :=
  Char.ext (UInt32.eq_of_toBitVec_eq (BitVec.eq_of_toNat_eq h))

private theorem lexLt_nil_right (cs : List Char) : lexLt cs [] = false := by
  cases cs <;> rfl

private theorem lexLt_prefix_range (base : List Char) :
    ∀ k : List Char,
      (lexLe (base ++ ['_']) k = true ∧ lexLt k (base ++ ['`']) = true) ↔
        ∃ suf : List Char, k = base ++ ['_'] ++ suf := by
  induction base with
  | nil =>
    intro k
    cases k with
    | nil =>
      constructor
      · intro ⟨h1, _⟩; simp [lexLe, lexLt] at h1
      · rintro ⟨_, h⟩; cases h
    | cons c cs =>
      constructor
      · intro ⟨h1, h2⟩
        simp [lexLe, lexLt, lexLt_nil_right] at h1 h2
        have h95 : ('_').toNat = 95 := rfl
        have heq : c = '_' := char_eq_of_toNat (by omega)
        subst heq
        exact ⟨cs, rfl⟩
      · rintro ⟨suf, h⟩
        simp only [List.nil_append, List.cons_append, List.cons.injEq] at h
        obtain ⟨rfl, rfl⟩ := h
        simp [lexLe, lexLt, lexLt_nil_right]
  | cons a as ih =>
    intro k
    cases k with
    | nil =>
      constructor
      · intro ⟨h1, _⟩; simp [lexLe, lexLt] at h1
      · rintro ⟨_, h⟩; cases h
    | cons c cs =>
      constructor
      · intro ⟨h1, h2⟩
        simp only [List.cons_append, lexLe, lexLt, Bool.not_eq_true'] at h1 h2
        have hca : c = a := by
          by_cases hlt1 : c.toNat < a.toNat
          · simp [hlt1] at h1
          · by_cases hlt2 : a.toNat < c.toNat
            · simp [hlt1, hlt2] at h2
            · exact char_eq_of_toNat (by omega)
        subst hca
        have hnlt : ¬ c.toNat < c.toNat := Nat.lt_irrefl _
        simp only [hnlt, ite_false] at h1 h2
        have hle' : lexLe (as ++ ['_']) cs = true := by simp [lexLe, h1]
        obtain ⟨suf, hsuf⟩ := (ih cs).mp ⟨hle', h2⟩
        exact ⟨suf, by simp [hsuf]⟩
      · rintro ⟨suf, h⟩
        simp only [List.cons_append, List.cons.injEq] at h
        obtain ⟨rfl, rfl⟩ := h
        obtain ⟨h1', h2'⟩ := (ih (as ++ ['_'] ++ suf)).mpr ⟨suf, rfl⟩
        simp [lexLe, lexLt] at h1' h2' ⊢
        exact ⟨h1', h2'⟩

/-- Concrete verification of SQL range + length + no-`_` isolation on raw strings:
    - matches `<kind>:<viewer>_<device>`
    - rejects sibling viewer with underscore prefix (`v1` vs `v1_2`, `v1_2` vs `v1`)
    - rejects empty-device key (`forYouSignals:v1_`)
    - rejects other kinds (`statsShare:v1_devA`). -/
theorem sql_raw_string_isolation_checks :
    sqlMatches .forYouSignals "v1" "forYouSignals:v1_devA" = true ∧
    sqlMatches .forYouSignals "v1" "forYouSignals:v1_2_devA" = false ∧
    sqlMatches .forYouSignals "v1_2" "forYouSignals:v1_devA" = false ∧
    sqlMatches .forYouSignals "v1_2" "forYouSignals:v1_2_devA" = true ∧
    sqlMatches .forYouSignals "v1" "forYouSignals:v1_" = false ∧
    sqlMatches .forYouSignals "v1" "statsShare:v1_devA" = false ∧
    sqlMatches .forYouSignals "v1" "forYouSignals:v1" = false := by
  decide

private theorem drop_append_self (p d : List Char) : (p ++ d).drop p.length = d := by
  induction p with
  | nil => simp
  | cons _ _ ih => simp [ih]

/-- General theorem: for ANY prefix `base ++ ['_']` and `base ++ ['`']`, `sqlMatchesChars` holds iff
    `k = base ++ ['_'] ++ dev` for some non-empty `dev` containing no `'_'`. -/
theorem sqlMatchesChars_iff (base k : List Char) :
    sqlMatchesChars (base ++ ['_']) (base ++ ['`']) k = true ↔
      ∃ dev : List Char, k = base ++ ['_'] ++ dev ∧ dev ≠ [] ∧ !dev.contains '_' := by
  unfold sqlMatchesChars
  simp only [Bool.and_eq_true, decide_eq_true_eq]
  constructor
  · rintro ⟨⟨⟨h1, h2⟩, hlen⟩, hno⟩
    obtain ⟨dev, rfl⟩ := (lexLt_prefix_range base k).mp ⟨h1, h2⟩
    refine ⟨dev, rfl, ?_, ?_⟩
    · intro hnil; subst hnil; simp at hlen
    · rwa [drop_append_self] at hno
  · rintro ⟨dev, rfl, hne, hno⟩
    obtain ⟨h1, h2⟩ := (lexLt_prefix_range base (base ++ ['_'] ++ dev)).mpr ⟨dev, rfl⟩
    refine ⟨⟨⟨h1, h2⟩, ?_⟩, ?_⟩
    · cases dev with
      | nil => exact absurd rfl hne
      | cons _ _ => simp
    · rwa [drop_append_self]

/-- General viewer-isolation theorem on raw strings: if `sqlMatchesChars` matches two bases on the
    same key `k`, the bases MUST be identical (the suffix has no `'_'`, pinning the last `'_'` uniquely). -/
theorem sql_unique_viewer_match (b1 b2 k : List Char)
    (h1 : sqlMatchesChars (b1 ++ ['_']) (b1 ++ ['`']) k = true)
    (h2 : sqlMatchesChars (b2 ++ ['_']) (b2 ++ ['`']) k = true) :
    b1 = b2 := by
  obtain ⟨d1, hk1, _, hnd1⟩ := (sqlMatchesChars_iff b1 k).mp h1
  obtain ⟨d2, hk2, _, hnd2⟩ := (sqlMatchesChars_iff b2 k).mp h2
  have heq : b1 ++ ('_' :: d1) = b2 ++ ('_' :: d2) := by
    simpa [List.append_assoc] using hk1.symm.trans hk2
  have noMem1 : '_' ∉ d1 := by simpa [List.contains_iff_mem] using hnd1
  have noMem2 : '_' ∉ d2 := by simpa [List.contains_iff_mem] using hnd2
  have hlen : b1.length = b2.length := by
    by_cases hne : b1.length = b2.length
    · exact hne
    · rcases Nat.lt_or_gt_of_ne hne with hlt | hgt
      · have hget := congrArg (fun l => l[b2.length]?) heq
        have hr : (b2 ++ ('_' :: d2))[b2.length]? = some '_' := by simp
        have hl : (b1 ++ ('_' :: d1))[b2.length]? = d1[b2.length - b1.length - 1]? := by
          rw [List.getElem?_append_right (by omega)]
          have hi : b2.length - b1.length = (b2.length - b1.length - 1) + 1 := by omega
          rw [hi]; rfl
        rw [hl, hr] at hget
        exact False.elim (noMem1 (List.mem_of_getElem? hget))
      · have hget := congrArg (fun l => l[b1.length]?) heq
        have hl : (b1 ++ ('_' :: d1))[b1.length]? = some '_' := by simp
        have hr : (b2 ++ ('_' :: d2))[b1.length]? = d2[b1.length - b2.length - 1]? := by
          rw [List.getElem?_append_right (by omega)]
          have hi : b1.length - b2.length = (b1.length - b2.length - 1) + 1 := by omega
          rw [hi]; rfl
        rw [hl, hr] at hget
        exact False.elim (noMem2 (List.mem_of_getElem? hget.symm))
  exact (List.append_inj heq hlen).1

-- ---------------------------------------------------------------------------
-- 3. Server-side `forYouSignals:*` expiry + active-first ranking (`signalRankLt`)
-- ---------------------------------------------------------------------------

structure EntryRow where
  key : String
  isNull : Bool
  s : Nat
  t : Nat
  deriving DecidableEq, Repr

/-- Exact comparator matching `ORDER BY (v = 'null') ASC, s DESC, t DESC, k DESC`. -/
def signalRankLt (a b : EntryRow) : Bool :=
  if a.isNull != b.isNull then !a.isNull
  else if a.s != b.s then a.s > b.s
  else if a.t != b.t then a.t > b.t
  else a.key > b.key

/-- Every non-null row strictly outranks every `'null'` tombstone regardless of timestamps. -/
theorem live_outranks_tombstone (a b : EntryRow) (ha : a.isNull = false) (hb : b.isNull = true) :
    signalRankLt a b = true ∧ signalRankLt b a = false := by
  simp [signalRankLt, ha, hb]

/-- Insertion sort by `signalRankLt` (deterministic, matches SQL `ORDER BY`). -/
def insertBy (lt : EntryRow → EntryRow → Bool) (x : EntryRow) : List EntryRow → List EntryRow
  | [] => [x]
  | y :: ys => if lt x y then x :: y :: ys else y :: insertBy lt x ys

def sortBy (lt : EntryRow → EntryRow → Bool) : List EntryRow → List EntryRow
  | [] => []
  | x :: xs => insertBy lt x (sortBy lt xs)

/-- Exact model of `SELECT k ... WHERE s >= cutoff ORDER BY (v = 'null') ASC, s DESC, t DESC, k DESC LIMIT maxDevices`. -/
def keepSignals (cutoff maxDevices : Nat) (rows : List EntryRow) : List EntryRow :=
  (sortBy signalRankLt (rows.filter (fun r => decide (cutoff ≤ r.s)))).take maxDevices

private theorem mem_insertBy (lt : EntryRow → EntryRow → Bool) (x r : EntryRow) :
    ∀ xs : List EntryRow, r ∈ insertBy lt x xs ↔ r = x ∨ r ∈ xs
  | [] => by simp [insertBy]
  | y :: ys => by
    unfold insertBy
    split
    · simp
    · simp only [List.mem_cons, mem_insertBy lt x r ys]
      constructor
      · rintro (h | h | h)
        · exact Or.inr (Or.inl h)
        · exact Or.inl h
        · exact Or.inr (Or.inr h)
      · rintro (h | h | h)
        · exact Or.inr (Or.inl h)
        · exact Or.inl h
        · exact Or.inr (Or.inr h)

private theorem mem_sortBy (lt : EntryRow → EntryRow → Bool) (r : EntryRow) :
    ∀ xs : List EntryRow, r ∈ sortBy lt xs ↔ r ∈ xs
  | [] => by simp [sortBy]
  | x :: xs => by simp [sortBy, mem_insertBy, mem_sortBy]

/-- A list has all non-null rows before all `'null'` rows. -/
def LiveBeforeNull : List EntryRow → Prop
  | [] => True
  | x :: xs => (x.isNull = true → ∀ y ∈ xs, y.isNull = true) ∧ LiveBeforeNull xs

private theorem insertBy_preserves_liveBeforeNull (x : EntryRow) :
    ∀ xs : List EntryRow, LiveBeforeNull xs → LiveBeforeNull (insertBy signalRankLt x xs)
  | [], _ => ⟨(fun _ _ h => nomatch h), trivial⟩
  | y :: ys, ⟨hy, hys⟩ => by
    unfold insertBy
    by_cases hlt : signalRankLt x y = true
    · simp only [hlt, ite_true, LiveBeforeNull]
      refine ⟨?_, hy, hys⟩
      intro hx z hz
      simp only [List.mem_cons] at hz
      have hyNull : y.isNull = true := by
        cases hyn : y.isNull
        · have := (live_outranks_tombstone y x hyn hx).2
          rw [hlt] at this; cases this
        · rfl
      rcases hz with rfl | hz
      · exact hyNull
      · exact hy hyNull z hz
    · simp only [hlt]
      refine ⟨?_, insertBy_preserves_liveBeforeNull x ys hys⟩
      intro hyNull z hz
      rw [mem_insertBy] at hz
      rcases hz with rfl | hz
      · cases hzn : z.isNull
        · have := (live_outranks_tombstone z y hzn hyNull).1
          exact absurd this hlt
        · rfl
      · exact hy hyNull z hz

private theorem sortBy_liveBeforeNull : ∀ xs : List EntryRow, LiveBeforeNull (sortBy signalRankLt xs)
  | [] => trivial
  | x :: xs => insertBy_preserves_liveBeforeNull x _ (sortBy_liveBeforeNull xs)

private theorem liveBeforeNull_split : ∀ xs : List EntryRow, LiveBeforeNull xs →
    ∀ r ∈ xs, r.isNull = false → ∀ n, (xs.filter (fun z => !z.isNull)).length ≤ n → r ∈ xs.take n
  | [], _, _, h, _, _, _ => nomatch h
  | x :: xs, ⟨hx, hxs⟩, r, hr, hrlive, n, hcap => by
    cases hxn : x.isNull
    · simp only [List.filter, hxn, Bool.not_false, List.length_cons] at hcap
      cases n with
      | zero => omega
      | succ m =>
        simp only [List.take_succ_cons, List.mem_cons] at hr ⊢
        rcases hr with rfl | hr'
        · exact Or.inl rfl
        · exact Or.inr (liveBeforeNull_split xs hxs r hr' hrlive m (by omega))
    · simp only [List.mem_cons] at hr
      rcases hr with rfl | hr'
      · rw [hxn] at hrlive; cases hrlive
      · have := hx hxn r hr'
        rw [hrlive] at this; cases this

theorem signals_bounded (cutoff maxDevices : Nat) (rows : List EntryRow) :
    (keepSignals cutoff maxDevices rows).length ≤ maxDevices := by
  unfold keepSignals
  exact List.length_take_le _ _

theorem signals_all_fresh (cutoff maxDevices : Nat) (rows : List EntryRow) :
    ∀ r ∈ keepSignals cutoff maxDevices rows, cutoff ≤ r.s := by
  intro r hr
  unfold keepSignals at hr
  have hmem := (mem_sortBy signalRankLt r _).mp (List.mem_of_mem_take hr)
  simp only [List.mem_filter, decide_eq_true_eq] at hmem
  exact hmem.2

private theorem count_live_insertBy (p : EntryRow → Bool) (lt : EntryRow → EntryRow → Bool) (x : EntryRow) :
    ∀ xs : List EntryRow, ((insertBy lt x xs).filter p).length = (if p x then 1 else 0) + (xs.filter p).length
  | [] => by cases px : p x <;> simp [insertBy, List.filter, px]
  | y :: ys => by
    unfold insertBy
    by_cases hlt : lt x y = true
    · simp only [hlt, ite_true]
      cases px : p x <;> cases py : p y <;> simp [List.filter, px, py] <;> omega
    · simp only [hlt]
      have ih := count_live_insertBy p lt x ys
      cases py : p y <;> cases px : p x <;> simp [List.filter, px, py] at ih ⊢ <;> omega

private theorem count_live_sortBy (p : EntryRow → Bool) (lt : EntryRow → EntryRow → Bool) :
    ∀ xs : List EntryRow, ((sortBy lt xs).filter p).length = (xs.filter p).length
  | [] => rfl
  | x :: xs => by
    simp only [sortBy, count_live_insertBy, count_live_sortBy, List.filter]
    cases px : p x <;> simp <;> omega

/-- If a viewer has at most `maxDevices` fresh non-null `forYouSignals` rows, EVERY one of them survives
    under the actual `signalRankLt` sort, regardless of newer `'null'` tombstones or expired rows. -/
theorem fresh_active_signals_kept (cutoff maxDevices : Nat) (rows : List EntryRow)
    (hcap : (rows.filter (fun r => decide (cutoff ≤ r.s) && !r.isNull)).length ≤ maxDevices)
    (r : EntryRow) (hmem : r ∈ rows) (hfresh : cutoff ≤ r.s) (hlive : r.isNull = false) :
    r ∈ keepSignals cutoff maxDevices rows := by
  unfold keepSignals
  let fresh := rows.filter (fun r => decide (cutoff ≤ r.s))
  have hr_fresh : r ∈ sortBy signalRankLt fresh := (mem_sortBy signalRankLt r fresh).mpr (by simp [fresh, hmem, hfresh])
  have hlive_len : ((sortBy signalRankLt fresh).filter (fun z => !z.isNull)).length ≤ maxDevices := by
    rw [count_live_sortBy]
    have heq : fresh.filter (fun z => !z.isNull) = rows.filter (fun z => decide (cutoff ≤ z.s) && !z.isNull) := by
      simp only [fresh, List.filter_filter]
      congr 1; funext x; exact Bool.and_comm _ _
    rw [heq]; exact hcap
  exact liveBeforeNull_split _ (sortBy_liveBeforeNull fresh) r hr_fresh hlive maxDevices hlive_len

-- ---------------------------------------------------------------------------
-- 4. Server-side `statsShare:*` & `watchMarks:*` lossless tombstone pruning
-- ---------------------------------------------------------------------------

/-- Keep a `statsShare:*` or `watchMarks:*` row iff it is non-null OR its tombstone is still within `tombstoneCutoff`. -/
def keepDurableDeviceRow (tombstoneCutoff : Nat) (r : EntryRow) : Bool :=
  !r.isNull || decide (tombstoneCutoff ≤ r.s)

theorem live_stats_and_marks_never_deleted (tombstoneCutoff : Nat) (r : EntryRow) (hlive : r.isNull = false) :
    keepDurableDeviceRow tombstoneCutoff r = true := by
  simp [keepDurableDeviceRow, hlive]

theorem recent_tombstones_preserved (tombstoneCutoff : Nat) (r : EntryRow) (hrecent : tombstoneCutoff ≤ r.s) :
    keepDurableDeviceRow tombstoneCutoff r = true := by
  simp [keepDurableDeviceRow, hrecent]

theorem expired_tombstones_removed (tombstoneCutoff : Nat) (r : EntryRow)
    (hnull : r.isNull = true) (hexp : r.s < tombstoneCutoff) :
    keepDurableDeviceRow tombstoneCutoff r = false := by
  have : ¬ tombstoneCutoff ≤ r.s := by omega
  simp [keepDurableDeviceRow, hnull, this]

-- ---------------------------------------------------------------------------
-- 5. Pruning before the size check (and before `careful` retry) is quota-monotone
-- ---------------------------------------------------------------------------

theorem prune_never_grows_count {α : Type} (p : α → Bool) (xs : List α) :
    (xs.filter p).length ≤ xs.length :=
  List.length_filter_le p xs

theorem prune_never_grows_bytes (sizeOf : EntryRow → Nat) (p : EntryRow → Bool) :
    ∀ xs : List EntryRow,
      ((xs.filter p).map sizeOf).sum ≤ (xs.map sizeOf).sum
  | [] => by simp
  | x :: xs => by
    have ih := prune_never_grows_bytes sizeOf p xs
    by_cases h : p x = true
    · simp only [List.filter, h, List.map_cons, List.sum_cons]
      omega
    · have hf : p x = false := Bool.eq_false_iff.mpr h
      simp only [List.filter, hf, List.map_cons, List.sum_cons]
      omega

-- ---------------------------------------------------------------------------
-- 6. Client-side fail-closed `isSynced` & two-phase lossless `watchMarks` compaction
-- ---------------------------------------------------------------------------

/-- Exact mirror of `host.storage.isSynced(key)` (`vera/reco/host.js`). -/
structure SyncDurability where
  hasCloudSync : Bool
  syncOn : Bool
  signedIn : Bool
  busy : Bool
  accountConfirmed : Bool
  dirty : Bool
  held : Bool -- noRoom / tooBig / unknownKeys
  deriving DecidableEq, Repr

def isSynced (d : SyncDurability) : Bool :=
  d.hasCloudSync && d.syncOn && d.signedIn && !d.busy && d.accountConfirmed && !d.dirty && !d.held

theorem isSynced_fail_closed_busy (d : SyncDurability) (h : d.busy = true) :
    isSynced d = false := by simp [isSynced, h]

theorem isSynced_fail_closed_signed_out (d : SyncDurability) (h : d.signedIn = false) :
    isSynced d = false := by simp [isSynced, h]

theorem isSynced_fail_closed_unconfirmed (d : SyncDurability) (h : d.accountConfirmed = false) :
    isSynced d = false := by simp [isSynced, h]

theorem isSynced_fail_closed_dirty_or_held (d : SyncDurability) (h : d.dirty = true ∨ d.held = true) :
    isSynced d = false := by
  rcases h with hd | hh
  · simp [isSynced, hd]
  · simp [isSynced, hh]

/-- One title's mark: `(time, outCount)` determines precedence (`watch._marksRead`). -/
structure Mark where
  time : Nat
  outCount : Nat
  deriving DecidableEq, Repr

/-- `m1` covers (is at least as new as) `m2`. -/
def covers (m1 m2 : Mark) : Bool :=
  decide (m2.time < m1.time) || (decide (m1.time = m2.time) && decide (m2.outCount ≤ m1.outCount))

/-- Join of two marks: identical to `watch._marksRead` tie-breaking. -/
def joinMark (a b : Mark) : Mark :=
  if b.time > a.time || (b.time == a.time && b.outCount > a.outCount) then b else a

theorem joinMark_comm (a b : Mark) : joinMark a b = joinMark b a := by
  cases a with | mk ta oa =>
  cases b with | mk tb ob =>
  unfold joinMark
  by_cases h1 : tb > ta
  · have h2 : ¬ ta > tb := by omega
    have h3 : (ta == tb) = false := beq_false_of_ne (by omega)
    have h4 : (tb == ta) = false := beq_false_of_ne (by omega)
    simp [h1, h2, h3, h4]
  · by_cases h2 : ta > tb
    · have h3 : (ta == tb) = false := beq_false_of_ne (by omega)
      have h4 : (tb == ta) = false := beq_false_of_ne (by omega)
      simp [h1, h2, h3, h4]
    · have heq : ta = tb := by omega
      subst heq
      by_cases h3 : ob > oa
      · have h4 : ¬ oa > ob := by omega
        simp [h3, h4]
      · by_cases h4 : oa > ob
        · simp [h3, h4]
        · have hoeq : oa = ob := by omega
          subst hoeq
          simp

theorem joinMark_idem (a : Mark) : joinMark a a = a := by
  unfold joinMark; simp

/-- If `own` covers `stale`, merging `own` with `stale` equals `own`: clearing `stale` loses nothing. -/
theorem covered_mark_lossless (own stale : Mark) (hc : covers own stale = true) :
    joinMark own stale = own := by
  cases own with | mk to oo =>
  cases stale with | mk ts os =>
  simp only [covers, Bool.or_eq_true, Bool.and_eq_true, decide_eq_true_eq] at hc
  unfold joinMark
  rcases hc with hlt | ⟨heq, hle⟩
  · have h1 : ¬ ts > to := by omega
    have h2 : (ts == to) = false := beq_false_of_ne (by omega)
    simp [h1, h2]
  · subst heq
    have h1 : ¬ to > to := by omega
    have h2 : ¬ os > oo := by omega
    simp [h1, h2]

/-- Phase 1 write guard: writes `ownKey` ONLY when `_boundMarks(merged) ≠ stored` (eliminating cap-eviction loops). -/
def phase1Writes {M : Type} [DecidableEq M] (stored bounded : M) : Bool :=
  bounded != stored

theorem eviction_no_sync_loop {M : Type} [DecidableEq M] (stored : M) :
    phase1Writes stored stored = false := by
  simp [phase1Writes]

/-- Phase 2 clear guard: `stale` may only be cleared once `isSynced` holds AND the persisted `stored` copy covers `stale`. -/
def canClearStale (d : SyncDurability) (stored stale : Mark) : Bool :=
  isSynced d && covers stored stale

theorem two_phase_preserves_mark (d : SyncDurability) (stored stale : Mark)
    (h : canClearStale d stored stale = true) :
    isSynced d = true ∧ joinMark stored stale = stored := by
  simp only [canClearStale, Bool.and_eq_true] at h
  exact ⟨h.1, covered_mark_lossless stored stale h.2⟩

/-- Minimal timestamp bump `oldT + 1` beats `oldT` on the server while losing to any offline edit `offlineT > oldT + 1`. -/
def clearRev (oldT : Nat) : Nat := oldT + 1

theorem clear_beats_old (oldT : Nat) : oldT < clearRev oldT :=
  Nat.lt_succ_self oldT

theorem offline_edit_beats_clear (oldT offlineT : Nat) (h : oldT + 1 < offlineT) :
    clearRev oldT < offlineT := h

theorem clear_accepted_by_server (oldT now : Nat) (hpos : 0 < oldT) (hage : oldT < now) :
    0 < clearRev oldT ∧ clearRev oldT ≤ now := by
  unfold clearRev; omega

end Vera.SyncPrune
