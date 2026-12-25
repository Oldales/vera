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
  7. An API key this device can't open is left out on its own: the local value stays, it never goes up over the
     encrypted one, everything else merges, and it arrives once the right recovery key is saved. A recovery key that
     opens nothing of the account's is refused; every one that sealed something is accepted, so two can't lock each
     other out. Starting over replaces each stored envelope, by the service's time, and a device with the old key then
     waits for the new one. An API key taken out stays out; one the start over had no copy of comes back from the
     device that has it.
  8. A device back after its account was cleared sends everything again and loses nothing here, whoever came first. A
     title let through for kids and taken back on another device stays taken back.
  9. On a full account each entry is let in or refused alone, with room kept back for viewers and kids limits.
  10. A time set by a clock that was ahead is brought back to now, by the service's time, before it is sent, and a place
     saved by a slow clock is still later than the one it replaces.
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

-- ---------------------------------------------------------------------------
-- 5. One API key that can't be opened holds up nothing else (`vault.mjs` decode, `cloudSync.run`)
-- ---------------------------------------------------------------------------

/-- One credential on this device. `locked`: the account's envelope for it couldn't be opened here. -/
structure Credential where
  value : Nat
  at_ : Nat
  locked : Bool
  deriving DecidableEq, Repr

/-- The account's envelope: which recovery key sealed it, and what is inside (0: no API key). `vacant`: left by a start
    over that had no copy of the API key, so an empty one there isn't one taken out. -/
structure Envelope where
  key : Nat
  value : Nat
  at_ : Nat
  vacant : Bool := false
  deriving DecidableEq, Repr

/-- What is inside an envelope merged with this device's own (`syncMerge.settings`): the newest wins, but a vacant one
    never takes the place of an API key: that one goes up again, later than it. -/
def take (c : Credential) (e : Envelope) : Credential :=
  if e.at_ > c.at_ || (e.at_ == c.at_ && e.vacant) then
    if e.vacant && c.value != 0 then { value := c.value, at_ := e.at_ + 1, locked := false }
    else { value := e.value, at_ := e.at_, locked := false }
  else { c with locked := false }

/-- Receive one envelope: opened and merged, or left out on its own. -/
def receive (key : Option Nat) (c : Credential) (e : Envelope) : Credential :=
  if key = some e.key then take c e else { c with locked := true }

/-- What goes up for a field: nothing while it is locked. -/
def send (key : Option Nat) (c : Credential) : Option Envelope :=
  match key with
  | none => none
  | some k => if c.locked then none else some { key := k, value := c.value, at_ := c.at_ }

theorem unreadable_keeps_local (key : Option Nat) (c : Credential) (e : Envelope) (h : key ≠ some e.key) :
    (receive key c e).value = c.value ∧ (receive key c e).at_ = c.at_ := by
  simp [receive, h]

theorem unreadable_never_overwritten (key : Option Nat) (c : Credential) (e : Envelope) (h : key ≠ some e.key) :
    send key (receive key c e) = none := by
  cases key <;> simp [send, receive] at *
  simp [h]

/-- The rest of the exchange: ordinary entries merge and the cursor moves whatever the credentials did. -/
structure Exchange where
  since : Nat
  credentials : List (Credential × Envelope)
  others : List Nat
  deriving Repr

def exchange (key : Option Nat) (x : Exchange) (now : Nat) (incoming : List Nat) : Nat × List Credential × List Nat :=
  (now, x.credentials.map fun p => receive key p.1 p.2, x.others ++ incoming)

theorem others_never_wait (key₁ key₂ : Option Nat) (x : Exchange) (now : Nat) (incoming : List Nat) :
    (exchange key₁ x now incoming).1 = (exchange key₂ x now incoming).1 ∧
    (exchange key₁ x now incoming).2.2 = (exchange key₂ x now incoming).2.2 := ⟨rfl, rfl⟩

/-- Saving a recovery key asks for everything again (`since` 0) and lifts the locks, so what was left out while the
    cursor moved on arrives. -/
def savedKeyCursor (_since : Nat) : Nat := 0

theorem skipped_arrives_after_key (since stamp : Nat) (h : stamp > 0) (c : Credential) (e : Envelope) (hn : e.at_ > c.at_)
    (hv : e.vacant = false) :
    stamp > savedKeyCursor since ∧ (receive (some e.key) c e).value = e.value ∧ (receive (some e.key) c e).locked = false := by
  simp [savedKeyCursor, receive, take, hn, h, hv]

