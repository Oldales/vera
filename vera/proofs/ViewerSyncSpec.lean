/-
  Vera Viewer & Based-Key Sync Specification (Lean 4)

  Models the four interacting invariants shipped in REV 151:
    1. Mirror-only viewer saves (`viewers.save(v, { mirror: true })`, used by
       `veraStremio.reconcile`, `veraStremio.putBack`, and `viewers.veraHere`):
       preserves positive `t` (or `1` when unset) and never marks `"viewers"` dirty,
       while intentional edits (`saveEdit`) mark dirty and advance `t`.
    2. Viewer merge both WITH `base` (`syncMerge.viewerFields` using `b.get(id) || {}`)
       and WITHOUT `base` (`syncMerge.viewers` fallback, which decides the unbased
       incident case).
    3. `SYNC_BASED` title-list merge (`kidsAllow`, `hidden:*`) distinguishing:
       - `behind` echo of a locally pending unbased edit (`b = 0`, `localPending = true`):
         merges against `[]`, re-queues via `keep()`, records `base`, and succeeds on retry.
       - Plain receive without `base` (`localPending = false`): adopts a newer server
         removal or `null` deletion instead of resurrecting removed titles.
       - Receive of `null` deletion with `base`: adopts `null` without turning it into `[]`.
    4. Sync Worker per-key admission guard (`vera/sync/worker.js`):
       - No whole-batch 426; non-conflicting keys in the same batch always commit.
       - `requireBase` keys (`viewers`, `veraMoods:*`): reject missing `e.b` as `.behind`
         when a row exists (safe for REV 106–150 which recover via `keep()`, and blocks
         pre-REV-106 overwrites of `viewers`).
       - `basedCompat` keys (`kidsAllow`, `hidden:*`): REV 151+ always sends `b = 0` when
         lacking `base` (getting `.behind` + clean recovery), while un-updated REV 106–150
         clients omitting `e.b` keep LWW compatibility instead of dropping edits or getting 426.
       - Exact equivalence between the JS pre-check and the SQLite atomic CAS guard.

  Check with:
    lean vera/proofs/ViewerSyncSpec.lean
-/

namespace Vera.ViewerSync

/-! ## 1. Mirror-only viewer saves (`viewers.save(v, { mirror: true })`) -/

/-- Viewer record modeling Vera-owned fields (`avatarImage`, `accent`, `kids`)
    alongside Stremio-owned metadata (`stremioAvatar`). `none` = key absent. -/
structure ViewerRecord where
  avatarImage   : Option Nat
  accent        : Option Nat
  kids          : Option Nat
  stremioAvatar : Option Nat
  deriving DecidableEq, Repr

def emptyViewer : ViewerRecord :=
  { avatarImage := none, accent := none, kids := none, stremioAvatar := none }

/-- Local `store.data.viewers` entry + dirty flag in `cloudSync.dirty`. -/
structure LocalStore where
  t     : Nat
  v     : ViewerRecord
  dirty : Bool
  base  : Option (Nat × ViewerRecord)
  deriving DecidableEq, Repr

/-- Models `viewers.save(v, { mirror: true })`:
    `store.put("viewers", had && Number(had.t) > 0 ? { ...had, v } : { ...(had || {}), t: 1, v })`. -/
def saveMirrored (s : LocalStore) (nextV : ViewerRecord) : LocalStore :=
  { s with
    t := if s.t > 0 then s.t else 1
    v := nextV }

/-- Models `viewers.save(v)` (non-mirror user edit): advances `t` strictly past `s.t`
    and at least `now`, preserves `base`, and marks `"viewers"` dirty. -/
def saveEdit (s : LocalStore) (nextV : ViewerRecord) (now : Nat) : LocalStore :=
  { s with
    t := max now (s.t + 1)
    v := nextV
    dirty := true }

/-- Models `veraStremio.reconcile` updating Stremio-owned metadata on an existing viewer. -/
def reconcileExisting (s : LocalStore) (newStremioAvatar : Option Nat) : LocalStore :=
  saveMirrored s { s.v with stremioAvatar := newStremioAvatar }

/-- Models `const newer = !mine || e.t > mine.t`. -/
def theirsNewer (mineT serverT : Nat) : Bool :=
  decide (serverT > mineT)

