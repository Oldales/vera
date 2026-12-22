/-
  Vera Sync Endpoint Migration, Resolution & Vault Gating Specification (Lean 4).
  Mirrors the client-side sync endpoint resolution, endpoint-change migration,
  and vault-gated credential upload invariants in:
    - `vera/sync/cloud-sync.js`
    - `vera/sync/session.js`
    - `vera/sync/vault.mjs`
    - `vera/sync/share.js`

  Invariants proved:
  1. Two-layer `SYNC_ENDPOINT` resolution keeps `"default"`, `"disabled"`, and
     `"custom"` distinct, and preserves a persisted private endpoint across a
     build-default flip (`vera-sync` -> `vera-sync-public`).
  2. Switching the active endpoint (or reconciling a mismatch against the last
     synced endpoint) bumps the session epoch, resets `since` to 0, strips all
     stale remote `e.b` base revisions, marks every existing local synced key
     dirty, and clears cached Share state tied to the old server.
  3. Any in-flight reply from the prior endpoint/epoch is rejected after a
     switch.
  4. Legacy already-synced devices (`lastSyncedEndpoint = none`, `since > 0`)
     keep their cursor when binding their persisted endpoint for the first time.
  5. Without a vault recovery key, outbound `settings` omit `CREDENTIAL_KEYS`
     while preserving ordinary settings; enabling vault encryption immediately
     marks `settings` dirty and emits encrypted credential envelopes.
  6. The watch diary (`vera/stats/`, `/diary`) moves with the settings sync: a switch resets its cursor and salt,
     nothing goes up under the old server's keys, late answers are dropped, and once the new server has given its salt
     every clean row that still has its raw id is sent again. A changed salt on the same server (the account was
     pruned) ends in the same place; the same salt changes nothing. `statsHidden:` keys switch like `hidden:`.
-/

namespace Vera.SyncEndpoint

-- ---------------------------------------------------------------------------
-- 1. Two-layer SYNC_ENDPOINT resolution
-- ---------------------------------------------------------------------------

/-- Local-only user preference for the sync server endpoint. -/
inductive EndpointPref where
  | useDefault               -- "" (follow build-time default)
  | disabled                 -- explicit "off" sentinel
  | custom (url : String)    -- validated normalized https://.../sync URL
  deriving DecidableEq, Repr

/-- Resolve the active sync endpoint from the enable toggle, local preference,
    and build-time default URL (`__VERA_SYNC_ENDPOINT__`). -/
def resolveEndpoint (syncEnabled : Bool) (pref : EndpointPref) (buildDefault : Option String) : Option String :=
  if !syncEnabled then none
  else
    match pref with
    | .disabled => none
    | .useDefault => buildDefault
    | .custom url => some url

theorem resolve_disabled_toggle (pref : EndpointPref) (d : Option String) :
    resolveEndpoint false pref d = none := rfl

theorem resolve_disabled_pref (syncEnabled : Bool) (d : Option String) :
    resolveEndpoint syncEnabled .disabled d = none := by
  cases syncEnabled <;> rfl

theorem resolve_default_uses_build_default (d : Option String) :
    resolveEndpoint true .useDefault d = d := rfl

theorem resolve_custom_overrides_default (u : String) (d₁ d₂ : Option String) :
    resolveEndpoint true (.custom u) d₁ = some u ∧
    resolveEndpoint true (.custom u) d₂ = some u :=
  ⟨rfl, rfl⟩

theorem default_distinct_from_disabled (u : String) :
    resolveEndpoint true .useDefault (some u) ≠ resolveEndpoint true .disabled (some u) := by
  simp [resolveEndpoint]

-- ---------------------------------------------------------------------------
-- 2. Endpoint-aware migration & in-flight reply isolation
-- ---------------------------------------------------------------------------

structure LocalEntry where
  key : String
  hasValue : Bool
  baseRev : Option Nat       -- remote `e.b` base revision snapshot
  dirty : Bool
  deriving DecidableEq, Repr

structure SyncState where
  epoch : Nat
  activeEndpoint : Option String
  lastSyncedEndpoint : Option String
  since : Nat
  entries : List LocalEntry
  shareCacheNonEmpty : Bool
  deriving DecidableEq, Repr