/-- An API key taken out on another device is gone here too, also on a device that joins later with an old copy of it. -/
theorem removal_arrives (c : Credential) (e : Envelope) (h0 : e.value = 0) (hv : e.vacant = false) (hn : e.at_ > c.at_) :
    (receive (some e.key) c e).value = 0 := by
  simp [receive, take, hn, hv, h0]

/-- An API key only this device still has outlives a start over made without it, and goes up again. -/
theorem vacant_never_beats_a_key (c : Credential) (e : Envelope) (hv : e.vacant = true) (hc : c.value ≠ 0) :
    (receive (some e.key) c e).value = c.value ∧ (receive (some e.key) c e).at_ > e.at_ := by
  simp only [receive, ite_true, take, hv, Bool.and_true, Bool.true_and]
  by_cases h : e.at_ > c.at_ ∨ e.at_ = c.at_
  · simp [h, hc]
  · simp [h]; omega

/-- Which recovery key may be saved: one that opens something of what the account has, or any when it has nothing. -/
def accepts (raw : Nat) (stored : List Envelope) : Bool := stored.isEmpty || stored.any (fun e => e.key == raw)

/-- Another recovery key is refused, empty envelopes or not. -/
theorem wrong_key_refused (raw : Nat) (stored : List Envelope) (hs : stored ≠ []) (h : ∀ e ∈ stored, e.key ≠ raw) :
    accepts raw stored = false := by
  have h1 : stored.isEmpty = false := by cases stored <;> simp at *
  simp only [accepts, h1, Bool.false_or, List.any_eq_false, beq_iff_eq]
  exact h

/-- However many recovery keys sealed what the account has, each of them is accepted: nobody is locked out by the others. -/
theorem no_key_locked_out (stored : List Envelope) : ∀ e ∈ stored, accepts e.key stored = true := by
  intro e he
  simp only [accepts, Bool.or_eq_true, List.any_eq_true, beq_iff_eq]
  exact Or.inr ⟨e, he, rfl⟩

/-- What saving `raw` puts in place of an envelope it doesn't open, when what's inside is known all the same: an empty one,
    or one this device's recovery key until now (`present`) opens. The rest is left: opened by `raw`, it's merged as
    ever; by neither, it stays as it is (`unreadable_never_overwritten`). -/
def savedKeyReplaces (raw : Nat) (present : Option Nat) (c : Credential) (e : Envelope) : Option Envelope :=
  if e.key = raw then none
  else if e.value = 0 ∨ present = some e.key then
    some { key := raw, value := (take c e).value, at_ := max (take c e).at_ (e.at_ + 1), vacant := e.vacant && c.value == 0 }
  else none