theorem reconcile_clean_stays_clean (s : LocalStore) (av : Option Nat)
    (hClean : s.dirty = false) :
    (reconcileExisting s av).dirty = false := by
  simpa [reconcileExisting, saveMirrored] using hClean

theorem reconcile_preserves_positive_t (s : LocalStore) (av : Option Nat)
    (hPos : s.t > 0) :
    (reconcileExisting s av).t = s.t := by
  simp [reconcileExisting, saveMirrored, hPos]

theorem reconcile_fresh_uses_t_one (s : LocalStore) (av : Option Nat)
    (hZero : s.t = 0) :
    (reconcileExisting s av).t = 1 := by
  simp [reconcileExisting, saveMirrored, hZero]

theorem reconcile_preserves_base (s : LocalStore) (av : Option Nat) :
    (reconcileExisting s av).base = s.base := rfl

theorem reconcile_preserves_pending_edit (s : LocalStore) (av : Option Nat)
    (hDirty : s.dirty = true) (hPos : s.t > 0) :
    (reconcileExisting s av).dirty = true ∧ (reconcileExisting s av).t = s.t :=
  ⟨by simpa [reconcileExisting, saveMirrored] using hDirty,
   reconcile_preserves_positive_t s av hPos⟩

theorem reconcile_stale_still_loses_to_newer_server (s : LocalStore) (av : Option Nat)
    (serverT : Nat) (hServer : serverT > 1) (hStale : s.t < serverT) :
    theirsNewer (reconcileExisting s av).t serverT = true := by
  unfold theirsNewer reconcileExisting saveMirrored
  simp only [decide_eq_true_eq]
  split
  · exact hStale
  · exact hServer

theorem saveEdit_marks_dirty_and_advances_t (s : LocalStore) (v : ViewerRecord) (now : Nat) :
    (saveEdit s v now).dirty = true ∧
    (saveEdit s v now).t ≥ now ∧
    (saveEdit s v now).t > s.t ∧
    (saveEdit s v now).base = s.base := by
  refine ⟨rfl, Nat.le_max_left _ _, ?_, rfl⟩
  exact Nat.lt_of_lt_of_le (Nat.lt_succ_self s.t) (Nat.le_max_right _ _)

theorem edit_followed_by_reconcile_still_dirty (s : LocalStore) (v : ViewerRecord)
    (av : Option Nat) (now : Nat) :
    let afterEdit := saveEdit s v now
    let afterRec  := reconcileExisting afterEdit av
    afterRec.dirty = true ∧ afterRec.t = afterEdit.t ∧ afterRec.t > s.t := by
  have hEdit := saveEdit_marks_dirty_and_advances_t s v now
  have hPos : (saveEdit s v now).t > 0 := by omega
  have hPres := reconcile_preserves_pending_edit (saveEdit s v now) av hEdit.1 hPos
  exact ⟨hPres.1, hPres.2, by omega⟩

/-! ## 2. Viewer merge: with `base` (`viewerFields`) and without `base` (`syncMerge.viewers`) -/

/-- Models `syncMerge.three(base, mine, theirs, theirsNewer)`. -/
def three {α : Type} [DecidableEq α] (base mine theirs : α) (tNewer : Bool) : α :=
  if mine = base then theirs
  else if theirs = base then mine
  else if tNewer then theirs
  else mine

/-- Models `syncMerge.viewerFields` for a single viewer id present on both sides,
    with `const was = b.get(x.id) || {}`. -/
def mergeViewerFields (baseOpt : Option ViewerRecord) (mine theirs : ViewerRecord)
    (tNewer : Bool) : ViewerRecord :=
  let was := baseOpt.getD emptyViewer
  { avatarImage   := three was.avatarImage   mine.avatarImage   theirs.avatarImage   tNewer
    accent        := three was.accent        mine.accent        theirs.accent        tNewer
    kids          := three was.kids          mine.kids          theirs.kids          tNewer
    stremioAvatar := three was.stremioAvatar mine.stremioAvatar theirs.stremioAvatar tNewer }

/-- Models `syncMerge.viewers` for a single matching viewer id when `base` is absent:
    keeps the `newer` side's record and fills any absent `VERA_LOOK` (`avatarImage`,
    `accent`) from the `older` side (`kids` is not backfilled when `base` is absent). -/