def resetEntryForSwitch (e : LocalEntry) : LocalEntry :=
  { e with baseRev := none, dirty := if e.hasValue then true else e.dirty }

def applyEndpointMigration (st : SyncState) (nextEndpoint : Option String) : SyncState :=
  { epoch := st.epoch + 1
    activeEndpoint := nextEndpoint
    lastSyncedEndpoint := nextEndpoint
    since := 0
    entries := st.entries.map resetEntryForSwitch
    shareCacheNonEmpty := false }

/-- User or settings changes the active sync endpoint. -/
def setEndpoint (st : SyncState) (nextEndpoint : Option String) : SyncState :=
  if nextEndpoint == st.activeEndpoint then st
  else applyEndpointMigration st nextEndpoint

/-- Startup / pre-sync reconciliation between `activeEndpoint` and the
    persisted `lastSyncedEndpoint` for this account. -/
def reconcileEndpoint (st : SyncState) : SyncState :=
  match st.lastSyncedEndpoint with
  | none => { st with lastSyncedEndpoint := st.activeEndpoint }
  | some prev =>
      if some prev == st.activeEndpoint then st
      else applyEndpointMigration st st.activeEndpoint

/-- Guard applied before accepting an in-flight `/sync` or `/share` reply. -/
def acceptReply (st : SyncState) (reqEpoch : Nat) (reqEndpoint : String) : Bool :=
  reqEpoch == st.epoch && st.activeEndpoint == some reqEndpoint

theorem switch_same_endpoint_idempotent (st : SyncState) :
    setEndpoint st st.activeEndpoint = st := by
  simp [setEndpoint]

theorem switch_bumps_epoch (st : SyncState) (next : Option String)
    (h : next ≠ st.activeEndpoint) :
    (setEndpoint st next).epoch = st.epoch + 1 ∧ st.epoch < (setEndpoint st next).epoch := by
  have hbeq : (next == st.activeEndpoint) = false := beq_false_of_ne h
  simp [setEndpoint, hbeq, applyEndpointMigration]

theorem switch_resets_since (st : SyncState) (next : Option String)
    (h : next ≠ st.activeEndpoint) :
    (setEndpoint st next).since = 0 := by
  have hbeq : (next == st.activeEndpoint) = false := beq_false_of_ne h
  simp [setEndpoint, hbeq, applyEndpointMigration]

theorem switch_drops_all_bases (st : SyncState) (next : Option String)
    (h : next ≠ st.activeEndpoint) :
    ∀ e ∈ (setEndpoint st next).entries, e.baseRev = none := by
  have hbeq : (next == st.activeEndpoint) = false := beq_false_of_ne h
  simp [setEndpoint, hbeq, applyEndpointMigration, resetEntryForSwitch]

theorem switch_marks_existing_keys_dirty (st : SyncState) (next : Option String)
    (h : next ≠ st.activeEndpoint) :
    ∀ e ∈ (setEndpoint st next).entries, e.hasValue = true → e.dirty = true := by
  have hbeq : (next == st.activeEndpoint) = false := beq_false_of_ne h
  intro e he hval
  simp [setEndpoint, hbeq, applyEndpointMigration, resetEntryForSwitch] at he
  rcases he with ⟨orig, _, rfl⟩
  simp at hval
  simp [hval]

theorem switch_clears_share_cache (st : SyncState) (next : Option String)
    (h : next ≠ st.activeEndpoint) :
    (setEndpoint st next).shareCacheNonEmpty = false := by
  have hbeq : (next == st.activeEndpoint) = false := beq_false_of_ne h
  simp [setEndpoint, hbeq, applyEndpointMigration]

theorem switch_rejects_inflight_reply (st : SyncState) (next : Option String)
    (reqEndpoint : String) (h : next ≠ st.activeEndpoint) :
    acceptReply (setEndpoint st next) st.epoch reqEndpoint = false := by
  have hbeq : (next == st.activeEndpoint) = false := beq_false_of_ne h
  have hne : st.epoch ≠ st.epoch + 1 := Nat.ne_of_lt (Nat.lt_succ_self st.epoch)
  simp [acceptReply, setEndpoint, hbeq, applyEndpointMigration, beq_false_of_ne hne]