/-- The replacement is taken by the service and opens with the new recovery key. -/
theorem saved_key_opens_known (raw : Nat) (present : Option Nat) (c c' : Credential) (e n : Envelope)
    (h : savedKeyReplaces raw present c e = some n) :
    n.at_ > e.at_ ∧ n.key = raw ∧ (receive (some raw) c' n).locked = false := by
  unfold savedKeyReplaces at h
  split at h
  · simp at h
  · split at h
    · simp only [Option.some.injEq] at h
      subst h
      refine ⟨?_, rfl, ?_⟩
      · simp only; omega
      · simp only [receive, ite_true, take]
        repeat' split
        all_goals rfl
    · simp at h

/-- One API key sealed with the old recovery key after a start over: saving the new one there keeps it. -/
theorem mixed_keys_heal (raw old : Nat) (c : Credential) (e : Envelope) (hk : e.key = old) (hne : old ≠ raw)
    (hv : e.vacant = false) (hn : c.at_ ≤ e.at_) (hs : c.at_ = e.at_ → c.value = e.value) :
    ∃ n, savedKeyReplaces raw (some old) c e = some n ∧ n.value = e.value := by
  refine ⟨_, by simp only [savedKeyReplaces, hk, hne, ite_false, or_true, ite_true]; rfl, ?_⟩
  simp only [take, hv, Bool.and_false, Bool.or_false, Bool.false_and, decide_eq_true_eq]
  by_cases h : e.at_ > c.at_
  · simp [h]
  · have : c.at_ = e.at_ := by omega
    simp [h, hs this]

/-- An API key of the account that opens with neither is never replaced. -/
theorem unknown_stays (raw : Nat) (present : Option Nat) (c : Credential) (e : Envelope) (hv : e.value ≠ 0)
    (hp : present ≠ some e.key) : savedKeyReplaces raw present c e = none := by
  simp [savedKeyReplaces, hv, hp]

/-- Start over: each stored envelope is replaced by one under the new key, later than it, so the service takes it: this
    device's own API key, or an empty one, vacant unless the API key was taken out (`removed`). `now` is the service's
    time: by this device's own clock, a day and more ahead, the service would refuse it. -/
def startOver (newKey now : Nat) (mine : Option Credential) (removed : Bool) (stored : Envelope) : Envelope :=
  let v := (mine.map (·.value)).getD 0
  { key := newKey, value := v, at_ := max now (stored.at_ + 1), vacant := v == 0 && !removed }

theorem start_over_replaces (newKey now : Nat) (mine : Option Credential) (removed : Bool) (stored : Envelope) :
    (startOver newKey now mine removed stored).at_ > stored.at_ ∧ (startOver newKey now mine removed stored).key = newKey := by
  simp only [startOver, and_true]; omega

theorem start_over_accepted (newKey now day : Nat) (mine : Option Credential) (removed : Bool) (stored : Envelope)
    (h : stored.at_ < now + day) : (startOver newKey now mine removed stored).at_ ≤ now + day := by
  simp only [startOver]; omega

/-- What only another device still has comes back once that one has the new recovery key. -/
theorem start_over_loses_no_copy (newKey now : Nat) (stored : Envelope) (c : Credential) (hc : c.value ≠ 0) :
    (receive (some newKey) c (startOver newKey now none false stored)).value = c.value :=
  (vacant_never_beats_a_key c (startOver newKey now none false stored) (by simp [startOver]) hc).1

/-- After someone started over, the device with the old key keeps its own and sends nothing for that field. -/
theorem started_over_settles (oldKey newKey now : Nat) (c : Credential) (mine : Option Credential) (removed : Bool)
    (stored : Envelope) (h : oldKey ≠ newKey) :
    send (some oldKey) (receive (some oldKey) c (startOver newKey now mine removed stored)) = none ∧
    (receive (some oldKey) c (startOver newKey now mine removed stored)).value = c.value := by
  have hk : (some oldKey : Option Nat) ≠ some (startOver newKey now mine removed stored).key := by simp [startOver, h]
  exact ⟨unreadable_never_overwritten _ _ _ hk, (unreadable_keeps_local _ _ _ hk).1⟩

-- ---------------------------------------------------------------------------
-- 6. The account was cleared while the device was away (`reset` in the Worker's answer)
-- ---------------------------------------------------------------------------

/-- `oldest`: the earliest `s` among the account's rows. `away`: the shortest absence after which it may be cleared. -/
def wasCleared (since now away : Nat) (oldest : Option Nat) : Bool :=
  decide (since > 0) && decide (now - since ≥ away) && match oldest with
    | none => true
    | some s => decide (s > since)

/-- The device sends all it has again, as after a change of server (`dropBases`). Nothing here is removed. The bases go
    with the rows they were copies of (sent as 0): kept, what another device sent since would be read as removals. Only
    the titles let through for kids keep the list, for the next merge (`afterReset`). -/
def onReset (es : List LocalEntry) : List LocalEntry := es.map resetEntryForSwitch

theorem empty_account_resets (since now away : Nat) (h : since > 0) (ha : now - since ≥ away) :
    wasCleared since now away none = true := by
  simp [wasCleared, h, ha]

/-- The second device back finds the first one's rows, all newer than its cursor: it still sends its own. -/
theorem second_device_resets (since now away s : Nat) (h : since > 0) (hs : s > since) (ha : now - since ≥ away) :
    wasCleared since now away (some s) = true := by
  simp [wasCleared, h, hs, ha]

theorem live_account_never_resets (since now away s : Nat) (h : s ≤ since) : wasCleared since now away (some s) = false := by
  have : ¬ s > since := by omega
  simp [wasCleared, this]

/-- A new account (nothing stored yet) is not a cleared one. -/
theorem recent_device_never_resets (since now away : Nat) (oldest : Option Nat) (h : now - since < away) :
    wasCleared since now away oldest = false := by
  have : ¬ now - since ≥ away := by omega
  simp [wasCleared, this]

/-- The answer to a reset is an exchange from 0, which never asks for another one. -/
theorem reset_once (now away : Nat) (oldest : Option Nat) : wasCleared 0 now away oldest = false := by simp [wasCleared]

theorem reset_wipes_nothing (es : List LocalEntry) :
    (onReset es).map (fun e => (e.key, e.hasValue)) = es.map (fun e => (e.key, e.hasValue)) := by
  simp [onReset, resetEntryForSwitch, Function.comp_def]

theorem reset_drops_bases (es : List LocalEntry) : ∀ e ∈ onReset es, e.baseRev = none := by
  intro e he
  simp only [onReset, List.mem_map] at he
  rcases he with ⟨o, _, rfl⟩
  rfl

/-- A list of titles merged three ways (`syncMerge.titles`): each side's additions and removals since the base. -/
def mergeTitles (base mine theirs : List Nat) : List Nat :=
  mine.filter (fun x => theirs.contains x || !base.contains x) ++
    theirs.filter (fun x => !mine.contains x && !base.contains x)

/-- Without the old base, nothing either device has is dropped. -/
theorem reset_keeps_both (mine theirs : List Nat) (x : Nat) :
    x ∈ mergeTitles [] mine theirs ↔ x ∈ mine ∨ x ∈ theirs := by
  by_cases h : x ∈ mine <;> simp [mergeTitles, h]

/-- With it, a title the other device never had looked like one removed there. -/
example : mergeTitles [1, 2] [1, 2] [1, 3] = [1, 3] ∧ mergeTitles [] [1, 2] [1, 3] = [1, 2, 3] := by decide

/-- Titles let through for kids, merged after a reset: `base` is the list this device last shared, and what the other
    device has counts as known (`syncMerge.titles` over both). -/
def afterReset (base mine theirs : List Nat) : List Nat := mergeTitles (base ++ theirs) mine theirs

theorem after_reset_iff (base mine theirs : List Nat) (x : Nat) :
    x ∈ afterReset base mine theirs ↔ x ∈ mine ∧ (x ∈ theirs ∨ x ∉ base) := by
  by_cases h : x ∈ mine <;> by_cases ht : x ∈ theirs <;> simp [afterReset, mergeTitles, h, ht]

/-- A title taken back on either device stays taken back. -/
theorem reset_never_loosens (base mine theirs : List Nat) (x : Nat) :
    (x ∉ mine → x ∉ afterReset base mine theirs) ∧ (x ∈ base → x ∉ theirs → x ∉ afterReset base mine theirs) := by
  constructor
  · intro h; simp [after_reset_iff, h]
  · intro hb ht; simp [after_reset_iff, hb, ht]

/-- One let through here and not shared yet stays. -/
theorem reset_keeps_new_ones (base mine theirs : List Nat) (x : Nat) (hm : x ∈ mine) (hb : x ∉ base) :
    x ∈ afterReset base mine theirs := by simp [after_reset_iff, hm, hb]

/-- By the lists alone the title came back. -/
example : 2 ∈ mergeTitles [] [1, 2] [1] ∧ 2 ∉ afterReset [1, 2] [1, 2] [1] := by decide

theorem reset_sends_everything (es : List LocalEntry) : ∀ e ∈ onReset es, e.hasValue = true → e.dirty = true := by
  intro e he hv
  simp only [onReset, List.mem_map] at he
  rcases he with ⟨o, _, rfl⟩
  simp only [resetEntryForSwitch] at hv ⊢
  simp [hv]

-- ---------------------------------------------------------------------------
-- 7. A full account: each entry is let in or refused on its own (`partial` requests)
-- ---------------------------------------------------------------------------

/-- `urgent`: viewers, kidsAllow, parentPin, hidden:*. `delta`: how much the account grows by. -/
structure QuotaWrite where
  urgent : Bool
  delta : Int
  deriving DecidableEq, Repr

def limitOf (cap reserve : Int) (w : QuotaWrite) : Int := if w.urgent then cap else cap - reserve

def fits (cap reserve size : Int) (w : QuotaWrite) : Bool :=
  decide (w.delta ≤ 0) || decide (size + w.delta ≤ limitOf cap reserve w)

def admit (cap reserve size : Int) (w : QuotaWrite) : Int := if fits cap reserve size w then size + w.delta else size

theorem refused_takes_no_room (cap reserve size : Int) (w : QuotaWrite) (h : fits cap reserve size w = false) :
    admit cap reserve size w = size := by simp [admit, h]

theorem admit_within_cap (cap reserve size : Int) (w : QuotaWrite) (hr : reserve ≥ 0) (hs : size ≤ cap) :
    admit cap reserve size w ≤ cap := by
  by_cases h : fits cap reserve size w = true
  · simp only [admit, h, ite_true]
    simp only [fits, limitOf, Bool.or_eq_true, decide_eq_true_eq] at h
    cases hu : w.urgent <;> simp [hu] at h <;> omega
  · simpa [admit, h] using hs

theorem batch_within_cap (cap reserve : Int) (hr : reserve ≥ 0) (ws : List QuotaWrite) :
    ∀ size, size ≤ cap → ws.foldl (admit cap reserve) size ≤ cap := by
  induction ws with
  | nil => intro size h; simpa using h
  | cons w ws ih => intro size h; exact ih _ (admit_within_cap cap reserve size w hr h)

/-- What grows never takes the room kept back, so a small urgent change still gets in. -/
theorem growth_leaves_reserve (cap reserve size : Int) (w : QuotaWrite) (hu : w.urgent = false)
    (hs : size ≤ cap - reserve) : admit cap reserve size w ≤ cap - reserve := by
  by_cases h : fits cap reserve size w = true
  · simp only [admit, h, ite_true]
    simp [fits, limitOf, hu] at h
    omega
  · simpa [admit, h] using hs

theorem urgent_fits_beside_growth (cap reserve size : Int) (w : QuotaWrite) (hu : w.urgent = true)
    (hs : size ≤ cap - reserve) (hd : w.delta ≤ reserve) : fits cap reserve size w = true := by
  simp only [fits, limitOf, hu, Bool.or_eq_true, decide_eq_true_eq]
  right
  simp
  omega

theorem shrinking_always_fits (cap reserve size : Int) (w : QuotaWrite) (h : w.delta ≤ 0) :
    fits cap reserve size w = true := by simp [fits, h]

-- ---------------------------------------------------------------------------
-- 8. A time from a clock that was ahead (`cloudSync.clampTimes`)
-- ---------------------------------------------------------------------------

/-- `ahead`: how far ahead a time may be (a little under the service's own day). `base`: the account's copy this one
    was made from (0: none). -/
def clampTime (t base now ahead : Nat) : Nat := if t ≤ now + ahead then t else max now (base + 1)

theorem clamp_keeps_good_times (t base now ahead : Nat) (h : t ≤ now + ahead) : clampTime t base now ahead = t := by
  simp [clampTime, h]

/-- The service takes it, as it took the base. -/
theorem clamp_accepted (t base now ahead day : Nat) (ha : ahead ≤ day) (hb : base < now + day) :
    clampTime t base now ahead ≤ now + day := by
  unfold clampTime; split <;> omega

/-- Still later than the copy it was made from, so the change isn't dropped as an old one. -/
theorem clamp_after_base (t base now ahead : Nat) (h : t > base) : clampTime t base now ahead > base := by
  unfold clampTime; split <;> omega

/-- A change made on another device afterwards wins, as it should. -/
theorem later_edit_wins (t base now ahead later : Nat) (h : t > now + ahead) (hb : base < now) (hl : later > now) :
    later > clampTime t base now ahead := by
  unfold clampTime; split <;> omega

/-- The service's time as this device knows it (`serverNow`): its own clock put right by the last answer, never before
    that answer's own time (`seen`). `off`: the device's clock less the service's, at that answer. -/
def serverNow (deviceNow : Int) (off seen : Int) : Int := max (deviceNow - off) seen

/-- However wrong this device's clock is, what the account had by the last answer is left as it is. -/
theorem accounts_times_stay (deviceNow off seen t : Int) (ahead : Nat) (h : t ≤ seen + ahead) :
    t ≤ serverNow deviceNow off seen + ahead := by
  unfold serverNow; omega

/-- A clock that is off by the same as at the last answer gives the service's own time. -/
theorem steady_clock_is_right (realNow off seen : Int) (h : seen ≤ realNow) :
    serverNow (realNow + off) off seen = realNow := by
  unfold serverNow; omega

/-- A device's clock can be set right while Vera is open. A steady timer then disagrees with it over the time since the
    last answer (so does one that stops while the device sleeps, which looks the same): `off` says nothing any more, and
    the device's own clock counts, never before the last answer (`knownNow`). -/
def knownNow (deviceNow off seen wallPassed steadyPassed : Int) (slack : Nat) : Int :=
  if wallPassed - steadyPassed ≤ slack ∧ steadyPassed - wallPassed ≤ slack then serverNow deviceNow off seen
  else max deviceNow seen

/-- After a clock is set right, nothing done here is dated ahead. -/
theorem corrected_clock_not_ahead (realNow off seen wallPassed steadyPassed : Int) (slack : Nat) (h : seen ≤ realNow)
    (hj : ¬(wallPassed - steadyPassed ≤ slack ∧ steadyPassed - wallPassed ≤ slack)) :
    knownNow realNow off seen wallPassed steadyPassed slack = realNow := by
  simp only [knownNow, hj, ite_false]; omega

/-- A week behind at the last answer, right a minute later: by `off` alone it was a week ahead. -/
example : serverNow 1001 (-168) 1000 = 1169 ∧ knownNow 1001 (-168) 1000 169 1 1 = 1001 := by decide

/-- By the device's clock alone a slow one took the account's times for ahead, and a fast one its own for good. -/
example : (100 : Int) > (100 - 72) + 23 ∧ ¬ ((100 : Int) > serverNow (100 - 72) (-72) 100 + 23) ∧
    ¬ ((172 : Int) > 172 + 23) ∧ (172 : Int) > serverNow 172 72 100 + 23 := by decide

/-- A time given to something done now (`cloudSync.time`): the service's, and always after what it replaces. -/
def timeNow (now was : Int) : Int := max now (was + 1)

/-- A place saved on a device with a slow clock still beats the one it was watched on from. -/
theorem place_moves_on (now was : Int) : timeNow now was > was := by unfold timeNow; omega

/-- It doesn't beat one saved on another device afterwards. -/
theorem later_place_wins (now was later : Int) (h : later > now) (h2 : later > was + 1) : later > timeNow now was := by
  unfold timeNow; omega

theorem clamp_idempotent (t base now ahead : Nat) :
    clampTime (clampTime t base now ahead) base now ahead = clampTime t base now ahead := by
  unfold clampTime
  split
  · rfl
  · split
    · rfl
    · omega

-- ---------------------------------------------------------------------------
-- 9. The writes and the answer in one call to the database (`changedSince` in the Worker)
-- ---------------------------------------------------------------------------

/-- A stored row: its key, its time, and whether the answer's window (`since`, settings, `behind`) covers it. -/
structure StoredRow where
  k : Nat
  t : Nat
  covered : Bool
  deriving DecidableEq, Repr

/-- What the device is sent: the rows in the window, less its own writes. -/
def answer (own : List (Nat × Nat)) (rows : List StoredRow) : List StoredRow :=
  (rows.filter (·.covered)).filter (fun r => !own.contains (r.k, r.t))

/-- `landed`: the writes left out while reading. `own`: the ones the Worker leaves out afterwards. -/
def oneCall (landed own : List (Nat × Nat)) (rows : List StoredRow) : List StoredRow :=
  answer own (rows.filter (fun r => !landed.contains (r.k, r.t)))

/-- When every write went in, `landed` is part of `own`: the answer is the one a separate read gave. -/
theorem one_call_same_answer (landed own : List (Nat × Nat)) (rows : List StoredRow) (h : ∀ w ∈ landed, w ∈ own) :
    oneCall landed own rows = answer own rows := by
  simp only [oneCall, answer, List.filter_filter]
  apply List.filter_congr
  intro r _
  by_cases hl : (r.k, r.t) ∈ landed
  · simp [hl, h _ hl]
  · simp [hl]

/-- When one lost, it isn't in `own`, and leaving it out could hide the row that beat it: so the Worker reads again. -/
example : oneCall [(1, 5)] [] [⟨1, 5, true⟩] = [] ∧ answer [] [⟨1, 5, true⟩] = [⟨1, 5, true⟩] := by decide

end Vera.SyncEndpoint