def mergeViewerNoBase (mine theirs : ViewerRecord) (tNewer : Bool) : ViewerRecord :=
  let newerRec := if tNewer then theirs else mine
  let olderRec := if tNewer then mine else theirs
  { avatarImage   := newerRec.avatarImage.orElse (fun _ => olderRec.avatarImage)
    accent        := newerRec.accent.orElse (fun _ => olderRec.accent)
    kids          := newerRec.kids
    stremioAvatar := newerRec.stremioAvatar }

/-- Single-viewer merge matching `cloudSync.merge`: uses `mergeViewerFields`
    when `base` is present, and `mergeViewerNoBase` when `base` is absent. -/
def mergeViewer (baseOpt : Option (Nat × ViewerRecord)) (mine theirs : ViewerRecord)
    (tNewer : Bool) : ViewerRecord :=
  match baseOpt with
  | some (_, baseRec) => mergeViewerFields (some baseRec) mine theirs tNewer
  | none              => mergeViewerNoBase mine theirs tNewer

theorem new_reconciled_viewer_keeps_server_fields
    (stremioAvLocal : Option Nat) (server : ViewerRecord) (tNewer : Bool) :
    let bareLocal : ViewerRecord :=
      { avatarImage := none, accent := none, kids := none, stremioAvatar := stremioAvLocal }
    let merged := mergeViewerFields none bareLocal server tNewer
    merged.avatarImage = server.avatarImage ∧
    merged.accent = server.accent ∧
    merged.kids = server.kids := by
  simp [mergeViewerFields, emptyViewer, three]

theorem concurrent_disjoint_edits_survive
    (base : ViewerRecord) (newImg newAccent newKids : Option Nat) (tNewer : Bool) :
    let mine   := { base with avatarImage := newImg }
    let theirs := { base with accent := newAccent, kids := newKids }
    let merged := mergeViewerFields (some base) mine theirs tNewer
    merged.avatarImage = newImg ∧ merged.accent = newAccent ∧ merged.kids = newKids := by
  dsimp only [mergeViewerFields, three]
  refine ⟨?_, ?_, ?_⟩
  · by_cases h : newImg = base.avatarImage <;> simp [h]
  · by_cases h : newAccent = base.accent <;> simp [h]
  · by_cases h : newKids = base.kids <;> simp [h]

theorem intentional_kids_delete_from_base_survives
    (base : ViewerRecord) (age : Nat) (hBase : base.kids = some age) (tNewer : Bool) :
    (mergeViewerFields (some base) { base with kids := none } base tNewer).kids = none := by
  simp [mergeViewerFields, three, hBase]

theorem stale_reconcile_without_base_adopts_server
    (stale : LocalStore) (av : Option Nat) (serverT : Nat) (serverRec : ViewerRecord)
    (hNoBase : stale.base = none)
    (hServer : serverT > 1)
    (hStale  : stale.t < serverT)
    (hImg    : serverRec.avatarImage.isSome = true)
    (hAcc    : serverRec.accent.isSome = true) :
    let after := reconcileExisting stale av
    let tNewer := theirsNewer after.t serverT
    let merged := mergeViewer after.base after.v serverRec tNewer
    merged.avatarImage = serverRec.avatarImage ∧
    merged.accent = serverRec.accent ∧
    merged.kids = serverRec.kids := by
  have hNewer : theirsNewer (reconcileExisting stale av).t serverT = true :=
    reconcile_stale_still_loses_to_newer_server stale av serverT hServer hStale
  have hBaseNone : (reconcileExisting stale av).base = none := by
    simpa [reconcile_preserves_base] using hNoBase
  cases hI : serverRec.avatarImage with
  | none => simp [hI] at hImg
  | some img =>
    cases hA : serverRec.accent with
    | none => simp [hA] at hAcc
    | some acc =>
      simp [mergeViewer, hBaseNone, hNewer, mergeViewerNoBase, Option.orElse, hI, hA]

theorem stale_reconcile_with_base_adopts_server
    (stale : LocalStore) (av : Option Nat) (baseT serverT : Nat) (baseRec serverRec : ViewerRecord)
    (hBase : stale.base = some (baseT, baseRec))
    (hImgMatch  : stale.v.avatarImage = baseRec.avatarImage)
    (hAccMatch  : stale.v.accent = baseRec.accent)
    (hKidsMatch : stale.v.kids = baseRec.kids) :
    let after := reconcileExisting stale av
    let tNewer := theirsNewer after.t serverT
    let merged := mergeViewer after.base after.v serverRec tNewer
    merged.avatarImage = serverRec.avatarImage ∧
    merged.accent = serverRec.accent ∧
    merged.kids = serverRec.kids := by
  simp [mergeViewer, reconcileExisting, saveMirrored, hBase, mergeViewerFields,
        three, hImgMatch, hAccMatch, hKidsMatch]