theorem reconcile_mismatch_migrates (st : SyncState) (prev : String)
    (hlast : st.lastSyncedEndpoint = some prev)
    (hdiff : some prev ≠ st.activeEndpoint) :
    let st' := reconcileEndpoint st
    st'.epoch = st.epoch + 1 ∧
    st'.since = 0 ∧
    st'.shareCacheNonEmpty = false ∧
    st'.lastSyncedEndpoint = st.activeEndpoint ∧
    (∀ e ∈ st'.entries, e.baseRev = none) ∧
    (∀ e ∈ st'.entries, e.hasValue = true → e.dirty = true) := by
  have hbeq : (some prev == st.activeEndpoint) = false := beq_false_of_ne hdiff
  simp only [reconcileEndpoint, hlast, hbeq, applyEndpointMigration]
  refine ⟨rfl, rfl, rfl, rfl, ?_, ?_⟩
  · intro e he
    simp [resetEntryForSwitch] at he
    rcases he with ⟨orig, _, rfl⟩
    rfl
  · intro e he hval
    simp [resetEntryForSwitch] at he
    rcases he with ⟨orig, _, rfl⟩
    simp at hval
    simp [hval]

theorem reconcile_legacy_pinned_preserves_since (st : SyncState)
    (hlast : st.lastSyncedEndpoint = none) :
    let st' := reconcileEndpoint st
    st'.since = st.since ∧
    st'.entries = st.entries ∧
    st'.epoch = st.epoch ∧
    st'.lastSyncedEndpoint = st.activeEndpoint := by
  simp [reconcileEndpoint, hlast]

-- ---------------------------------------------------------------------------
-- 3. Vault-gated CREDENTIAL_KEYS upload invariant
-- ---------------------------------------------------------------------------

structure SettingField where
  name : String
  isCredential : Bool
  encrypted : Bool
  deriving DecidableEq, Repr

structure VaultSyncState where
  vaultEnabled : Bool
  settingsDirty : Bool
  fields : List SettingField
  deriving DecidableEq, Repr

/-- Prepare outbound `settings` fields for `/sync`:
    - When vault is disabled, omit `CREDENTIAL_KEYS` so plaintext secrets never leave
      the device while ordinary settings still sync.
    - When vault is enabled, encrypt all credential fields. -/
def outboundSettings (vaultEnabled : Bool) (fields : List SettingField) : List SettingField :=
  if vaultEnabled then
    fields.map fun f => if f.isCredential then { f with encrypted := true } else f
  else
    fields.filter fun f => !f.isCredential

/-- Enabling vault immediately marks `settings` dirty so previously skipped API
    keys upload encrypted on the next sync. -/
def enableVault (vs : VaultSyncState) : VaultSyncState :=
  { vs with vaultEnabled := true, settingsDirty := true }

theorem no_vault_omits_credentials (fields : List SettingField) :
    ∀ f ∈ outboundSettings false fields, f.isCredential = false := by
  intro f hf
  simp [outboundSettings] at hf
  exact hf.2

theorem no_vault_preserves_ordinary (fields : List SettingField) (f : SettingField)
    (hmem : f ∈ fields) (hord : f.isCredential = false) :
    f ∈ outboundSettings false fields := by
  simp [outboundSettings, hmem, hord]

theorem enable_vault_marks_dirty_and_encrypts (vs : VaultSyncState) :
    let vs' := enableVault vs
    vs'.vaultEnabled = true ∧
    vs'.settingsDirty = true ∧
    (∀ f ∈ outboundSettings vs'.vaultEnabled vs'.fields, f.isCredential = true → f.encrypted = true) := by
  refine ⟨rfl, rfl, ?_⟩
  intro f hf hcred
  simp [enableVault, outboundSettings] at hf
  rcases hf with ⟨orig, _, rfl⟩
  by_cases hc : orig.isCredential = true
  · simp [hc]
  · simp [hc] at hcred

-- ---------------------------------------------------------------------------
-- 4. The watch diary across servers (`/diary`, `statsHidden:`)
-- ---------------------------------------------------------------------------

/-- A synced key: `hidden:v1` is ⟨"hidden", some "v1"⟩. `migrateForEndpoint` only looks at keys `SYNCED` knows. -/
structure SyncKey where
  name : String
  viewer : Option String := none
  deriving DecidableEq, Repr

def syncedBefore : List String :=
  ["viewers", "libraryOwners", "kidsAllow", "settings", "parentPin", "homeLayout", "hidden", "cwDismissed", "avatarPhoto",
   "veraMoods", "forYou", "forYouSignals", "statsShare", "watchMarks", "libraryCategories", "progress"]
def syncedNames : List String := syncedBefore ++ ["statsHidden"]

def migrateEntry (names : List String) (k : SyncKey) (e : LocalEntry) : LocalEntry :=
  if names.contains k.name then resetEntryForSwitch e else e

/-- A title hidden from stats goes to the new server like one hidden from Home: no old base, and queued. -/
theorem statsHidden_follows_switch (v : Option String) (e : LocalEntry) (h : e.hasValue = true) :
    (migrateEntry syncedNames ⟨"statsHidden", v⟩ e).baseRev = none ∧
    (migrateEntry syncedNames ⟨"statsHidden", v⟩ e).dirty = true := by
  have hn : syncedNames.contains "statsHidden" = true := by decide
  simp only [migrateEntry, hn, ite_true, resetEntryForSwitch, h]
  exact ⟨trivial, trivial⟩

/-- Without the name in `SYNCED` it keeps the old server's base and is never sent. -/
example : migrateEntry syncedBefore ⟨"statsHidden", some "v1"⟩ ⟨"statsHidden:v1", true, some 7, false⟩ =
    ⟨"statsHidden:v1", true, some 7, false⟩ := by decide

inductive RowKind where
  | line | tombstone | opinion
  deriving DecidableEq, Repr

structure DiaryRow where
  raw : Option String      -- none: a tombstone pulled for a line this device never had (it names no title)
  key : Nat                -- the opaque id: SHA-256 of salt + raw id
  own : Bool               -- made here, or changed here (a delete or an opinion on another device's line)
  kind : RowKind
  clean : Bool             -- false: adult, legacy or not checked yet; never sent (what a server sent is clean)
  queued : Bool
  deriving DecidableEq, Repr

/-- Everything else a server must know: Delete all times, viewer moves, hidden viewers, "import done", cutovers. -/
inductive Fact where
  | deleteAll | alias_ | viewerState | importDone | opinionsCopied | cutover
  deriving DecidableEq, Repr

structure Diary where
  gen : Nat                -- moves on with every reset, so late answers are dropped
  salt : Option Nat        -- none: no server has told it yet
  cursor : Nat
  rows : List DiaryRow
  facts : List (Fact × Bool)     -- Bool: queued
  deriving DecidableEq, Repr

structure Device where
  sync : SyncState
  diary : Diary
  deriving DecidableEq, Repr

def resetDiary (d : Diary) : Diary := { d with gen := d.gen + 1, salt := none, cursor := 0 }

/-- `setEndpoint`, with the diary reset in the same step. -/
def switchServer (dv : Device) (next : Option String) : Device :=
  if next == dv.sync.activeEndpoint then dv
  else { sync := applyEndpointMigration dv.sync next, diary := resetDiary dv.diary }

/-- `reconcileEndpoint` at start (a new build default), with the diary reset in the same step. -/
def reconcileServer (dv : Device) : Device :=
  match dv.sync.lastSyncedEndpoint with
  | none => { dv with sync := reconcileEndpoint dv.sync }
  | some prev =>
    if some prev == dv.sync.activeEndpoint then dv
    else { sync := reconcileEndpoint dv.sync, diary := resetDiary dv.diary }

def rekeyRow (hash : Nat → String → Nat) (s : Nat) (r : DiaryRow) : DiaryRow :=
  match r.raw with
  | some x => { r with key := hash s x, queued := r.clean }
  | none => { r with queued := false }

def rekeyAll (hash : Nat → String → Nat) (s : Nat) (d : Diary) : Diary :=
  { d with salt := some s, cursor := 0, rows := d.rows.map (rekeyRow hash s), facts := d.facts.map fun f => (f.1, true) }

/-- Every `/diary` answer carries the salt. The one already stored changes nothing; another one means a new server, or
    this account was pruned and made again: reset, give every row its new key and queue everything. -/
def noteSalt (hash : Nat → String → Nat) (s : Nat) (d : Diary) : Diary :=
  match d.salt with
  | some old => if old = s then d else rekeyAll hash s (resetDiary d)
  | none => rekeyAll hash s d

/-- What an upload may hold. Nothing before the salt is known: the rows still have the old server's keys. -/
def toSend (dv : Device) : List DiaryRow :=
  if dv.sync.activeEndpoint.isSome && dv.diary.salt.isSome then dv.diary.rows.filter fun r => r.queued && r.clean else []

def acceptDiary (dv : Device) (reqEpoch reqGen : Nat) (reqEndpoint : String) : Bool :=
  acceptReply dv.sync reqEpoch reqEndpoint && reqGen == dv.diary.gen

/-- The diary moves with the settings sync, never on its own. -/
theorem switchServer_sync (dv : Device) (next : Option String) :
    (switchServer dv next).sync = setEndpoint dv.sync next := by
  unfold switchServer setEndpoint
  split <;> rfl

theorem reconcileServer_sync (dv : Device) : (reconcileServer dv).sync = reconcileEndpoint dv.sync := by
  unfold reconcileServer
  split
  · rfl
  · rename_i prev h
    split
    · rename_i hp; simp [reconcileEndpoint, h, hp]
    · rfl

theorem switch_resets_diary (dv : Device) (next : Option String) (h : next ≠ dv.sync.activeEndpoint) :
    (switchServer dv next).diary = resetDiary dv.diary := by
  simp [switchServer, beq_false_of_ne h]

theorem reconcile_resets_diary (dv : Device) (prev : String) (h1 : dv.sync.lastSyncedEndpoint = some prev)
    (h2 : some prev ≠ dv.sync.activeEndpoint) : (reconcileServer dv).diary = resetDiary dv.diary := by
  simp [reconcileServer, h1, beq_false_of_ne h2]

/-- No line reaches the new server under the old server's key. -/
theorem nothing_sent_before_the_salt (dv : Device) (next : Option String) (h : next ≠ dv.sync.activeEndpoint) :
    toSend (switchServer dv next) = [] := by
  simp [switchServer, beq_false_of_ne h, toSend, resetDiary]

theorem sync_off_sends_nothing (dv : Device) (h : dv.sync.activeEndpoint = none) : toSend dv = [] := by
  simp [toSend, h]

/-- An answer on its way from the old server changes nothing, whether the settings sync or only the salt moved on. -/
theorem switch_rejects_diary_reply (dv : Device) (next : Option String) (g : Nat) (e : String)
    (h : next ≠ dv.sync.activeEndpoint) : acceptDiary (switchServer dv next) dv.sync.epoch g e = false := by
  rw [acceptDiary, switchServer_sync, switch_rejects_inflight_reply _ _ _ h, Bool.false_and]

theorem new_salt_rejects_diary_reply (hash : Nat → String → Nat) (dv : Device) (s old e : Nat) (u : String)
    (h : dv.diary.salt = some old) (hs : old ≠ s) :
    acceptDiary { dv with diary := noteSalt hash s dv.diary } e dv.diary.gen u = false := by
  have : (dv.diary.gen == dv.diary.gen + 1) = false := beq_false_of_ne (Nat.ne_of_lt (Nat.lt_succ_self _))
  simp only [acceptDiary, noteSalt, h, hs, ite_false, rekeyAll, resetDiary, this, Bool.and_false]

/-- The usual answer: same salt, nothing re-keyed, nothing queued again. So a full re-upload happens once per salt. -/
theorem same_salt_changes_nothing (hash : Nat → String → Nat) (d : Diary) (s : Nat) (h : d.salt = some s) :
    noteSalt hash s d = d := by simp [noteSalt, h]

theorem noteSalt_stores (hash : Nat → String → Nat) (d : Diary) (s : Nat) : (noteSalt hash s d).salt = some s := by
  unfold noteSalt
  split
  · split
    · rename_i h1 h2; rw [h1, h2]
    · rfl
  · rfl

theorem noteSalt_once (hash : Nat → String → Nat) (d : Diary) (s : Nat) :
    noteSalt hash s (noteSalt hash s d) = noteSalt hash s d :=
  same_salt_changes_nothing hash _ s (noteSalt_stores hash d s)

/-- A changed salt on the same server ends exactly where a server switch ends. -/
theorem new_salt_is_a_server_switch (hash : Nat → String → Nat) (dv : Device) (next : Option String) (s old : Nat)
    (h : dv.diary.salt = some old) (hs : old ≠ s) (hn : next ≠ dv.sync.activeEndpoint) :
    noteSalt hash s dv.diary = noteSalt hash s (switchServer dv next).diary := by
  rw [switch_resets_diary dv next hn]
  simp [noteSalt, h, hs, resetDiary]

/-- After a switch and the new server's first answer, every clean row with a raw id is there under its new key and
    waiting to go up: own and pulled lines, tombstones and opinions alike. -/
theorem every_row_reaches_the_new_server (hash : Nat → String → Nat) (dv : Device) (u : String) (s : Nat)
    (hn : some u ≠ dv.sync.activeEndpoint) (r : DiaryRow) (hr : r ∈ dv.diary.rows) (x : String) (hx : r.raw = some x)
    (hc : r.clean = true) :
    let there := switchServer dv (some u)
    { r with key := hash s x, queued := true } ∈ toSend { there with diary := noteSalt hash s there.diary } := by
  have hm : ({ r with key := hash s x, queued := true } : DiaryRow) = rekeyRow hash s r := by simp [rekeyRow, hx, hc]
  simp only [switchServer, beq_false_of_ne hn, toSend, resetDiary, noteSalt, rekeyAll, applyEndpointMigration]
  simp only [Bool.false_eq_true, ite_false, Option.isSome_some, Bool.and_self, ite_true, List.mem_filter, hc, and_true]
  rw [hc] at hm
  rw [hm]
  exact List.mem_map_of_mem hr

/-- So do the Delete all times, viewer moves, hidden viewers and markers. -/
theorem every_fact_is_sent_again (hash : Nat → String → Nat) (d : Diary) (s : Nat) :
    ∀ f ∈ (noteSalt hash s (resetDiary d)).facts, f.2 = true := by
  intro f hf
  simp only [noteSalt, resetDiary, rekeyAll, List.mem_map] at hf
  obtain ⟨_, _, rfl⟩ := hf
  rfl

/-- What isn't clean stays, across any switch. -/
theorem unclean_never_sent (dv : Device) (r : DiaryRow) (h : r ∈ toSend dv) : r.clean = true := by
  unfold toSend at h
  split at h
  · simp only [List.mem_filter, Bool.and_eq_true] at h; exact h.2.2
  · cases h

/-- No row is dropped by a new salt, and two rows never fall onto one key (SHA-256 taken as collision free). -/
theorem rekey_loses_nothing (hash : Nat → String → Nat) (d : Diary) (s : Nat) :
    (noteSalt hash s d).rows.length = d.rows.length := by
  unfold noteSalt
  split
  · split <;> simp [rekeyAll, resetDiary]
  · simp [rekeyAll]

theorem rekey_keeps_rows_apart (hash : Nat → String → Nat) (s : Nat) (hi : ∀ x y, hash s x = hash s y → x = y)
    (a b : DiaryRow) (x y : String) (ha : a.raw = some x) (hb : b.raw = some y) (hxy : x ≠ y) :
    (rekeyRow hash s a).key ≠ (rekeyRow hash s b).key := by
  simp only [rekeyRow, ha, hb]
  exact fun h => hxy (hi _ _ h)

/-- PLAN item 9 as written re-sends "its own lines, every tombstone and every opinion edit". -/
def resentAsWritten (r : DiaryRow) : Bool := r.clean && (r.own || r.kind == .tombstone || r.kind == .opinion)

-- A line pulled from a phone that is gone: as written it never reaches the new server, so a new TV never sees it. Merge
-- makes sending it safe, so every clean row is sent.
example : resentAsWritten ⟨some "p:1:tt1", 5, false, .line, true, false⟩ = false ∧
    (rekeyRow (fun s x => s + x.length) 9 ⟨some "p:1:tt1", 5, false, .line, true, false⟩).queued = true := by decide

/-- A tombstone pulled for a line this device never had can't get a new key ("every local row keeps its raw id" does
    not hold for it), so it is not sent. If the device that deleted the line is gone and one that slept through the
    delete still has it, the line comes back on the new server. -/
theorem nameless_tombstone_stays_behind (hash : Nat → String → Nat) (s : Nat) (r : DiaryRow) (h : r.raw = none) :
    (rekeyRow hash s r).key = r.key ∧ (rekeyRow hash s r).queued = false := by
  simp [rekeyRow, h]

end Vera.SyncEndpoint