/-! ## 3. Sync Worker per-key admission guard (`vera/sync/worker.js`) -/

inductive SyncKeyKind where
  | requireBase -- viewers, veraMoods:* (Worker rejects missing e.b as behind)
  | basedCompat -- kidsAllow, hidden:* (REV 151+ sends b=0; REV 106-150 omitting b stays LWW)
  | lww         -- libraryOwners, homeLayout:*, cwDismissed:*, etc.
  deriving DecidableEq, Repr

structure ClientWrite where
  kind : SyncKeyKind
  t    : Nat
  b    : Option Nat
  deriving DecidableEq, Repr

inductive WorkerOutcome where
  | accept    -- write proceeds to D1
  | behind    -- per-key skip (HTTP 200); stored row echoed back for client merge
  | staleSkip -- per-key skip (HTTP 200); older/equal timestamp ignored
  deriving DecidableEq, Repr

/-- Models `vera/sync/worker.js`:
      if (old && (e.b !== undefined ? old.t > e.b : REQUIRE_BASE.test(e.k))) { behind.add(e.k); continue; }
      if (old && old.t >= e.t) continue;
    Always per-key (never fails other keys in the same batch). -/
def workerDecision (old : Option Nat) (w : ClientWrite) : WorkerOutcome :=
  match old with
  | none => .accept
  | some oldT =>
    match w.b with
    | some bt =>
      if oldT > bt then .behind
      else if oldT >= w.t then .staleSkip
      else .accept
    | none =>
      if w.kind = .requireBase then .behind
      else if oldT >= w.t then .staleSkip
      else .accept

/-- Models the SQL `WHERE NOT EXISTS (... AND (t >= ? OR t > ?))` race-guard binding
    `e.b ?? (REQUIRE_BASE.test(e.k) ? -1 : e.t)`. -/
def effectiveBaseBound (w : ClientWrite) : Int :=
  match w.b with
  | some bt => Int.ofNat bt
  | none    => if w.kind = .requireBase then -1 else Int.ofNat w.t

def sqlAllowsWrite (existingT : Option Nat) (w : ClientWrite) : Bool :=
  match existingT with
  | none => true
  | some oldT =>
    let blocked := (oldT ≥ w.t) ∨ (Int.ofNat oldT > effectiveBaseBound w)
    !decide blocked

theorem unbased_write_to_requireBase_is_behind (oldT clientT : Nat) :
    workerDecision (some oldT) { kind := .requireBase, t := clientT, b := none } = .behind := by
  simp [workerDecision]

theorem unbased_newer_write_to_basedCompat_keeps_rev150_compat
    (oldT clientT : Nat) (hNewer : clientT > oldT) :
    workerDecision (some oldT) { kind := .basedCompat, t := clientT, b := none } = .accept := by
  have hNotGe : ¬(oldT ≥ clientT) := Nat.not_le_of_gt hNewer
  simp [workerDecision, hNotGe]

theorem rev151_b_zero_on_any_based_key_is_behind
    (oldT clientT : Nat) (kind : SyncKeyKind) (hPos : oldT > 0) :
    workerDecision (some oldT) { kind := kind, t := clientT, b := some 0 } = .behind := by
  simp [workerDecision, hPos]

theorem stale_base_always_behind
    (oldT clientT bt : Nat) (kind : SyncKeyKind) (hBehind : oldT > bt) :
    workerDecision (some oldT) { kind := kind, t := clientT, b := some bt } = .behind := by
  simp [workerDecision, hBehind]

theorem initial_write_accepted (w : ClientWrite) :
    workerDecision none w = .accept := by
  simp [workerDecision]

theorem fresh_merged_write_accepted (oldT clientT : Nat) (kind : SyncKeyKind)
    (hNewer : clientT > oldT) :
    workerDecision (some oldT) { kind := kind, t := clientT, b := some oldT } = .accept := by
  have hNotGt : ¬(oldT > oldT) := Nat.lt_irrefl oldT
  have hNotGe : ¬(oldT ≥ clientT) := Nat.not_le_of_gt hNewer
  simp [workerDecision, hNotGt, hNotGe]

theorem sql_race_guard_blocks_unbased_requireBase_write (oldT clientT : Nat) :
    sqlAllowsWrite (some oldT) { kind := .requireBase, t := clientT, b := none } = false := by
  unfold sqlAllowsWrite effectiveBaseBound
  have hGt : (-1 : Int) < (oldT : Int) := by omega
  simp [hGt]

/-- Exact equivalence between the Worker JS pre-check (`workerDecision = .accept`)
    and the SQLite atomic CAS guard (`sqlAllowsWrite = true`). -/
theorem worker_and_sql_guard_agree (old : Option Nat) (w : ClientWrite) :
    (workerDecision old w = .accept) ↔ (sqlAllowsWrite old w = true) := by
  cases old with
  | none =>
    simp [workerDecision, sqlAllowsWrite]
  | some oldT =>
    cases hb : w.b with
    | none =>
      cases hk : w.kind with
      | requireBase =>
        have hNotLe : ¬((oldT : Int) ≤ -1) := by omega
        simp [workerDecision, sqlAllowsWrite, effectiveBaseBound, hb, hk, hNotLe]
      | basedCompat =>
        simp only [workerDecision, sqlAllowsWrite, effectiveBaseBound, hb, hk]
        by_cases h : oldT ≥ w.t
        · simp [h]
        · have hLt : oldT < w.t := Nat.lt_of_not_le h
          have hInt : ¬((oldT : Int) > (w.t : Int)) := by omega
          simp [h, hInt]
      | lww =>
        simp only [workerDecision, sqlAllowsWrite, effectiveBaseBound, hb, hk]
        by_cases h : oldT ≥ w.t
        · simp [h]
        · have hLt : oldT < w.t := Nat.lt_of_not_le h
          have hInt : ¬((oldT : Int) > (w.t : Int)) := by omega
          simp [h, hInt]
    | some bt =>
      simp only [workerDecision, sqlAllowsWrite, effectiveBaseBound, hb]
      by_cases h1 : oldT > bt
      · have hInt : (oldT : Int) > (bt : Int) := by omega
        simp [h1, hInt]
      · have hInt : ¬((oldT : Int) > (bt : Int)) := by omega
        by_cases h2 : oldT ≥ w.t
        · simp [h1, h2, hInt]
        · simp [h1, h2, hInt]

/-! ## 4. Title-list merge (`kidsAllow` / `hidden:*`): H1, H1′, M1 alias, M2 rekey & P4/P5 null -/

/-- Value of a title-list key projected onto a single title id `x`:
    `none` = `null` (cleared/deleted viewer key), `some b` = array with `x ∈ arr ↔ b`. -/
abbrev TitleVal := Option Bool

structure TitleKeyState where
  t     : Nat
  val   : TitleVal
  dirty : Bool
  base  : Option (Nat × TitleVal)
  deriving DecidableEq, Repr

/-- Outgoing `b` sent by REV 151+ for `kidsAllow` / `hidden:*` (`basedCompat`). -/
def outgoingTitleWrite (s : TitleKeyState) : ClientWrite :=
  { kind := .basedCompat
    t := s.t
    b := some (match s.base with | some (bt, _) => bt | none => 0) }

/-- Models `cloudSync.rekey` moving `hidden:vb` onto `hidden:va`: drops `vb`'s `base`
    (which belongs to the old key, not the target), preserves `va`'s own `base` when
    unioning or keeping `va`, advances `t` strictly past `dst.t` and `src.t` when the
    union changes `va`'s value (so the Worker accepts the upload instead of skipping
    `old.t >= e.t`), and marks the target dirty. -/
def rekeyTitle (src : TitleKeyState) (targetOpt : Option TitleKeyState) (now : Nat) :
    TitleKeyState :=
  match targetOpt with
  | none =>
    { t := src.t, val := src.val, dirty := true, base := none }
  | some dst =>
    match dst.val, src.val with
    | some dHas, some sHas =>
      let merged := dHas || sHas
      let nextT := if merged != dHas then max now (max (dst.t + 1) (src.t + 1)) else max dst.t src.t
      { t := nextT, val := some merged, dirty := true, base := dst.base }
    | _, _ =>
      if dst.t < src.t then { t := src.t, val := src.val, dirty := true, base := none }
      else { dst with dirty := true }

/-- Models `cloudSync.keep` for title lists, preserving `s.t` on early no-op (`same && !ours`). -/
def applyKeep (s : TitleKeyState) (serverT : Nat) (serverVal merged : TitleVal)
    (forceDirty : Bool) (now : Nat) : Nat × TitleVal × Bool :=
  let ours := forceDirty || (merged != serverVal)
  let same := merged == s.val
  if same && !ours then (s.t, s.val, false)
  else
    let nextT := if ours then max now (max (serverT + 1) (s.t + 1)) else serverT
    (nextT, merged, ours)

/-- Models the post-loop base update in `cloudSync.merge`:
    `if (!(d.base && d.base.t >= e.t)) base = { t: e.t, v: e.v }` (only when `!isAliased`,
    matching `store.data[e.k]` on line 16189). -/
def updateBase (curBase : Option (Nat × TitleVal)) (serverT : Nat) (serverVal : TitleVal)
    (isAliased : Bool) : Option (Nat × TitleVal) :=
  if isAliased then curBase
  else
    match curBase with
    | some (bt, _) => if bt ≥ serverT then curBase else some (serverT, serverVal)
    | none         => some (serverT, serverVal)

/-- Models `cloudSync.merge` + `keep()` + base update on `kidsAllow` / `hidden:*`
    1:1 with `dxbi.plugin.js` (`isAliased` models `key !== e.k`, `wasSent` models `sent.has(key)`):
    - Branch 1: `!isAliased` and array `base.v`, array `before`, array `e.v` -> 3-way `titles(base.v, ...)`.
    - Branch 2: array `before`, array `e.v`, and (`isAliased || dirty || wasSent`) -> `titles([], ...)`.
      (Covers both `base = none` and `base.v = null`!)
    - Plain branch: `newer` adopts `serverVal` (preserving removals and `null` deletions);
      otherwise re-queues if `wasSent && before != serverVal`. -/
def mergeTitleIncoming (s : TitleKeyState) (serverT : Nat) (serverVal : TitleVal)
    (wasSent isAliased : Bool) (now : Nat) : TitleKeyState :=
  let tNewer := theirsNewer s.t serverT
  let effBase := if isAliased then none else s.base
  let nextBase := updateBase s.base serverT serverVal isAliased
  match effBase, s.val, serverVal with
  | some (_, some bHas), some mHas, some tHas =>
    let merged := some (three bHas mHas tHas tNewer)
    let (nextT, nextVal, nextDirty) := applyKeep s serverT serverVal merged isAliased now
    { t := nextT, val := nextVal, dirty := nextDirty, base := nextBase }
  | _, some mHas, some tHas =>
    if isAliased || s.dirty || wasSent then
      let merged := some (three false mHas tHas tNewer)
      let (nextT, nextVal, nextDirty) := applyKeep s serverT serverVal merged isAliased now
      { t := nextT, val := nextVal, dirty := nextDirty, base := nextBase }
    else
      if tNewer then { t := serverT, val := some tHas, dirty := false, base := nextBase }
      else { s with base := nextBase }
  | _, _, _ =>
    if tNewer then { t := serverT, val := serverVal, dirty := isAliased, base := nextBase }
    else
      let requeue := wasSent && (s.val != serverVal)
      { s with dirty := s.dirty || requeue, base := nextBase }

/-- H1 recovery: REV 151+ client with NO `base` that edited `kidsAllow`/`hidden:*`
    (added `x`, sent with `b = 0`) gets `.behind`, merges echo against `[]`, re-queues,
    records `base = some (serverT, some false)`, and its next send with `b = serverT` gets `.accept`. -/
theorem titles_without_base_recovers_via_behind
    (s : TitleKeyState) (serverT now : Nat)
    (hNoBase : s.base = none)
    (hVal    : s.val = some true)
    (hServer : serverT > 0) :
    workerDecision (some serverT) (outgoingTitleWrite s) = .behind ∧
    let after := mergeTitleIncoming s serverT (some false) true false now
    after.val = some true ∧
    after.dirty = true ∧
    workerDecision (some serverT) (outgoingTitleWrite after) = .accept := by
  have h1 : workerDecision (some serverT) (outgoingTitleWrite s) = .behind := by
    simp [outgoingTitleWrite, hNoBase, workerDecision, hServer]
  refine ⟨h1, ?_, ?_, ?_⟩
  · simp [mergeTitleIncoming, applyKeep, updateBase, hNoBase, hVal, three]
  · simp [mergeTitleIncoming, applyKeep, updateBase, hNoBase, hVal, three]
  · dsimp only [mergeTitleIncoming, outgoingTitleWrite, applyKeep, updateBase]
    simp only [hNoBase, hVal, Bool.false_eq_true, ↓reduceIte, Bool.or_true, three, Bool.true_eq_false]
    have hGt : max now (max (serverT + 1) (s.t + 1)) > serverT := by omega
    exact fresh_merged_write_accepted serverT (max now (max (serverT + 1) (s.t + 1))) .basedCompat hGt

/-- Probe E3: when `base.v` is `null` (`some (bt, none)`) and local has a pending edit,
    Branch 2 still runs and unions both sides' additions instead of dropping local edits. -/
theorem titles_with_null_base_and_pending_edit_unions
    (s : TitleKeyState) (bt serverT now : Nat)
    (hNullBase : s.base = some (bt, none))
    (hVal      : s.val = some true) :
    let after := mergeTitleIncoming s serverT (some false) true false now
    after.val = some true ∧ after.dirty = true := by
  simp [mergeTitleIncoming, applyKeep, hNullBase, hVal, three]

/-- H1′ / Probe P3: plain receive (no local edit, `dirty = false`, `wasSent = false`,
    not aliased) on a device with NO `base` adopts a newer server removal (`some false`). -/
theorem titles_without_base_plain_receive_adopts_removal
    (s : TitleKeyState) (serverT now : Nat)
    (hNoBase : s.base = none)
    (hClean  : s.dirty = false)
    (hVal    : s.val = some true)
    (hNewer  : serverT > s.t) :
    let after := mergeTitleIncoming s serverT (some false) false false now
    after.val = some false ∧ after.dirty = false := by
  have hTNewer : theirsNewer s.t serverT = true := by
    simp [theirsNewer, hNewer]
  simp [mergeTitleIncoming, hNoBase, hClean, hVal, hTNewer]

/-- Probe P5: plain receive with NO `base` adopts a newer server `null` deletion (`none`). -/
theorem titles_without_base_plain_receive_adopts_null
    (s : TitleKeyState) (serverT now : Nat)
    (hNoBase : s.base = none)
    (hVal    : s.val = some true)
    (hNewer  : serverT > s.t) :
    let after := mergeTitleIncoming s serverT none false false now
    after.val = none ∧ after.dirty = false := by
  have hTNewer : theirsNewer s.t serverT = true := by
    simp [theirsNewer, hNewer]
  simp [mergeTitleIncoming, hNoBase, hVal, hTNewer]

/-- Probe P4: receiving a newer server `null` deletion (`none`) even WITH a `base` adopts `none`
    cleanly without converting it to `[]` or re-queuing an upload. -/
theorem titles_with_base_adopts_null_without_requeue
    (s : TitleKeyState) (baseT serverT now : Nat) (bHas : Bool)
    (hBase  : s.base = some (baseT, some bHas))
    (hVal   : s.val = some true)
    (hNewer : serverT > s.t) :
    let after := mergeTitleIncoming s serverT none false false now
    after.val = none ∧ after.dirty = false := by
  have hTNewer : theirsNewer s.t serverT = true := by
    simp [theirsNewer, hNewer]
  simp [mergeTitleIncoming, hBase, hVal, hTNewer]

/-- M1: aliased incoming key (`key !== e.k`, e.g. `hidden:vb` mapped to `hidden:va`)
    ALWAYS unions local titles with incoming titles and marks dirty, even when the local
    key was neither dirty nor sent. -/
theorem aliased_incoming_preserves_local_title
    (s : TitleKeyState) (serverT now : Nat)
    (hVal : s.val = some true) :
    let after := mergeTitleIncoming s serverT (some false) false true now
    after.val = some true ∧ after.dirty = true := by
  simp [mergeTitleIncoming, applyKeep, hVal, three]

/-- M2: `rekeyTitle` drops `vb`'s old `base` and marks `va` dirty, so a subsequent incoming
    `hidden:va` (which lacks `q`) unions instead of treating `q` as deleted from `vb`'s base. -/
theorem rekey_drops_old_base_and_preserves_local_title
    (src : TitleKeyState) (serverT now : Nat)
    (hSrcVal : src.val = some true) :
    let moved := rekeyTitle src none now
    let after := mergeTitleIncoming moved serverT (some false) false false now
    moved.base = none ∧ after.val = some true ∧ after.dirty = true := by
  simp [rekeyTitle, mergeTitleIncoming, applyKeep, hSrcVal, three]

/-- M1″ (Probe R1): when `rekeyTitle` unions `hidden:vb` into an existing `hidden:va`
    that has its own `base`, preserving `va`'s `base` ensures both:
    1. A title `y` that was in `va`'s `base` and unhidden on the server stays removed.
    2. A title `z` from `vb` (absent from `va`'s `base` and server) is preserved and queued. -/
theorem rekey_union_keeps_target_base_for_removal_and_addition
    (dstY srcY dstZ srcZ : TitleKeyState) (bt serverT now : Nat)
    (hDstYBase : dstY.base = some (bt, some true))
    (hDstYVal  : dstY.val  = some true)
    (hSrcYVal  : srcY.val  = some false)
    (hDstZBase : dstZ.base = some (bt, some false))
    (hDstZVal  : dstZ.val  = some false)
    (hSrcZVal  : srcZ.val  = some true) :
    let uY := rekeyTitle srcY (some dstY) now
    let uZ := rekeyTitle srcZ (some dstZ) now
    (mergeTitleIncoming uY serverT (some false) false false now).val = some false ∧
    (mergeTitleIncoming uZ serverT (some false) false false now).val = some true ∧
    (mergeTitleIncoming uZ serverT (some false) false false now).dirty = true := by
  simp [rekeyTitle, mergeTitleIncoming, applyKeep, hDstYBase, hDstYVal, hSrcYVal,
        hDstZBase, hDstZVal, hSrcZVal, three]

/-- M1‴ (Probes R5/R5b): when `rekeyTitle` unions a title `z` from `vb` into an in-sync
    `va` (`dst.t = serverT`, `dst.base = some (serverT, some false)`), even if `src.t ≤ serverT`
    and no incoming `hidden:va` arrives in the same batch, `nextT > serverT` so the Worker
    accepts the upload instead of silently skipping `old.t >= e.t`. -/
theorem rekey_union_changed_accepted_by_worker
    (dst src : TitleKeyState) (serverT now : Nat)
    (hDstT    : dst.t = serverT)
    (hDstBase : dst.base = some (serverT, some false))
    (hDstVal  : dst.val = some false)
    (hSrcVal  : src.val = some true) :
    let u := rekeyTitle src (some dst) now
    u.val = some true ∧
    u.dirty = true ∧
    u.t > serverT ∧
    workerDecision (some serverT) (outgoingTitleWrite u) = .accept := by
  have hGt : max now (max (serverT + 1) (src.t + 1)) > serverT := by omega
  refine ⟨?_, ?_, ?_, ?_⟩
  · simp [rekeyTitle, hDstVal, hSrcVal]
  · simp [rekeyTitle, hDstVal, hSrcVal]
  · simpa [rekeyTitle, hDstT, hDstVal, hSrcVal] using hGt
  · dsimp only [rekeyTitle, outgoingTitleWrite]
    simp only [hDstT, hDstBase, hDstVal, hSrcVal, Bool.false_or, Bool.true_bne, Bool.not_false, ↓reduceIte]
    exact fresh_merged_write_accepted serverT (max now (max (serverT + 1) (src.t + 1))) .basedCompat hGt

/-- L1 (documented tradeoff): an unbased local edit (`base = none`, `wasSent = true`)
    that omits a title already present on the server (`serverVal = some true`) unions
    against `[]` and keeps the server's title until `base` is established. -/
theorem unbased_local_removal_keeps_server_title_until_base
    (s : TitleKeyState) (serverT now : Nat)
    (hNoBase : s.base = none)
    (hLocalAbsent : s.val = some false) :
    (mergeTitleIncoming s serverT (some true) true false now).val = some true := by
  simp [mergeTitleIncoming, applyKeep, hNoBase, hLocalAbsent, three]

end Vera.ViewerSync
